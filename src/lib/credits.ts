import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  getDb,
  creditWallets,
  creditLedger,
  paymentOrders,
  stickerPacks,
  user,
  type CaptionMode,
  type CreditLedgerType,
  type GridSize,
  type ReferenceImageRecord,
  type StickerSlotSnapshot,
} from "@/db";
import { getSignupBonusCredits } from "@/config/pricing";
import { getSignupBonusCreditsForEmail } from "@/lib/access-control";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPgUniqueViolation(err: unknown, constraintHint?: string): boolean {
  const candidates: Array<Record<string, unknown>> = [];
  if (err && typeof err === "object") {
    candidates.push(err as Record<string, unknown>);
    const cause = (err as { cause?: unknown }).cause;
    if (cause && typeof cause === "object") {
      candidates.push(cause as Record<string, unknown>);
    }
  }
  for (const obj of candidates) {
    if (obj.code === "23505") {
      if (!constraintHint) return true;
      const constraint = typeof obj.constraint === "string" ? obj.constraint : "";
      const detail = typeof obj.detail === "string" ? obj.detail : "";
      const message = typeof obj.message === "string" ? obj.message : "";
      if (
        !constraint ||
        constraint.includes(constraintHint) ||
        detail.includes(constraintHint) ||
        message.includes(constraintHint)
      ) {
        return true;
      }
    }
  }
  return false;
}

// Compatible with databases both before and after the signup_bonus_claimed column migration.
export const signupBonusClaimedSql = sql<boolean>`coalesce((to_jsonb(${creditWallets})->>'signup_bonus_claimed')::boolean, true)`;

// The two wallet requests can overlap. Timestamp the SQL reads themselves,
// independently of response delivery or the two Workers' clocks.
const readAtMicros = sql<number>`(extract(epoch from statement_timestamp()) * 1000000)::double precision`;

async function readOrCreateWallet(userId: string) {
  const db = getDb();
  const readWallet = async () =>
    (
      await db
        .select({ balance: creditWallets.balance, claimed: signupBonusClaimedSql, readAtMicros })
        .from(creditWallets)
        .where(eq(creditWallets.userId, userId))
        .limit(1)
    )[0];
  let wallet = await readWallet();
  if (wallet?.claimed) return wallet;
  const userRow = (
    await db.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1)
  )[0];
  const bonus = getSignupBonusCreditsForEmail(userRow?.email, getSignupBonusCredits());
  const grant = async (mutation: SQL) => {
    const result = await db.execute<{ balance: number; readAtMicros: number }>(sql`
      with claimed as (${mutation} returning user_id, balance), recorded as (
        insert into ${creditLedger} (user_id, delta, type, note)
        select user_id, ${bonus}::integer, 'SIGNUP_BONUS', 'Welcome signup bonus credits' from claimed
        where ${bonus}::integer > 0
      ) select balance, ${readAtMicros} as "readAtMicros" from claimed
    `);
    return result.rows[0];
  };
  if (!wallet) {
    const opened = await grant(
      sql`insert into ${creditWallets} (user_id, balance) values (${userId}, ${bonus}) on conflict (user_id) do nothing`
    );
    if (opened !== undefined) return opened;
    wallet = await readWallet();
    if (!wallet) throw new Error("Credit wallet was not created");
    if (wallet.claimed) return wallet;
  }
  const claimed = await grant(sql`
    update ${creditWallets} set signup_bonus_claimed = true, balance = balance + ${bonus}, updated_at = now()
    where ${creditWallets.userId} = ${userId} and not ${creditWallets.signupBonusClaimed}
  `);
  return claimed ?? readWallet();
}

export async function ensureWalletWithSignupBonus(userId: string): Promise<number> {
  return (await readOrCreateWallet(userId))?.balance ?? 0;
}

export async function getCreditBalance(userId: string): Promise<number> {
  return ensureWalletWithSignupBonus(userId);
}

export function getCreditLedger(userId: string, limit = 30) {
  const db = getDb();
  return db
    .select()
    .from(creditLedger)
    .where(eq(creditLedger.userId, userId))
    .orderBy(desc(creditLedger.createdAt))
    .limit(limit);
}

