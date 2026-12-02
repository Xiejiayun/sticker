import { desc, eq, sql, type SQL } from "drizzle-orm";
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
import { requiresVerifiedEmail } from "@/lib/verification-email";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function ensureWalletWithSignupBonus(userId: string): Promise<number> {
  const db = getDb();
  const verifyEmail = requiresVerifiedEmail();
  // Without the migration, all existing wallets must be treated as already claimed.
  const claimState = verifyEmail ? creditWallets.signupBonusClaimed
    : sql<boolean>`coalesce((to_jsonb(${creditWallets})->>'signup_bonus_claimed')::boolean, true)`;
  const readWallet = async () => (await db.select({ balance: creditWallets.balance, claimed: claimState })
    .from(creditWallets).where(eq(creditWallets.userId, userId)).limit(1))[0];
  let wallet = await readWallet();
  if (wallet?.claimed) return wallet.balance;
  const userRow = (
    await db.select({ email: user.email }).from(user).where(eq(user.id, userId)).limit(1)
  )[0];
  const bonus = getSignupBonusCreditsForEmail(userRow?.email, getSignupBonusCredits());
  const grant = async (mutation: SQL) => {
    const result = await db.execute<{ balance: number }>(sql`
      with claimed as (${mutation} returning user_id, balance), recorded as (
        insert into ${creditLedger} (user_id, delta, type, note)
        select user_id, ${bonus}::integer, 'SIGNUP_BONUS', 'Welcome signup bonus credits' from claimed
        where ${bonus}::integer > 0
      ) select balance from claimed
    `);
    return result.rows[0]?.balance;
  };
  if (!wallet && !verifyEmail) {
    const opened = await grant(sql`insert into ${creditWallets} (user_id, balance) values (${userId}, ${bonus}) on conflict (user_id) do nothing`);
    if (opened !== undefined) return opened;
    wallet = await readWallet();
    if (!wallet) throw new Error("Credit wallet was not created");
    if (wallet.claimed) return wallet.balance;
  }
  if (!wallet) {
    await db.insert(creditWallets).values({ userId, balance: 0, signupBonusClaimed: false }).onConflictDoNothing();
  }
  const eligible = verifyEmail
    ? sql`exists (select 1 from ${user} where ${user.id} = ${userId} and ${user.emailVerified})`
    : sql`true`;
  const claimed = await grant(sql`
    update ${creditWallets} set signup_bonus_claimed = true, balance = balance + ${bonus}, updated_at = now()
    where ${creditWallets.userId} = ${userId} and not ${creditWallets.signupBonusClaimed} and ${eligible}
  `);
  return claimed ?? (await readWallet())?.balance ?? 0;
}

export async function getCreditBalance(userId: string): Promise<number> {
  return ensureWalletWithSignupBonus(userId);
}

export async function getCreditLedger(userId: string, limit = 30) {
  const db = getDb();
  return db
    .select()
    .from(creditLedger)
    .where(eq(creditLedger.userId, userId))
    .orderBy(desc(creditLedger.createdAt))
    .limit(limit);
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

/**
 * Atomically deducts credits and writes the matching HOLD ledger row in a
 * single SQL statement if balance >= cost and no HOLD exists for refId.
 * Returns the new balance on success, or null if insufficient balance.
 */
export async function holdCredits(
  userId: string,
  cost: number,
  refId: string,
  note?: string
): Promise<number | null> {
  await ensureWalletWithSignupBonus(userId);
  const db = getDb();
  const ledgerNote = note ?? "Sticker pack generation hold";

  const result = await db.execute<{ balance: number }>(sql`
    with held as (
      update ${creditWallets}
      set balance = balance - ${cost}::integer, updated_at = now()
      where ${creditWallets.userId} = ${userId}
        and ${creditWallets.balance} >= ${cost}::integer
        and not exists (
          select 1 from ${creditLedger}
          where ${creditLedger.userId} = ${userId}
            and ${creditLedger.type} = 'HOLD'
            and ${creditLedger.refId} = ${refId}
        )
      returning user_id, balance
    ),
    recorded as (
      insert into ${creditLedger} (user_id, delta, type, ref_id, note)
      select user_id, ${-cost}::integer, 'HOLD', ${refId}, ${ledgerNote}
      from held
    )
    select balance from held
  `);

  const row = result.rows[0];
  return row ? Number(row.balance) : null;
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
  await ensureWalletWithSignupBonus(userId);
  const db = getDb();

  const result = await db.execute<{ balance: number }>(sql`
    with credited as (
      update ${creditWallets}
      set balance = balance + ${amount}::integer, updated_at = now()
      where ${creditWallets.userId} = ${userId}
        and not exists (
          select 1 from ${creditLedger}
          where ${creditLedger.userId} = ${userId}
            and ${creditLedger.type} = ${type}
            and ${creditLedger.refId} = ${refId}
        )
      returning user_id, balance
    ),
    recorded as (
      insert into ${creditLedger} (user_id, delta, type, ref_id, note)
      select user_id, ${amount}::integer, ${type}, ${refId}, ${note ?? null}
      from credited
    )
    select balance from credited
  `);

  const row = result.rows[0];
  if (row) return Number(row.balance);
  return readWalletBalance(userId);
}

export interface SettledOrderResult {
  settled: boolean;
  orderId: string;
  userId?: string;
  creditsGranted?: number;
  balance?: number;
}

/**
 * Atomically transitions a PENDING payment order to PAID, adds purchased
 * credits to the wallet, and records the PURCHASE ledger entry in one SQL
 * statement so partial settlement cannot occur.
 */
export async function settlePaidOrderAndGrantCredits(
  orderId: string,
  externalId: string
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
      })
      .from(paymentOrders)
      .where(eq(paymentOrders.id, orderId))
      .limit(1)
  )[0];

  if (!orderRow || orderRow.status !== "PENDING") {
    return { settled: false, orderId, userId: orderRow?.userId };
  }

  await ensureWalletWithSignupBonus(orderRow.userId);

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

  const row = result.rows[0];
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
}

/**
 * Atomically deducts credits, inserts the PENDING sticker pack, and writes the
 * HOLD ledger entry in one SQL statement. Returns null on insufficient balance;
 * throws and rolls back all changes if any insert fails.
 */
export async function holdCreditsAndCreatePack(
  input: CreateHeldPackInput
): Promise<number | null> {
  await ensureWalletWithSignupBonus(input.userId);
  const db = getDb();

  const result = await db.execute<{ balance: number }>(sql`
    with held as (
      update ${creditWallets}
      set balance = balance - ${input.creditsCost}::integer, updated_at = now()
      where ${creditWallets.userId} = ${input.userId}
        and ${creditWallets.balance} >= ${input.creditsCost}::integer
      returning user_id, balance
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
        'PENDING',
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
    select balance from held
  `);

  const row = result.rows[0];
  return row ? Number(row.balance) : null;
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
  await ensureWalletWithSignupBonus(params.userId);
  const db = getDb();
  const truncatedError = params.errorMessage.slice(0, 500);

  const result = await db.execute<{ balance: number }>(sql`
    with failed as (
      update ${stickerPacks}
      set status = 'FAILED', error_message = ${truncatedError}, updated_at = now()
      where ${stickerPacks.id} = ${params.packId}::uuid
        and ${stickerPacks.userId} = ${params.userId}
        and ${stickerPacks.status} in ('PENDING', 'PROCESSING')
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
    )
    select balance from refunded
  `);

  const row = result.rows[0];
  if (row) {
    return { refunded: true, balance: Number(row.balance) };
  }
  return { refunded: false, balance: await readWalletBalance(params.userId) };
}
