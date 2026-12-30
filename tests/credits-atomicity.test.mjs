import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import * as schema from "../src/db/schema.ts";
import { getSignupBonusCredits } from "../src/config/pricing.ts";
import * as accessControl from "../src/lib/access-control.ts";

const require = createRequire(import.meta.url);
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

function load(relPath, mocks) {
  const source = fs.readFileSync(new URL(`../${relPath}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])((id) => {
    if (id in mocks) return mocks[id];
    if (id.startsWith("@/")) throw new Error(`Unmocked import ${id} in ${relPath}`);
    return require(id);
  }, mod, mod.exports);
  return mod.exports;
}

async function createDbFixture(t, { unmigrated = false } = {}) {
  const prevBonus = process.env.CREDITS_SIGNUP_BONUS;
  const prevVip = process.env.CREDITS_VIP_EMAILS;
  process.env.CREDITS_SIGNUP_BONUS = "20";
  process.env.CREDITS_VIP_EMAILS = "";
  t.after(() => {
    for (const [k, v] of [
      ["CREDITS_SIGNUP_BONUS", prevBonus],
      ["CREDITS_VIP_EMAILS", prevVip],
    ]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  if (unmigrated) {
    await pg.exec("alter table credit_wallets drop column signup_bonus_claimed;");
  }

  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const credits = load("src/lib/credits.ts", {
    "@/db": db,
    "@/config/pricing": { getSignupBonusCredits },
    "@/lib/access-control": accessControl,
  });

  return { pg, db, credits };
}

test("store receipts require an exact owner and charge and reflect the current wallet and a matching refund", async (t) => {
  const { pg, credits } = await createDbFixture(t);
  await pg.exec(`insert into "user" (id, name, email) values
    ('artist', 'Artist', 'artist@example.invalid'), ('other', 'Other', 'other@example.invalid');`);
  const ref = `${crypto.randomUUID()}:asset:cover:${crypto.randomUUID()}`;
  assert.equal(await credits.getAssetCreditReceipt("artist", ref), null);
  assert.equal((await pg.query("select * from credit_wallets")).rows.length, 0);
  await credits.getCreditBalance("artist");
  await credits.getCreditBalance("other");
  assert.equal(await credits.holdCredits("artist", 5, ref, "first"), 15);
  assert.equal(await credits.getAssetCreditReceipt("other", ref), null);
  assert.equal(await credits.holdCredits("artist", 5, "another", "second"), 10);
  assert.deepEqual(await credits.getAssetCreditReceipt("artist", ref), { refId: ref, remainingBalance: 10, refunded: false });
  assert.equal(await credits.addCredits("artist", 5, "REFUND", ref, "refund"), 15);
  assert.deepEqual(await credits.getAssetCreditReceipt("artist", ref), { refId: ref, remainingBalance: 15, refunded: true });
  assert.deepEqual(await credits.getAssetCreditReceipt("artist", "another"), { refId: "another", remainingBalance: 15, refunded: false });
});

test("old asset holds block case-only replays and match refunds only by the original ledger ID", async t => {
  const { pg, credits } = await createDbFixture(t);
  const pack = "cc66bb55-2222-4333-8444-555555555555";
  const request = "aaaabbbb-cccc-4333-8444-555555555555";
  const ref = `${pack}:asset:icon:${request}`;
  const old = `${pack}:asset:icon:${request.toUpperCase()}`;
  const mixed = `${pack.toUpperCase()}:asset:icon:${request}`;
  await pg.exec(`insert into "user" (id, name, email) values ('artist','Artist','artist@example.invalid');
    insert into credit_wallets (user_id, balance) values ('artist',15);`);
  const record = (type, delta, id) => pg.query(
    "insert into credit_ledger (user_id, type, delta, ref_id) values ('artist',$1,$2,$3)", [type, delta, id]
  );
  await record("HOLD", -5, old);
  assert.equal(await credits.hasCreditHold("artist", ref), true);
  assert.equal(await credits.holdCredits("artist", 5, ref), null);
  assert.equal(await credits.getCreditBalance("artist"), 15);
  assert.equal(await credits.hasCreditHold("artist", ref.replace("icon", "cover")), false);
  assert.equal(await credits.getAssetCreditReceipt("other", ref), null);
  assert.equal((await credits.getAssetCreditReceipt("artist", ref)).refId, old);
  await record("HOLD", -5, mixed);
  await record("REFUND", 5, mixed);
  assert.equal((await credits.getAssetCreditReceipt("artist", mixed)).refunded, true);
  assert.equal((await credits.getAssetCreditReceipt("artist", old)).refunded, false);
  assert.equal(await credits.getAssetCreditReceipt("artist", ref), null, "Ambiguous spelling cannot confirm either charge");
  assert.equal(await credits.holdCredits("artist", 5, ref), null);
  assert.equal(await credits.getCreditBalance("artist"), 15);
});

test("Stripe webhook settlement commits order, wallet, and PURCHASE ledger atomically and tolerates retries", async (t) => {
  const { pg, credits } = await createDbFixture(t);
  const orderId = "11111111-2222-4333-8444-555555555555";

  await pg.exec(`
    insert into "user" (id, name, email) values ('buyer', 'Buyer', 'buyer@example.invalid');
    insert into payment_orders (id, user_id, package_id, provider, amount_cents, currency, credits_granted, status)
    values ('${orderId}', 'buyer', 'pack-starter', 'stripe', 499, 'usd', 50, 'PENDING');
  `);

  let verifyOutcome = { orderId, externalId: "cs_test_123", paid: true };
  let verifyError = null;
  const webhookRoute = load("src/app/api/webhooks/stripe/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/credits": credits,
    "@/lib/payment/stripe": {
      StripePaymentProvider: class {
        async verifyWebhook() {
          if (verifyError) throw verifyError;
          return verifyOutcome;
        }
      },
    },
  });

  // 1. Simulate a ledger write failure during settlement — order MUST stay PENDING and wallet untouched.
  await credits.getCreditBalance("buyer"); // initializes signup bonus = 20
  await pg.exec(
    `alter table credit_ledger add constraint fail_purchase check (type <> 'PURCHASE');`
  );

  const failedRes = await webhookRoute.POST(new Request("https://sticker.example/api/webhooks/stripe", { method: "POST" }));
  assert.equal(failedRes.status, 500);

  const afterFailureOrder = (await pg.query(`select status, paid_at from payment_orders where id = '${orderId}'`)).rows[0];
  assert.equal(afterFailureOrder.status, "PENDING");
  assert.equal(afterFailureOrder.paid_at, null);
  assert.equal(await credits.getCreditBalance("buyer"), 20);
  const afterFailureLedger = await credits.getCreditLedger("buyer");
  assert.equal(afterFailureLedger.filter((r) => r.type === "PURCHASE").length, 0);

  // 2. Transient DB error resolves — Stripe retry succeeds and grants credits exactly once.
  await pg.exec(`alter table credit_ledger drop constraint fail_purchase;`);

  const okRes = await webhookRoute.POST(new Request("https://sticker.example/api/webhooks/stripe", { method: "POST" }));
  assert.equal(okRes.status, 200);

  const afterSuccessOrder = (await pg.query(`select status, external_id, paid_at from payment_orders where id = '${orderId}'`)).rows[0];
  assert.equal(afterSuccessOrder.status, "PAID");
  assert.equal(afterSuccessOrder.external_id, "cs_test_123");
  assert.ok(afterSuccessOrder.paid_at);
  assert.equal(await credits.getCreditBalance("buyer"), 70);

  // 3. Duplicate and concurrent webhook retries do not double-grant credits.
  const retries = await Promise.all([
    webhookRoute.POST(new Request("https://sticker.example/api/webhooks/stripe", { method: "POST" })),
    webhookRoute.POST(new Request("https://sticker.example/api/webhooks/stripe", { method: "POST" })),
  ]);
  assert.deepEqual(retries.map((r) => r.status), [200, 200]);
  assert.equal(await credits.getCreditBalance("buyer"), 70);

  const ledger = await credits.getCreditLedger("buyer");
  const purchases = ledger.filter((r) => r.type === "PURCHASE");
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0].delta, 50);
  assert.equal(purchases[0].refId, orderId);
  assert.equal(ledger.reduce((sum, r) => sum + r.delta, 0), 70);

  // 4. Signature verification failures return 400.
  verifyError = new Error("Invalid stripe-signature");
  const badSigRes = await webhookRoute.POST(new Request("https://sticker.example/api/webhooks/stripe", { method: "POST" }));
  assert.equal(badSigRes.status, 400);
});

test("holdCredits, addCredits, holdCreditsAndCreatePack, and failPackAndRefundCredits are atomic and idempotent", async (t) => {
  const { pg, db, credits } = await createDbFixture(t, { unmigrated: true });
  const packId = "22222222-3333-4444-8555-666666666666";

  await pg.exec(`insert into "user" (id, name, email) values ('creator', 'Creator', 'creator@example.invalid');`);
  assert.equal(await credits.getCreditBalance("creator"), 20);

  // 1. holdCredits rolls back wallet when ledger write fails.
  await pg.exec(`alter table credit_ledger add constraint fail_hold check (type <> 'HOLD');`);
  await assert.rejects(() => credits.holdCredits("creator", 5, "asset-1", "test hold"));
  assert.equal(await credits.getCreditBalance("creator"), 20);

  // 2. holdCreditsAndCreatePack rolls back wallet and pack when ledger write fails.
  const basePack = {
    packId,
    userId: "creator",
    gridSize: "3x3",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    captionMode: "zh",
    userPrompt: "orange cat",
    slotsConfig: [{ index: 0, pose: "wave", caption: "hi" }],
    referenceImages: [],
    creditsCost: 10,
    holdNote: "Generate 3x3 sticker pack",
  };
  await assert.rejects(() => credits.holdCreditsAndCreatePack(basePack));
  assert.equal(await credits.getCreditBalance("creator"), 20);
  assert.equal((await pg.query(`select count(*)::int as cnt from sticker_packs`)).rows[0].cnt, 0);

  await pg.exec(`alter table credit_ledger drop constraint fail_hold;`);

  // 3. Insufficient balance creates no pack and no ledger entry.
  assert.equal(await credits.holdCreditsAndCreatePack({ ...basePack, creditsCost: 25 }), null);
  assert.equal(await credits.getCreditBalance("creator"), 20);
  assert.equal((await pg.query(`select count(*)::int as cnt from sticker_packs`)).rows[0].cnt, 0);

  // 4. Successful holdCreditsAndCreatePack writes wallet, pack, and HOLD together.
  const remaining = await credits.holdCreditsAndCreatePack(basePack);
  assert.equal(remaining, 10);
  assert.equal(await credits.hasCreditHold("creator", packId), true);
  assert.equal(await credits.hasCreditHold("another-user", packId), false);
  assert.equal(await credits.hasCreditHold("creator", "different-request"), false);
  assert.equal((await pg.query(`select status from sticker_packs where id = '${packId}'`)).rows[0].status, "PENDING");
  await pg.exec(`update sticker_packs set status = 'PROCESSING' where id = '${packId}';`);

  // 5. failPackAndRefundCredits rolls back pack status and wallet when ledger write fails.
  await pg.exec(`alter table credit_ledger add constraint fail_refund check (type <> 'REFUND');`);
  await assert.rejects(() =>
    credits.failPackAndRefundCredits({
      packId,
      userId: "creator",
      creditsCost: 10,
      errorMessage: "Provider timeout",
      refundNote: `Auto refund for failed pack ${packId}`,
    })
  );
  assert.equal((await pg.query(`select status from sticker_packs where id = '${packId}'`)).rows[0].status, "PROCESSING");
  assert.equal(await credits.getCreditBalance("creator"), 10);

  // 6. Once healthy, failPackAndRefundCredits succeeds and duplicate calls never double-refund.
  await pg.exec(`alter table credit_ledger drop constraint fail_refund;`);
  const firstFail = await credits.failPackAndRefundCredits({
    packId,
    userId: "creator",
    creditsCost: 10,
    errorMessage: "Provider timeout",
    refundNote: `Auto refund for failed pack ${packId}`,
  });
  assert.deepEqual(firstFail, { refunded: true, balance: 20 });

  const retry = {
    packId,
    userId: "creator",
    creditsCost: 10,
    errorMessage: "Provider timeout retry",
    refundNote: `Auto refund for failed pack ${packId}`,
  };
  const secondFail = await credits.failPackAndRefundCredits(retry);
  assert.deepEqual(secondFail, { refunded: false, balance: 20 });

  await t.test("a concurrent retry reads the balance after the winning refund commits", async (t) => {
    // PostgreSQL rechecks the locked pack row but retains the earlier wallet snapshot.
    const connection = db.getDb();
    t.mock.method(db, "getDb", () => connection);
    t.mock.method(connection, "execute", async () => ({
      rows: [{ balance: null, wallet_ready: true, current_balance: remaining }],
    }), { times: 1 });
    assert.deepEqual(await credits.failPackAndRefundCredits(retry), { refunded: false, balance: 20 });
  });

  // 7. Standalone addCredits is also idempotent per (userId, type, refId).
  assert.equal(await credits.addCredits("creator", 5, "REFUND", "asset-ref-1", "asset refund"), 25);
  assert.equal(await credits.addCredits("creator", 5, "REFUND", "asset-ref-1", "asset refund dup"), 25);
  assert.equal(await credits.hasCreditHold("creator", "asset-ref-1"), false);

  const ledger = await credits.getCreditLedger("creator");
  assert.equal(ledger.filter((r) => r.type === "HOLD" && r.refId === packId).length, 1);
  assert.equal(ledger.filter((r) => r.type === "REFUND" && r.refId === packId).length, 1);
  assert.equal(ledger.filter((r) => r.type === "REFUND" && r.refId === "asset-ref-1").length, 1);
  assert.equal(ledger.reduce((sum, r) => sum + r.delta, 0), 25);
});