export async function getCreditSnapshot(userId: string, summary: boolean, orderId?: string) {
  if (summary && !orderId) {
    const wallet = await readOrCreateWallet(userId);
    if (!wallet) throw new Error("Credit wallet was not initialized");
    return { balance: wallet.balance, readAtMicros: wallet.readAtMicros, ledger: [] };
  }

  // A settlement can commit between separate reads, even when issued in parallel.
  // Join the purchase independently of the most recent 30 entries.
  const purchase = alias(creditLedger, "purchase");
  const read = async () => {
    // Limit before joining so the user/date index can stop after the latest entries.
    const recent = !summary && getCreditLedger(userId).as("recent");
    const query = getDb()
      .select({
        balance: creditWallets.balance,
        readAtMicros,
        claimed: signupBonusClaimedSql,
        ...(recent && {
          entry: {
            id: recent.id,
            userId: recent.userId,
            type: recent.type,
            delta: recent.delta,
            createdAt: recent.createdAt,
            refId: recent.refId,
            note: recent.note,
          },
        }),
        ...(orderId && {
          order: {
            id: paymentOrders.id,
            status: paymentOrders.status,
            creditsGranted: paymentOrders.creditsGranted,
            paidAt: paymentOrders.paidAt,
          },
          purchaseDelta: purchase.delta,
        }),
      })
      .from(creditWallets)
      .where(eq(creditWallets.userId, userId))
      .$dynamic();
    if (orderId) {
      query
        .leftJoin(paymentOrders, and(eq(paymentOrders.userId, creditWallets.userId), eq(paymentOrders.id, orderId)))
        .leftJoin(purchase, and(
          eq(purchase.userId, paymentOrders.userId),
          eq(purchase.type, "PURCHASE"),
          eq(purchase.refId, orderId)
        ));
    }
    if (recent) {
      query.leftJoin(recent, eq(recent.userId, creditWallets.userId))
        .orderBy(desc(recent.createdAt));
    }
    return query;
  };
  let rows = await read();
  if (!rows[0]?.claimed) {
    await ensureWalletWithSignupBonus(userId);
    rows = await read();
  }
  const wallet = rows[0];
  if (!wallet?.claimed) throw new Error("Credit wallet was not initialized");
  const { order, purchaseDelta } = wallet;
  return {
    balance: wallet.balance,
    readAtMicros: wallet.readAtMicros,
    ledger: rows.flatMap(({ entry }) => entry ? [entry] : []),
    ...(order && {
      order: {
        ...order,
        credited: order.status === "PAID" && order.creditsGranted > 0 && purchaseDelta === order.creditsGranted,
      },
    }),
  };
}

async function readWalletBalance(userId: string): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ balance: creditWallets.balance })
    .from(creditWallets)
    .where(eq(creditWallets.userId, userId))
    .limit(1);
  return rows[0]?.balance ?? 0;
}

// Older store requests kept the submitted UUID spelling. Compare those references
// case-insensitively without changing how other operations identify a hold.
function holdRefMatches(column: SQL, refId: string) {
  return refId.includes(":asset:")
    ? sql`${column} is not null and lower(${column}) = ${refId.toLowerCase()}`
    : sql`${column} = ${refId}`;
}

// A failed debit can see the balance after a concurrent transaction but
// still have an older ledger snapshot. Check the operation in a fresh read.
async function hasCreditEntry(userId: string, type: CreditLedgerType, refId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(and(
      eq(creditLedger.userId, userId),
      eq(creditLedger.type, type),
      type === "HOLD" ? holdRefMatches(sql`${creditLedger.refId}`, refId) : eq(creditLedger.refId, refId)
    ))
    .limit(1);
  return rows.length > 0;
}

async function readCreditReceipt(userId: string, ref: string, rebate?: string) {
  const rows = await getDb()
    .select({
      ref: creditLedger.refId,
      type: creditLedger.type,
      delta: creditLedger.delta,
      balance: creditWallets.balance,
    })
    .from(creditLedger)
    .innerJoin(creditWallets, eq(creditLedger.userId, creditWallets.userId))
    .where(and(
      eq(creditLedger.userId, userId),
      rebate ? inArray(creditLedger.refId, [ref, rebate]) : holdRefMatches(sql`${creditLedger.refId}`, ref)
    ));
  // Multiple spellings could have been billed separately before normalization.
  // Only the exact original reference can disambiguate those holds and refunds.
  const holds = rows.filter((row) => row.type === "HOLD" && row.delta < 0);
  const hold = holds.find((row) => row.ref === ref) ?? (!rebate && holds.length === 1 ? holds[0] : null);
  if (!hold?.ref) return null;
  const refunded = rows.some((row) => row.ref === hold.ref && row.type === "REFUND" && row.delta === -hold.delta);
  const redeemed = rows.some((row) => row.ref === rebate && row.type === "ADJUSTMENT");
  return { refId: hold.ref, remainingBalance: hold.balance, refunded, rebateAmount: refunded || redeemed ? 0 : -hold.delta };
}

// Both derived and server-generated look IDs are stored as lowercase UUIDs.
function lookLedgerRefs(lookId: string) {
  const id = lookId.toLowerCase();
  return { lookRefId: `look:${id}`, rebateRefId: `look-rebate:${id}` };
}

