import * as captions from "../src/config/captions.mjs";
import { createCopy } from "../src/i18n/copy.ts";
import zhMessages from "../src/messages/zh.json" with { type: "json" };
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import * as schema from "../src/db/schema.ts";
import * as pricing from "../src/config/pricing.ts";
import * as accessControl from "../src/lib/access-control.ts";
import * as studioRequest from "../src/lib/studio-request.ts";
import * as packRequestId from "../src/lib/pack-request-id.ts";

const require = createRequire(import.meta.url);
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

function load(relPath, mocks) {
  const source = fs.readFileSync(new URL(`../${relPath}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: relPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])((id) => {
    if (id in mocks) return mocks[id];
    if (id.startsWith("@/")) throw new Error(`Unmocked import ${id} in ${relPath}`);
    return require(id);
  }, mod, mod.exports);
  return mod.exports;
}

test("pricing page returns 404 when NEXT_PUBLIC_BILLING_ENABLED is not enabled", async (t) => {
  const prev = process.env.NEXT_PUBLIC_BILLING_ENABLED;
  delete process.env.NEXT_PUBLIC_BILLING_ENABLED;
  t.after(() => {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_BILLING_ENABLED;
    else process.env.NEXT_PUBLIC_BILLING_ENABLED = prev;
  });

  const notFoundError = new Error("NEXT_NOT_FOUND");
  const pageMod = load("src/app/[locale]/pricing/page.tsx", {
    react: { Suspense: "Suspense" },
    "react/jsx-runtime": {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    },
    "next/navigation": {
      notFound: () => {
        throw notFoundError;
      },
    },
    "next-intl": { NextIntlClientProvider: "NextIntlClientProvider" },
    "next-intl/server": {
      getMessages: async () => zhMessages,
      setRequestLocale: () => {},
    },
    "@/components/pricing/PricingClient": { PricingClient: "PricingClient" },
    "@/components/pricing/PricingFromQuery": { PricingFromQuery: "PricingFromQuery" },
    "@/config/pricing": pricing,
    "@/i18n/route-messages": { pickRouteMessages: () => ({}) },
  });

  assert.equal(pricing.isBillingPageEnabled(), false);
  await assert.rejects(
    () => pageMod.default({ params: Promise.resolve({ locale: "zh" }) }),
    (err) => err === notFoundError
  );

  process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
  assert.equal(pricing.isBillingPageEnabled(), true);
  const rendered = await pageMod.default({ params: Promise.resolve({ locale: "zh" }) });
  assert.equal(rendered.props.locale, "zh");
});

test("formatCreditPackageSummary reflects configured 3x3 and 4x4 grid costs in zh and en", () => {
  const starter = pricing.DEFAULT_CREDIT_PACKAGES.find((p) => p.id === "pack-starter");
  const creator = pricing.DEFAULT_CREDIT_PACKAGES.find((p) => p.id === "pack-creator");
  assert.ok(starter && creator);

  const defaultStarter = pricing.formatCreditPackageSummary(starter, 10, 15);
  assert.equal(defaultStarter.packs3x3, 5);
  assert.equal(defaultStarter.packs4x4, 3);
  assert.match(defaultStarter.descriptionZh, /5 套 3×3 或 3 套 4×4/);
  assert.match(defaultStarter.descriptionEn, /5× \(3×3\) or 3× \(4×4\)/);

  // Alternate pricing: 12 credits for 3x3, 20 credits for 4x4 -> 50 credits = 4x (3x3) or 2x (4x4).
  const altStarter = pricing.formatCreditPackageSummary(starter, 12, 20);
  assert.equal(altStarter.packs3x3, 4);
  assert.equal(altStarter.packs4x4, 2);
  assert.match(altStarter.descriptionZh, /4 套 3×3 或 2 套 4×4/);
  assert.match(altStarter.descriptionEn, /4× \(3×3\) or 2× \(4×4\)/);

  const altCreator = pricing.formatCreditPackageSummary(creator, 12, 20);
  assert.equal(altCreator.packs3x3, 12);
  assert.equal(altCreator.packs4x4, 7);
  assert.equal(altCreator.savingsPercent, 13);
});

test("POST /api/billing/checkout embeds orderId into successUrl and GET /api/credits verifies owner settlement", async (t) => {
  const prev3 = process.env.CREDITS_COST_3X3;
  const prev4 = process.env.CREDITS_COST_4X4;
  const prevVerify = process.env.AUTH_REQUIRE_VERIFIED_EMAIL;
  const prevBonus = process.env.CREDITS_SIGNUP_BONUS;
  const prevVip = process.env.CREDITS_VIP_EMAILS;
  process.env.CREDITS_COST_3X3 = "12";
  process.env.CREDITS_COST_4X4 = "20";
  process.env.AUTH_REQUIRE_VERIFIED_EMAIL = "false";
  process.env.CREDITS_SIGNUP_BONUS = "20";
  process.env.CREDITS_VIP_EMAILS = "";
  t.after(() => {
    for (const [k, v] of [
      ["CREDITS_COST_3X3", prev3],
      ["CREDITS_COST_4X4", prev4],
      ["AUTH_REQUIRE_VERIFIED_EMAIL", prevVerify],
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
  await pg.exec(`
    insert into "user" (id, name, email) values
      ('buyer-a', 'Buyer A', 'buyera@example.invalid'),
      ('buyer-b', 'Buyer B', 'buyerb@example.invalid');
  `);

  const statements = [];
  const logger = { logQuery: (query) => statements.push(query) };
  const db = { ...schema, getDb: () => drizzle(pg, { schema, logger }) };
  const credits = load("src/lib/credits.ts", {
    "@/db": db,
    "@/config/pricing": pricing,
    "@/lib/access-control": accessControl,
    "@/lib/verification-email": { requiresVerifiedEmail: () => false },
  });

  let activeUser = { id: "buyer-a", email: "buyera@example.invalid" };
  let capturedCheckoutInput = null;

  const checkoutRoute = load("src/app/api/billing/checkout/route.ts", {
    "@/config/captions.mjs": captions,
    "next-intl/server": { getMessages: async () => zhMessages },
    "@/i18n/copy": { createCopy },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getServerSession: async () => (activeUser ? { user: activeUser } : null) },
    "@/lib/studio-request": studioRequest,
    "@/config/pricing": pricing,
    "@/db": db,
    "@/lib/payment/factory": {
      getPaymentProvider: () => ({
        name: "stripe",
        createCheckout: async (input) => {
          capturedCheckoutInput = input;
          return { checkoutUrl: "https://checkout.stripe.test/session", externalId: "cs_live_1" };
        },
      }),
    },
  });

  const creditsRoute = load("src/app/api/credits/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/config/pricing": pricing,
    "@/db": db,
    "@/lib/auth": { getServerSession: async () => (activeUser ? { user: activeUser } : null) },
    "@/lib/studio-request": studioRequest,
    "@/lib/credits": credits,
    "@/lib/pack-request-id": packRequestId,
  });

  const checkout = expectedUserId => checkoutRoute.POST(
    new Request("https://sticker.example/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ packageId: "pack-starter", locale: "zh", expectedUserId }),
    })
  );
  const changed = await checkout("buyer-b");
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, "ACCOUNT_CHANGED");
  for (const invalid of ["", null, 42]) {
    assert.equal((await checkout(invalid)).status, 400);
  }
  assert.equal(capturedCheckoutInput, null);
  assert.deepEqual((await pg.query("select id from payment_orders")).rows, []);

  const checkoutRes = await checkout("buyer-a");
  assert.equal(checkoutRes.status, 200);
  assert.equal(capturedCheckoutInput.userId, "buyer-a");
  const { orderId } = await checkoutRes.json();
  assert.ok(capturedCheckoutInput.successUrl.includes(`checkout=success&orderId=${orderId}`));

  // Before webhook settles: order is PENDING and credited is false (UI must NOT claim success).
  const pendingRes = await creditsRoute.GET(
    new Request(`https://sticker.example/api/credits?orderId=${orderId}`)
  );
  assert.equal(pendingRes.status, 200);
  const pendingBody = await pendingRes.json();
  assert.deepEqual(pendingBody.gridCosts, { "3x3": 12, "4x4": 20 });
  assert.equal(pendingBody.order.status, "PENDING");
  assert.equal(pendingBody.order.credited, false);
  assert.equal(pendingBody.balance, 20);
  assert.ok(Number.isSafeInteger(pendingBody.readAtMicros) && pendingBody.readAtMicros > 0);
  assert.deepEqual(pendingBody.ledger.map(({ type, delta }) => [type, delta]), [["SIGNUP_BONUS", 20]]);

  // Another user querying buyer-a's orderId receives no order details.
  activeUser = { id: "buyer-b", email: "buyerb@example.invalid" };
  const otherRes = await creditsRoute.GET(
    new Request(`https://sticker.example/api/credits?orderId=${orderId}`)
  );
  const otherBody = await otherRes.json();
  assert.equal(otherBody.order, undefined);

  // Settle order atomically and verify buyer-a now gets confirmed status + credited: true.
  await credits.settlePaidOrderAndGrantCredits(orderId, "cs_live_1");
  activeUser = { id: "buyer-a", email: "buyera@example.invalid" };
  const settledRes = await creditsRoute.GET(
    new Request(`https://sticker.example/api/credits?orderId=${orderId}`)
  );
  const settledBody = await settledRes.json();
  assert.equal(settledBody.balance, 70);
  assert.ok(settledBody.readAtMicros > pendingBody.readAtMicros);
  assert.equal(settledBody.order.status, "PAID");
  assert.equal(settledBody.order.credited, true);
  assert.equal(settledBody.order.creditsGranted, 50);
  assert.equal(settledBody.ledger.find((entry) => entry.refId === orderId).delta, 50);
  assert.ok(Number.isFinite(Date.parse(settledBody.order.paidAt)));

  // A transaction reference alone cannot attest to the amount credited.
  const lookup = async (id = orderId) => (await creditsRoute.GET(
    new Request(`https://sticker.example/api/credits?orderId=${id}&summary=1`)
  )).json();
  for (const amount of [5, 100, -50, 0]) {
    await pg.query("update credit_ledger set delta = $1 where ref_id = $2 and type = 'PURCHASE'", [amount, orderId]);
    assert.equal((await lookup()).order.credited, false);
  }
  await pg.query("update payment_orders set credits_granted = 0 where id = $1", [orderId]);
  assert.equal((await lookup()).order.credited, false);
  await pg.query("update payment_orders set credits_granted = 50 where id = $1", [orderId]);
  await pg.query("update credit_ledger set delta = 50 where ref_id = $1 and type = 'PURCHASE'", [orderId]);
  const uppercase = await lookup(orderId.toUpperCase());
  assert.equal(uppercase.order.id, orderId);
  assert.equal(uppercase.order.credited, true);
  assert.deepEqual(uppercase.ledger, []);

  // A settled purchase remains verifiable outside the latest page of activity.
  await pg.query(`insert into credit_ledger (user_id, type, delta, created_at)
    select 'buyer-a', 'ADJUSTMENT', 0, now() + i * interval '1 second' from generate_series(1, 31) as i`);
  for (const summary of [false, true]) {
    for (const id of ["", orderId]) {
      statements.length = 0;
      const query = new URLSearchParams({ orderId: id, summary: String(summary) });
      const result = await (await creditsRoute.GET(new Request(`https://sticker.example/api/credits?${query}`))).json();
      assert.equal(statements.length, 1, "an existing wallet and requested details share a single SQL snapshot");
      if (!id) assert.doesNotMatch(statements[0], /payment_orders/);
      if (!id && summary) assert.doesNotMatch(statements[0], /credit_ledger/);
      assert.equal(result.balance, 70);
      assert.ok(Number.isSafeInteger(result.readAtMicros) && result.readAtMicros >= settledBody.readAtMicros);
      assert.equal(result.order?.credited, id ? true : undefined);
      assert.equal(result.ledger.length, summary ? 0 : 30);
      assert.ok(result.ledger.every((item, i, rows) =>
        item.type === "ADJUSTMENT" && (i === 0 || rows[i - 1].createdAt > item.createdAt)));
    }
  }

  // Empty activity and unclaimed bonuses must both work on the first read.
  activeUser = { id: "buyer-b", email: "buyerb@example.invalid" };
  await pg.exec(`delete from credit_ledger where user_id = 'buyer-b';
    update credit_wallets set balance = 0 where user_id = 'buyer-b';`);
  const readWallet = async () => (await creditsRoute.GET(new Request("https://sticker.example/api/credits"))).json();
  assert.deepEqual((await readWallet()).ledger, []);
  await pg.exec("update credit_wallets set signup_bonus_claimed = false where user_id = 'buyer-b'");
  const granted = await readWallet();
  assert.equal(granted.balance, 20);
  assert.deepEqual(granted.ledger.map((entry) => entry.delta), [20]);
  await pg.exec("alter table credit_wallets drop column signup_bonus_claimed");
  const { readAtMicros: grantedAt, ...expectedWallet } = granted;
  const { readAtMicros: legacyAt, ...legacyWallet } = await readWallet();
  assert.ok(Number.isSafeInteger(legacyAt) && legacyAt >= grantedAt);
  assert.deepEqual(legacyWallet, expectedWallet);
});