export async function getLookCreditReceipt(userId: string, lookId: string) {
  const { lookRefId, rebateRefId } = lookLedgerRefs(lookId);
  const receipt = await readCreditReceipt(userId, lookRefId, rebateRefId);
  if (!receipt) return null;
  const { remainingBalance, refunded, rebateAmount } = receipt;
  return { remainingBalance, refunded, rebateAmount };
}

export async function getAssetCreditReceipt(userId: string, ref: string) {
  const receipt = await readCreditReceipt(userId, ref);
  if (!receipt) return null;
  const { refId, remainingBalance, refunded } = receipt;
  return { refId, remainingBalance, refunded };
}

// The first lookup can race a delayed insert. Only a HOLD without its pack in
// the same snapshot proves deletion, since creation writes both atomically.
export async function isDeletedPack(userId: string, packId: string): Promise<boolean> {
  const result = await getDb().execute(sql`
    select 1 from ${creditLedger} cl
    where cl.user_id = ${userId} and cl.type = 'HOLD' and cl.ref_id = ${packId.toLowerCase()}
      and not exists (
        select 1 from ${stickerPacks} sp
        where sp.id = ${packId}::uuid and sp.user_id = cl.user_id
      )
    limit 1
  `);
  return result.rows.length > 0;
}

export function hasCreditHold(userId: string, refId: string): Promise<boolean> {
  return hasCreditEntry(userId, "HOLD", refId);
}

/**
 * Atomically deducts credits and writes the matching HOLD ledger row in a
 * single SQL statement if balance >= cost and no HOLD exists for refId.
 * Returns the new balance on success, or null for insufficient funds or a duplicate hold.
 */
export async function holdCredits(
  userId: string,
  cost: number,
  refId: string,
  note?: string
): Promise<number | null> {
  const db = getDb();
  const ledgerNote = note ?? "Sticker pack generation hold";

  const attempt = async () => {
    const result = await db.execute<{
      balance: number | null;
      wallet_ready: boolean;
    }>(sql`
      with wallet_check as (
        select
          user_id,
          coalesce((to_jsonb(cw)->>'signup_bonus_claimed')::boolean, true) as claimed
        from ${creditWallets} cw
        where cw.user_id = ${userId}
      ),
      held as (
        update ${creditWallets} cw
        set balance = cw.balance - ${cost}::integer, updated_at = now()
        from wallet_check wc
        where cw.user_id = wc.user_id
          and wc.claimed = true
          and cw.balance >= ${cost}::integer
          and not exists (
            select 1 from ${creditLedger} cl
            where cl.user_id = ${userId}
              and cl.type = 'HOLD'
              and ${holdRefMatches(sql`cl.ref_id`, refId)}
          )
        returning cw.user_id, cw.balance
      ),
      recorded as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select user_id, ${-cost}::integer, 'HOLD', ${refId}, ${ledgerNote}
        from held
      )
      select
        (select balance from held) as balance,
        coalesce((select claimed from wallet_check), false) as wallet_ready
    `);
    return result.rows[0];
  };

  let row: { balance: number | null; wallet_ready: boolean } | undefined;
  try {
    row = await attempt();
  } catch (err) {
    if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
      return null;
    }
    throw err;
  }
  if (!row?.wallet_ready) {
    await ensureWalletWithSignupBonus(userId);
    try {
      row = await attempt();
    } catch (err) {
      if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
        return null;
      }
      throw err;
    }
  }
  return row && row.balance !== null && row.balance !== undefined ? Number(row.balance) : null;
}

/**
 * Atomically adds credits and writes the matching ledger row in a single SQL
 * statement. Idempotent per (userId, type, refId).
 */
export async function addCredits(
  userId: string,
  amount: number,
  type: Extract<CreditLedgerType, "REFUND" | "PURCHASE">,
  refId: string,
  note?: string
): Promise<number> {
  const db = getDb();

  const attempt = async () => {
    const result = await db.execute<{
      balance: number | null;
      wallet_ready: boolean;
      current_balance: number | null;
    }>(sql`
      with wallet_check as (
        select
          user_id,
          balance,
          coalesce((to_jsonb(cw)->>'signup_bonus_claimed')::boolean, true) as claimed
        from ${creditWallets} cw
        where cw.user_id = ${userId}
      ),
      credited as (
        update ${creditWallets} cw
        set balance = cw.balance + ${amount}::integer, updated_at = now()
        from wallet_check wc
        where cw.user_id = wc.user_id
          and wc.claimed = true
          and not exists (
            select 1 from ${creditLedger} cl
            where cl.user_id = ${userId}
              and cl.type = ${type}
              and cl.ref_id = ${refId}
          )
        returning cw.user_id, cw.balance
      ),
      recorded as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select user_id, ${amount}::integer, ${type}, ${refId}, ${note ?? null}
        from credited
      )
      select
        (select balance from credited) as balance,
        coalesce((select claimed from wallet_check), false) as wallet_ready,
        (select balance from wallet_check) as current_balance
    `);
    return result.rows[0];
  };

  let row:
    | { balance: number | null; wallet_ready: boolean; current_balance: number | null }
    | undefined;
  try {
    row = await attempt();
  } catch (err) {
    if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
      return readWalletBalance(userId);
    }
    throw err;
  }
  if (!row?.wallet_ready) {
    await ensureWalletWithSignupBonus(userId);
    try {
      row = await attempt();
    } catch (err) {
      if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
        return readWalletBalance(userId);
      }
      throw err;
    }
  }
  if (row && row.balance !== null && row.balance !== undefined) return Number(row.balance);
  if (row && row.current_balance !== null && row.current_balance !== undefined) {
    return Number(row.current_balance);
  }
  return readWalletBalance(userId);
}

export interface SettledOrderResult {
  settled: boolean;
  orderId: string;
  userId?: string;
  creditsGranted?: number;
  balance?: number;
}

export interface SettleOrderVerification {
  expectedAmountCents?: number | null;
  expectedCurrency?: string | null;
  expectedUserId?: string | null;
}

/**
 * Atomically transitions a PENDING payment order to PAID, adds purchased
 * credits to the wallet, and records the PURCHASE ledger entry in one SQL
 * statement so partial settlement cannot occur.
 */
export async function settlePaidOrderAndGrantCredits(
  orderId: string,
  externalId: string,
  verification?: SettleOrderVerification
): Promise<SettledOrderResult> {
  if (!UUID_RE.test(orderId)) {
    return { settled: false, orderId };
  }

  const db = getDb();
  const orderRow = (
    await db
      .select({
        userId: paymentOrders.userId,
        status: paymentOrders.status,
        amountCents: paymentOrders.amountCents,
        currency: paymentOrders.currency,
        externalId: paymentOrders.externalId,
      })
      .from(paymentOrders)
      .where(eq(paymentOrders.id, orderId))
      .limit(1)
  )[0];

  if (!orderRow || orderRow.status !== "PENDING") {
    return { settled: false, orderId, userId: orderRow?.userId };
  }

  if (
    verification?.expectedUserId &&
    verification.expectedUserId !== orderRow.userId
  ) {
    console.error(`[billing] Order ${orderId} userId mismatch during settlement`);
    return { settled: false, orderId, userId: orderRow.userId };
  }
  if (
    typeof verification?.expectedAmountCents === "number" &&
    verification.expectedAmountCents !== orderRow.amountCents
  ) {
    console.error(`[billing] Order ${orderId} amount mismatch during settlement`);
    return { settled: false, orderId, userId: orderRow.userId };
  }
  if (
    verification?.expectedCurrency &&
    verification.expectedCurrency.toLowerCase() !== orderRow.currency.toLowerCase()
  ) {
    console.error(`[billing] Order ${orderId} currency mismatch during settlement`);
    return { settled: false, orderId, userId: orderRow.userId };
  }
  if (orderRow.externalId && orderRow.externalId !== externalId) {
    console.error(`[billing] Order ${orderId} externalId mismatch during settlement`);
    return { settled: false, orderId, userId: orderRow.userId };
  }

  await ensureWalletWithSignupBonus(orderRow.userId);

  let row: { user_id: string; balance: number; credits_granted: number } | undefined;
  try {
    const result = await db.execute<{
      user_id: string;
      balance: number;
      credits_granted: number;
    }>(sql`
      with paid as (
        update ${paymentOrders}
        set status = 'PAID', external_id = ${externalId}, paid_at = now()
        where ${paymentOrders.id} = ${orderId}::uuid
          and ${paymentOrders.status} = 'PENDING'
        returning id, user_id, package_id, credits_granted
      ),
      credited as (
        update ${creditWallets} cw
        set balance = cw.balance + paid.credits_granted, updated_at = now()
        from paid
        where cw.user_id = paid.user_id
          and not exists (
            select 1 from ${creditLedger} cl
            where cl.user_id = paid.user_id
              and cl.type = 'PURCHASE'
              and cl.ref_id = paid.id::text
          )
        returning cw.user_id, cw.balance, paid.id as order_id, paid.package_id, paid.credits_granted
      ),
      recorded as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select
          user_id,
          credits_granted,
          'PURCHASE',
          order_id::text,
          'Stripe credit pack purchase (' || package_id || ')'
        from credited
      )
      select user_id, balance, credits_granted from credited
    `);
    row = result.rows[0];
  } catch (err) {
    if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
      return { settled: false, orderId, userId: orderRow.userId };
    }
    throw err;
  }

  if (!row) {
    return { settled: false, orderId, userId: orderRow.userId };
  }

  return {
    settled: true,
    orderId,
    userId: row.user_id,
    creditsGranted: Number(row.credits_granted),
    balance: Number(row.balance),
  };
}

/**
 * Marks a PENDING payment order as FAILED (e.g. when Stripe checkout session expires).
 */
export async function expirePendingPaymentOrder(
  orderId: string,
  externalId?: string | null
): Promise<boolean> {
  if (!UUID_RE.test(orderId)) return false;
  const db = getDb();
  const result = await db.execute<{ id: string }>(sql`
    update ${paymentOrders}
    set status = 'FAILED'
    where ${paymentOrders.id} = ${orderId}::uuid
      and ${paymentOrders.status} = 'PENDING'
      and (${externalId ?? null}::text is null or external_id is null or external_id = ${externalId ?? null}::text)
    returning id
  `);
  return result.rows.length > 0;
}

export interface CreateHeldPackInput {
  packId: string;
  userId: string;
  gridSize: GridSize;
  styleId: string;
  themeId: string;
  captionMode: CaptionMode;
  userPrompt: string;
  slotsConfig: StickerSlotSnapshot[];
  referenceImages: ReferenceImageRecord[];
  creditsCost: number;
  holdNote: string;
  initialStatus?: "PENDING" | "PROCESSING";
}

/**
 * Atomically deducts credits, inserts the PENDING (or PROCESSING) sticker pack,
 * and writes the HOLD ledger entry in one SQL statement. Returns null on
 * insufficient balance; throws and rolls back all changes if any insert fails.
 */
export async function holdCreditsAndCreatePack(
  input: CreateHeldPackInput
): Promise<number | null> {
  const db = getDb();
  const initialStatus = input.initialStatus === "PROCESSING" ? "PROCESSING" : "PENDING";

  const attempt = async () => {
    const result = await db.execute<{
      balance: number | null;
      wallet_ready: boolean;
    }>(sql`
      with wallet_check as (
        select
          user_id,
          coalesce((to_jsonb(cw)->>'signup_bonus_claimed')::boolean, true) as claimed
        from ${creditWallets} cw
        where cw.user_id = ${input.userId}
      ),
      held as (
        update ${creditWallets} cw
        set balance = cw.balance - ${input.creditsCost}::integer, updated_at = now()
        from wallet_check wc
        where cw.user_id = wc.user_id
          and wc.claimed = true
          and cw.balance >= ${input.creditsCost}::integer
        returning cw.user_id, cw.balance
      ),
      created_pack as (
        insert into ${stickerPacks} (
          id,
          user_id,
          status,
          grid_size,
          style_id,
          theme_id,
          caption_mode,
          user_prompt,
          slots_config,
          reference_keys,
          credits_cost
        )
        select
          ${input.packId}::uuid,
          held.user_id,
          ${initialStatus},
          ${input.gridSize},
          ${input.styleId},
          ${input.themeId},
          ${input.captionMode},
          ${input.userPrompt},
          ${JSON.stringify(input.slotsConfig)}::jsonb,
          ${JSON.stringify(input.referenceImages)}::jsonb,
          ${input.creditsCost}::integer
        from held
        returning id
      ),
      recorded as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select
          held.user_id,
          ${-input.creditsCost}::integer,
          'HOLD',
          created_pack.id::text,
          ${input.holdNote}
        from held
        join created_pack on true
      )
      select
        (select balance from held) as balance,
        coalesce((select claimed from wallet_check), false) as wallet_ready
    `);
    return result.rows[0];
  };

  let row = await attempt();
  if (!row?.wallet_ready) {
    await ensureWalletWithSignupBonus(input.userId);
    row = await attempt();
  }
  return row && row.balance !== null && row.balance !== undefined ? Number(row.balance) : null;
}

export interface CreateHeldPackWithRebateInput extends CreateHeldPackInput {
  rebateLookId?: string;
  expectedCreditCost?: number;
}

export interface HeldPackWithRebateResult {
  balance: number;
  creditsCost: number;
  rebateApplied: number;
}

interface ChangedPackQuote {
  priceChanged: true;
  creditsCost: number;
  rebateAmount: number;
}

/**
 * Atomically verifies an optional lookbook rebate (via existing credit_ledger
 * records with zero schema migrations), deducts the net credits, creates the
 * pack, records the HOLD entry, and marks the lookbook rebate redeemed in one
 * serialized SQL statement.
 *
 * If the resulting pack later transitions to FAILED, the rebate automatically
 * becomes eligible again on retry because failed packs do not block redemption.
 */
export async function holdCreditsAndCreatePackWithRebate(
  input: CreateHeldPackWithRebateInput
): Promise<HeldPackWithRebateResult | ChangedPackQuote | null> {
  if (!input.rebateLookId || !UUID_RE.test(input.rebateLookId)) {
    if (input.expectedCreditCost !== undefined && input.expectedCreditCost !== input.creditsCost) {
      return { priceChanged: true, creditsCost: input.creditsCost, rebateAmount: 0 };
    }
    const balance = await holdCreditsAndCreatePack(input);
    return balance === null
      ? null
      : { balance, creditsCost: input.creditsCost, rebateApplied: 0 };
  }

  const db = getDb();
  const initialStatus = input.initialStatus === "PROCESSING" ? "PROCESSING" : "PENDING";
  const { lookRefId, rebateRefId } = lookLedgerRefs(input.rebateLookId);
  const eligibleRebate = sql`
    select abs(cl.delta) as amount
    from ${creditLedger} cl
    where cl.user_id = ${input.userId}
      and cl.type = 'HOLD'
      and cl.ref_id = ${lookRefId}
      and cl.delta < 0
      and not exists (
        select 1 from ${creditLedger} rf
        where rf.user_id = cl.user_id
          and rf.type = 'REFUND'
          and rf.ref_id = cl.ref_id
      )
      and not exists (
        select 1 from ${creditLedger} rb
        left join ${stickerPacks} sp
          on sp.id::text = rb.note
         and sp.user_id = rb.user_id
        where rb.user_id = cl.user_id
          and rb.type = 'ADJUSTMENT'
          and rb.ref_id = ${rebateRefId}
          and coalesce(sp.status, 'COMPLETED') <> 'FAILED'
      )
    order by cl.created_at desc
    limit 1
  `;

  const attempt = async () => {
    const result = await db.execute<{
      balance: number | null;
      net_cost: number | null;
      rebate_amount: number | null;
      wallet_ready: boolean;
    }>(sql`
      with locked_wallet as (
        select
          user_id,
          coalesce((to_jsonb(cw)->>'signup_bonus_claimed')::boolean, true) as claimed
        from ${creditWallets} cw
        where cw.user_id = ${input.userId}
        for update
      ),
      rebate_calc as (
        select lw.user_id, coalesce((${eligibleRebate}), 0)::integer as rebate_amount
        from locked_wallet lw
        where lw.claimed = true
      ),
      quoted as (
        select user_id, rebate_amount, greatest(${input.creditsCost}::integer - rebate_amount, 1) as net_cost
        from rebate_calc
      ),
      held as (
        update ${creditWallets} cw
        set balance = cw.balance - quoted.net_cost, updated_at = now()
        from quoted
        where cw.user_id = quoted.user_id
          and cw.balance >= quoted.net_cost
          and quoted.net_cost = coalesce(${input.expectedCreditCost ?? null}::bigint, quoted.net_cost)
        returning
          cw.user_id,
          cw.balance,
          quoted.net_cost,
          (${input.creditsCost}::integer - quoted.net_cost) as rebate_applied
      ),
      created_pack as (
        insert into ${stickerPacks} (
          id,
          user_id,
          status,
          grid_size,
          style_id,
          theme_id,
          caption_mode,
          user_prompt,
          slots_config,
          reference_keys,
          credits_cost
        )
        select
          ${input.packId}::uuid,
          held.user_id,
          ${initialStatus},
          ${input.gridSize},
          ${input.styleId},
          ${input.themeId},
          ${input.captionMode},
          ${input.userPrompt},
          ${JSON.stringify(input.slotsConfig)}::jsonb,
          ${JSON.stringify(input.referenceImages)}::jsonb,
          held.net_cost
        from held
        returning id
      ),
      recorded_hold as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select
          held.user_id,
          -held.net_cost,
          'HOLD',
          created_pack.id::text,
          case
            when held.rebate_applied > 0 then ${input.holdNote} || ' (lookbook rebate -' || held.rebate_applied::text || ')'
            else ${input.holdNote}
          end
        from held
        join created_pack on true
      ),
      recorded_rebate as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select
          held.user_id,
          0,
          'ADJUSTMENT',
          ${rebateRefId},
          created_pack.id::text
        from held
        join created_pack on true
        where held.rebate_applied > 0
      )
      select
        (select balance from held) as balance,
        (select net_cost from quoted) as net_cost,
        (select rebate_amount from quoted) as rebate_amount,
        coalesce((select claimed from locked_wallet), false) as wallet_ready
    `);
    return result.rows[0];
  };

  const runWithRebateRetry = async () => {
    try {
      return await attempt();
    } catch (err) {
      if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
        return attempt();
      }
      throw err;
    }
  };

  let row = await runWithRebateRetry();
  if (!row?.wallet_ready) {
    await ensureWalletWithSignupBonus(input.userId);
    row = await runWithRebateRetry();
  }
  if (row?.net_cost == null) return null;
  const creditsCost = Number(row.net_cost);
  if (input.expectedCreditCost !== undefined && input.expectedCreditCost !== creditsCost) {
    return { priceChanged: true, creditsCost, rebateAmount: Number(row.rebate_amount) };
  }
  if (row.balance == null) {
    // A wallet lock can expose a newer balance without refreshing the ledger
    // snapshot. No insert ran to detect the competing redemption. Recheck only
    // eligibility, never the debit, even if the wallet has since been topped up.
    if (input.expectedCreditCost !== undefined && creditsCost < input.creditsCost) {
      const { rows } = await db.execute(eligibleRebate);
      if (!rows.length) {
        return { priceChanged: true, creditsCost: input.creditsCost, rebateAmount: 0 };
      }
    }
    return null;
  }
  return {
    balance: Number(row.balance),
    creditsCost,
    rebateApplied: input.creditsCost - creditsCost,
  };
}

/**
 * Atomically transitions an active pack (PENDING/PROCESSING) to FAILED,
 * refunds credits to the wallet, and writes a single REFUND ledger entry.
 */
export async function failPackAndRefundCredits(params: {
  packId: string;
  userId: string;
  creditsCost: number;
  errorMessage: string;
  refundNote: string;
}): Promise<{ refunded: boolean; balance: number }> {
  const db = getDb();
  const truncatedError = params.errorMessage.slice(0, 500);

  const attempt = async () => {
    const result = await db.execute<{
      balance: number | null;
      wallet_ready: boolean;
    }>(sql`
      with wallet_check as (
        select
          coalesce((to_jsonb(cw)->>'signup_bonus_claimed')::boolean, true) as claimed
        from ${creditWallets} cw
        where cw.user_id = ${params.userId}
      ),
      failed as (
        update ${stickerPacks}
        set status = 'FAILED', error_message = ${truncatedError}, updated_at = now()
        where ${stickerPacks.id} = ${params.packId}::uuid
          and ${stickerPacks.userId} = ${params.userId}
          and ${stickerPacks.status} in ('PENDING', 'PROCESSING')
          and exists (select 1 from wallet_check wc where wc.claimed = true)
        returning id, user_id
      ),
      refunded as (
        update ${creditWallets} cw
        set balance = cw.balance + ${params.creditsCost}::integer, updated_at = now()
        from failed
        where cw.user_id = failed.user_id
          and not exists (
            select 1 from ${creditLedger} cl
            where cl.user_id = failed.user_id
              and cl.type = 'REFUND'
              and cl.ref_id = failed.id::text
          )
        returning cw.user_id, cw.balance, failed.id as pack_id
      ),
      recorded as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select user_id, ${params.creditsCost}::integer, 'REFUND', pack_id::text, ${params.refundNote}
        from refunded
      ),
      released_rebate as (
        delete from ${creditLedger} cl
        using failed
        where cl.user_id = failed.user_id
          and cl.type = 'ADJUSTMENT'
          and cl.delta = 0
          and cl.ref_id like 'look-rebate:%'
          and cl.note = failed.id::text
      )
      select
        (select balance from refunded) as balance,
        coalesce((select claimed from wallet_check), false) as wallet_ready
    `);
    return result.rows[0];
  };

  let row: { balance: number | null; wallet_ready: boolean } | undefined;
  try {
    row = await attempt();
  } catch (err) {
    if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
      return { refunded: false, balance: await readWalletBalance(params.userId) };
    }
    throw err;
  }
  if (!row?.wallet_ready) {
    await ensureWalletWithSignupBonus(params.userId);
    try {
      row = await attempt();
    } catch (err) {
      if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
        return { refunded: false, balance: await readWalletBalance(params.userId) };
      }
      throw err;
    }
  }
  if (row && row.balance !== null && row.balance !== undefined) {
    return { refunded: true, balance: Number(row.balance) };
  }
  // A competing refund may have committed while we waited for the pack
  // lock. Its wallet update isn't visible in the original statement snapshot.
  return { refunded: false, balance: await readWalletBalance(params.userId) };
}

export type AdjustUserCreditsResult =
  | {
      ok: true;
      changed: boolean;
      oldBalance: number;
      newBalance: number;
      delta: number;
    }
  | {
      ok: false;
      error: "USER_NOT_FOUND" | "INVALID_AMOUNT" | "INSUFFICIENT_BALANCE" | "BALANCE_CHANGED";
      currentBalance?: number;
    };

/**
 * Atomically adjusts a user's credit balance (by relative delta or absolute target)
 * and writes the matching ADJUSTMENT ledger row in a single SQL statement.
 * Rejects adjustments that would leave a negative balance and is idempotent per refId.
 * Record an accepted set-to-current request with delta zero so its replay
 * cannot undo a later purchase. Only nonzero adjustments update the wallet.
 */
export async function adjustUserCredits(params: {
  userId: string;
  mode: "delta" | "set";
  amount: number;
  expectedBalance?: number;
  refId: string;
  note: string;
}): Promise<AdjustUserCreditsResult> {
  if (!Number.isSafeInteger(params.amount)) {
    return { ok: false, error: "INVALID_AMOUNT" };
  }
  if (params.mode === "delta" && params.amount === 0) {
    return { ok: false, error: "INVALID_AMOUNT" };
  }
  if (params.mode === "set" && params.amount < 0) {
    return { ok: false, error: "INVALID_AMOUNT" };
  }

  const db = getDb();
  const existingUser = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, params.userId))
    .limit(1);
  if (existingUser.length === 0) {
    return { ok: false, error: "USER_NOT_FOUND" };
  }

  await ensureWalletWithSignupBonus(params.userId);
  const truncatedNote = params.note.trim().slice(0, 500);

  type AdjustmentRow = {
    old_balance: number;
    new_balance: number;
    applied_delta: number;
    applied: boolean;
    rejection: "BALANCE_CHANGED" | "INSUFFICIENT_BALANCE" | null;
  };
  let row: AdjustmentRow | undefined;
  try {
    const result = await db.execute<AdjustmentRow>(sql`
      with locked as (
        select user_id, balance
        from ${creditWallets}
        where ${creditWallets.userId} = ${params.userId}
        for update
      ),
      calc as (
        select
          user_id,
          case
            when ${params.mode}::text = 'set' then ${params.amount}::integer
            else balance + ${params.amount}::integer
          end as target_balance,
          case
            when ${params.mode}::text = 'set' then (${params.amount}::integer - balance)
            else ${params.amount}::integer
          end as planned_delta
        from locked
        -- Compare after acquiring the lock. Older clients omit the preview.
        where balance = coalesce(${params.expectedBalance ?? null}::integer, balance)
      ),
      recorded as (
        insert into ${creditLedger} (user_id, delta, type, ref_id, note)
        select user_id, planned_delta, 'ADJUSTMENT', ${params.refId}, ${truncatedNote}
        from calc
        where calc.target_balance >= 0
          and not exists (
            select 1 from ${creditLedger} cl
            where cl.user_id = calc.user_id
              and cl.type = 'ADJUSTMENT'
              and cl.ref_id = ${params.refId}
          )
        returning user_id, delta
      ),
      updated as (
        update ${creditWallets} cw
        set balance = calc.target_balance, updated_at = now()
        from calc join recorded using (user_id)
        where cw.user_id = calc.user_id and recorded.delta <> 0
        returning cw.user_id, cw.balance as new_balance, recorded.delta
      )
      select
        locked.balance as old_balance,
        coalesce(updated.new_balance, locked.balance) as new_balance,
        coalesce(updated.delta, 0) as applied_delta,
        (updated.user_id is not null) as applied,
        case
          when calc.user_id is null then 'BALANCE_CHANGED'
          when calc.target_balance < 0 then 'INSUFFICIENT_BALANCE'
        end as rejection
      from locked
      left join calc using (user_id)
      left join updated using (user_id)
    `);
    row = result.rows[0];
  } catch (err) {
    if (isPgUniqueViolation(err, "credit_ledger_user_type_ref_uidx")) {
      const current = await readWalletBalance(params.userId);
      return {
        ok: true,
        changed: false,
        oldBalance: current,
        newBalance: current,
        delta: 0,
      };
    }
    throw err;
  }
  if (!row) {
    return { ok: false, error: "USER_NOT_FOUND" };
  }
  // A successful retry may have committed while this statement waited for the lock.
  if (row.rejection && !(await hasCreditEntry(params.userId, "ADJUSTMENT", params.refId))) {
    return {
      ok: false,
      error: row.rejection,
      currentBalance: Number(row.old_balance),
    };
  }
  return {
    ok: true,
    changed: Boolean(row.applied),
    oldBalance: Number(row.old_balance),
    newBalance: Number(row.new_balance),
    delta: Number(row.applied_delta),
  };
}
