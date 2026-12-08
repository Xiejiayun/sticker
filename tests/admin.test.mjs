import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import * as schema from "../src/db/schema.ts";
import * as pricing from "../src/config/pricing.ts";
import * as accessControl from "../src/lib/access-control.ts";
import * as packRequestId from "../src/lib/pack-request-id.ts";

const require = createRequire(import.meta.url);
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

const ORIGIN = "https://sticker.example";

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

function setEnv(t, overrides) {
  for (const [key, value] of Object.entries(overrides)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

async function createAdminFixture(t) {
  setEnv(t, {
    ADMIN_EMAILS: undefined,
    AUTH_ACCESS_ALLOWLIST: undefined,
    BETTER_AUTH_URL: ORIGIN,
    CREDITS_SIGNUP_BONUS: "100",
    CREDITS_VIP_EMAILS: undefined,
    CREDITS_VIP_SIGNUP_BONUS: undefined,
  });

  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));

  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const credits = load("src/lib/credits.ts", {
    "@/db": db,
    "@/config/pricing": pricing,
    "@/lib/access-control": accessControl,
  });

  let activeSession = null;
  let lastDisableCookieCache = null;

  const authMock = {
    getServerSession: async (_headers, opts) => {
      lastDisableCookieCache = opts?.disableCookieCache ?? false;
      return activeSession;
    },
    isAdminEmail: accessControl.isAdminEmail,
  };

  const nextServerMock = {
    NextResponse: {
      json: (body, init) => Response.json(body, init),
    },
  };

  const adminAuth = load("src/lib/admin-auth.ts", {
    "next/server": nextServerMock,
    "@/lib/auth": authMock,
    "@/lib/access-control": accessControl,
  });

  const deletedR2Objects = [];
  const deletedStoreAssets = [];
  const deletedThumbs = [];
  const r2Mock = {
    isR2Configured: () => true,
    getObjectReadUrl: async (key) => `https://r2.signed.test/${encodeURIComponent(key)}`,
    isOwnedReferenceUrl: (url, uid) => url.includes(`/users/${uid}/references/`),
    deleteR2Object: async (url) => {
      deletedR2Objects.push(url);
    },
    deletePackStoreAssets: async (uid, pid) => {
      deletedStoreAssets.push(`${uid}/${pid}`);
    },
    deletePackThumb: async (uid, pid) => {
      deletedThumbs.push(`${uid}/${pid}`);
    },
  };

  const adminService = load("src/lib/admin-service.ts", {
    "@/db": db,
    "@/lib/access-control": accessControl,
    "@/config/pricing": pricing,
    "@/lib/credits": credits,
    "@/lib/r2": r2Mock,
    "@/lib/pack-request-id": packRequestId,
  });

  const overviewRoute = load("src/app/api/admin/overview/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const usersRoute = load("src/app/api/admin/users/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const userDetailRoute = load("src/app/api/admin/users/[id]/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const userCreditsRoute = load("src/app/api/admin/users/[id]/credits/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const userSessionsRoute = load("src/app/api/admin/users/[id]/sessions/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const packsRoute = load("src/app/api/admin/packs/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const packDeleteRoute = load("src/app/api/admin/packs/[id]/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const packFailRefundRoute = load("src/app/api/admin/packs/[id]/fail-and-refund/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });
  const billingRoute = load("src/app/api/admin/billing/route.ts", {
    "@/lib/admin-auth": adminAuth,
    "@/lib/admin-service": adminService,
  });

  return {
    pg,
    credits,
    adminAuth,
    adminService,
    routes: {
      overviewRoute,
      usersRoute,
      userDetailRoute,
      userCreditsRoute,
      userSessionsRoute,
      packsRoute,
      packDeleteRoute,
      packFailRefundRoute,
      billingRoute,
    },
    deletedR2Objects,
    deletedStoreAssets,
    deletedThumbs,
    setSession: (sess) => {
      activeSession = sess;
    },
    getLastDisableCookieCache: () => lastDisableCookieCache,
  };
}

test("admin allowlist strictly permits only furnace2026@gmail.com and never accepts wildcards", (t) => {
  setEnv(t, { ADMIN_EMAILS: undefined });

  assert.equal(accessControl.isAdminEmail("furnace2026@gmail.com"), true);
  assert.equal(accessControl.isAdminEmail("  FURNACE2026@GMAIL.COM "), true);
  assert.equal(accessControl.isAdminEmail("furnace09@gmail.com"), false);
  assert.equal(accessControl.isAdminEmail("other@gmail.com"), false);
  assert.equal(accessControl.isAdminEmail(""), false);
  assert.equal(accessControl.isAdminEmail(null), false);

  for (const dangerous of ["*", "off", "false", "disabled", "none"]) {
    process.env.ADMIN_EMAILS = dangerous;
    assert.equal(accessControl.getAdminEmails().size, 0);
    assert.equal(accessControl.isAdminEmail("furnace2026@gmail.com"), false);
    assert.equal(accessControl.isAdminEmail("attacker@example.com"), false);
  }

  process.env.ADMIN_EMAILS = "*, custom-admin@example.com";
  assert.equal(accessControl.isAdminEmail("custom-admin@example.com"), true);
  assert.equal(accessControl.isAdminEmail("furnace2026@gmail.com"), false);
  assert.equal(accessControl.isAdminEmail("*"), false);
});

test("client Navbar and admin UI never hardcode the admin email address", () => {
  const navbarSrc = fs.readFileSync(
    new URL("../src/components/Navbar.tsx", import.meta.url),
    "utf8"
  );
  assert.equal(navbarSrc.toLowerCase().includes("furnace2026"), false);

  const publicRoutes = JSON.parse(
    fs.readFileSync(new URL("../cloudflare/public-routes.json", import.meta.url), "utf8")
  );
  assert.equal(publicRoutes.pages.includes("/admin"), false);
});

test("admin page returns 404 (notFound) for unauthenticated users and non-admins, renders only for furnace2026@gmail.com", async () => {
  let currentAdminSession = null;
  const notFoundError = new Error("NEXT_NOT_FOUND");
  const pageMod = load("src/app/[locale]/admin/page.tsx", {
    "react/jsx-runtime": {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    },
    "next/headers": { headers: async () => new Headers() },
    "next/navigation": {
      notFound: () => {
        throw notFoundError;
      },
    },
    "@/lib/admin-auth": {
      getAdminSession: async () => currentAdminSession,
    },
    "@/components/admin/AdminDashboard": {
      AdminDashboard: (props) => ({ type: "AdminDashboard", props }),
    },
  });

  assert.equal(pageMod.dynamic, "force-dynamic");
  assert.deepEqual(pageMod.metadata.robots, { index: false, follow: false });

  // Unauthenticated / non-admin -> 404
  currentAdminSession = null;
  await assert.rejects(
    () => pageMod.default({ params: Promise.resolve({ locale: "zh" }) }),
    (err) => err === notFoundError
  );

  // Admin session -> renders AdminDashboard
  currentAdminSession = {
    user: { id: "u-admin", email: "furnace2026@gmail.com" },
    session: { id: "sess-admin" },
  };
  const rendered = await pageMod.default({ params: Promise.resolve({ locale: "zh" }) });
  assert.equal(rendered.props.adminEmail, "furnace2026@gmail.com");
  assert.equal(rendered.props.locale, "zh");
});

test("admin API routes enforce auth, CSRF, live DB checks, and full operational controls", async (t) => {
  const fx = await createAdminFixture(t);
  const { pg, routes } = fx;

  const packDoneId = "11111111-1111-4111-8111-111111111111";
  const packStuckId = "22222222-2222-4222-8222-222222222222";
  const packFailedId = "33333333-3333-4333-8333-333333333333";
  const orderPaidId = "44444444-4444-4444-8444-444444444444";

  await pg.exec(`
    INSERT INTO "user" (id, name, email, email_verified) VALUES
      ('u-admin', 'Admin User', 'furnace2026@gmail.com', true),
      ('u-vip', 'VIP Friend', 'furnace09@gmail.com', true),
      ('u-alice', 'Alice Tester', 'alice@example.invalid', true);

    INSERT INTO account (id, account_id, provider_id, user_id, access_token, refresh_token, password) VALUES
      ('acc-1', 'g-admin', 'google', 'u-admin', 'secret-access-token', 'secret-refresh-token', null),
      ('acc-2', 'g-alice', 'google', 'u-alice', 'alice-secret-token', null, 'hashed-secret');

    INSERT INTO session (id, token, expires_at, ip_address, user_agent, user_id) VALUES
      ('sess-admin-now', 'tok-admin-now-secret', now() + interval '1 day', '203.0.113.10', 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0', 'u-admin'),
      ('sess-admin-old', 'tok-admin-old-secret', now() + interval '1 day', '203.0.113.11', 'Mozilla/5.0 (iPhone) Safari/605.1', 'u-admin'),
      ('sess-alice-1', 'tok-alice-1-secret', now() + interval '2 days', '198.51.100.22', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1', 'u-alice'),
      ('sess-alice-2', 'tok-alice-2-secret', now() - interval '1 hour', '198.51.100.23', 'Mozilla/5.0 (Android) Chrome/130.0', 'u-alice');

    INSERT INTO credit_wallets (user_id, balance, signup_bonus_claimed) VALUES
      ('u-admin', 1000, true),
      ('u-vip', 1000, true),
      ('u-alice', 85, true);

    INSERT INTO credit_ledger (user_id, delta, type, ref_id, note) VALUES
      ('u-alice', 100, 'SIGNUP_BONUS', null, 'Welcome bonus'),
      ('u-alice', -15, 'HOLD', '${packStuckId}', 'Generate 4x4 pack'),
      ('u-alice', -2, 'HOLD', 'look:abcd', 'Lookbook explore'),
      ('u-alice', 2, 'REFUND', 'look:abcd', 'Refund look');

    INSERT INTO payment_orders (id, user_id, package_id, provider, external_id, amount_cents, currency, credits_granted, status, paid_at) VALUES
      ('${orderPaidId}', 'u-alice', 'pack-starter', 'stripe', 'cs_live_test_1', 499, 'usd', 50, 'PAID', now());

    INSERT INTO sticker_packs (
      id, user_id, status, grid_size, style_id, theme_id, caption_mode,
      user_prompt, slots_config, reference_keys, master_image_key, credits_cost, error_message, created_at, updated_at
    ) VALUES
      (
        '${packDoneId}', 'u-alice', 'COMPLETED', '3x3', 'chibi-handdrawn', 'daily-essentials', 'zh',
        'cute cat', '[]'::jsonb,
        '[{"url":"https://r2.test/users/u-alice/references/shared.png","role":"character","mimeType":"image/png"}]'::jsonb,
        'users/u-alice/packs/${packDoneId}/master.png', 10, null, now() - interval '2 hours', now() - interval '2 hours'
      ),
      (
        '${packStuckId}', 'u-alice', 'PROCESSING', '4x4', 'pixel-art', 'work-life', 'en',
        'pixel fox', '[]'::jsonb, '[]'::jsonb,
        null, 15, null, now() - interval '30 minutes', now() - interval '25 minutes'
      ),
      (
        '${packFailedId}', 'u-alice', 'FAILED', '3x3', 'chibi-handdrawn', 'daily-essentials', 'zh',
        'bad pack', '[]'::jsonb,
        '[{"url":"https://r2.test/users/u-alice/references/shared.png","role":"character","mimeType":"image/png"},{"url":"https://r2.test/users/u-alice/references/exclusive.png","role":"pet","mimeType":"image/png"}]'::jsonb,
        'users/u-alice/packs/${packFailedId}/master.png', 10, 'Upstream 502', now() - interval '1 hour', now() - interval '1 hour'
      );
  `);

  // 1. Unauthenticated -> 401 with Cache-Control: no-store
  fx.setSession(null);
  const unauthRes = await routes.overviewRoute.GET(new Request(`${ORIGIN}/api/admin/overview`));
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("cache-control"), "no-store, private");
  assert.equal(fx.getLastDisableCookieCache(), true);

  // 2. Non-admin VIP (furnace09@gmail.com) -> 403
  fx.setSession({
    user: { id: "u-vip", email: "furnace09@gmail.com" },
    session: { id: "sess-vip" },
  });
  const forbiddenRes = await routes.overviewRoute.GET(new Request(`${ORIGIN}/api/admin/overview`));
  assert.equal(forbiddenRes.status, 403);
  assert.equal(forbiddenRes.headers.get("cache-control"), "no-store, private");

  // 3. Admin (furnace2026@gmail.com) -> 200 overview
  fx.setSession({
    user: { id: "u-admin", email: "furnace2026@gmail.com" },
    session: { id: "sess-admin-now" },
  });
  const ovRes = await routes.overviewRoute.GET(new Request(`${ORIGIN}/api/admin/overview`));
  assert.equal(ovRes.status, 200);
  const ovJson = await ovRes.json();
  assert.equal(ovJson.overview.users.total, 3);
  assert.equal(ovJson.overview.sessions.active, 3);
  assert.equal(ovJson.overview.packs.total, 3);
  assert.equal(ovJson.overview.packs.stuck, 1);
  assert.equal(ovJson.overview.stuckPacks[0].id, packStuckId);
  assert.equal(ovJson.overview.billing.paidOrders, 1);
  assert.equal(ovJson.overview.credits.lookbookExplores, 1);

  // 4. Users list & detail expose login info but NEVER tokens/passwords
  const usersRes = await routes.usersRoute.GET(
    new Request(`${ORIGIN}/api/admin/users?search=alice&sort=packs`)
  );
  assert.equal(usersRes.status, 200);
  const usersJson = await usersRes.json();
  assert.equal(usersJson.users.length, 1);
  assert.equal(usersJson.users[0].email, "alice@example.invalid");
  assert.equal(usersJson.users[0].activeSessionsCount, 1);
  assert.equal(usersJson.users[0].lastIpAddress, "198.51.100.22");
  assert.equal(usersJson.users[0].lastDeviceSummary, "Safari · macOS");

  const detailRes = await routes.userDetailRoute.GET(
    new Request(`${ORIGIN}/api/admin/users/u-alice`),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(detailRes.status, 200);
  const detailText = await detailRes.text();
  assert.equal(detailText.includes("tok-alice-1-secret"), false);
  assert.equal(detailText.includes("alice-secret-token"), false);
  assert.equal(detailText.includes("hashed-secret"), false);
  const detailJson = JSON.parse(detailText);
  assert.equal(detailJson.sessions.length, 2);
  assert.equal(detailJson.accounts[0].providerId, "google");

  // 5. CSRF check blocks cross-origin mutations
  const csrfRes = await routes.userCreditsRoute.POST(
    new Request(`${ORIGIN}/api/admin/users/u-alice/credits`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ mode: "delta", amount: 50, reason: "hack" }),
    }),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(csrfRes.status, 403);

  // 6. Credit adjustments: delta, idempotency, negative guard, set mode
  const adjRes1 = await routes.userCreditsRoute.POST(
    new Request(`${ORIGIN}/api/admin/users/u-alice/credits`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        mode: "delta",
        amount: 25,
        reason: "Support bonus",
        requestId: "req-1",
      }),
    }),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(adjRes1.status, 200);
  assert.deepEqual(await adjRes1.json(), {
    ok: true,
    changed: true,
    oldBalance: 85,
    newBalance: 110,
    delta: 25,
  });

  // Duplicate requestId is idempotent
  const adjDup = await routes.userCreditsRoute.POST(
    new Request(`${ORIGIN}/api/admin/users/u-alice/credits`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        mode: "delta",
        amount: 25,
        reason: "Support bonus retry",
        requestId: "req-1",
      }),
    }),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(adjDup.status, 200);
  assert.equal((await adjDup.json()).changed, false);

  // Rejects negative resulting balance
  const adjNeg = await routes.userCreditsRoute.POST(
    new Request(`${ORIGIN}/api/admin/users/u-alice/credits`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ mode: "delta", amount: -500, reason: "Too much" }),
    }),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(adjNeg.status, 409);

  // Set mode adjusts exact target
  const adjSet = await routes.userCreditsRoute.POST(
    new Request(`${ORIGIN}/api/admin/users/u-alice/credits`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ mode: "set", amount: 200, reason: "Tier align" }),
    }),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(adjSet.status, 200);
  assert.deepEqual(await adjSet.json(), {
    ok: true,
    changed: true,
    oldBalance: 110,
    newBalance: 200,
    delta: 90,
  });

  // 7. Session revocation protects current admin session while revoking others
  const selfBlockRes = await routes.userSessionsRoute.DELETE(
    new Request(`${ORIGIN}/api/admin/users/u-admin/sessions?sessionId=sess-admin-now`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ id: "u-admin" }) }
  );
  assert.equal(selfBlockRes.status, 409);

  const revokeOtherAdminRes = await routes.userSessionsRoute.DELETE(
    new Request(`${ORIGIN}/api/admin/users/u-admin/sessions`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ id: "u-admin" }) }
  );
  assert.equal(revokeOtherAdminRes.status, 200);
  assert.deepEqual(await revokeOtherAdminRes.json(), {
    ok: true,
    revokedCount: 1,
    skippedCurrentSession: true,
  });

  const revokeAliceRes = await routes.userSessionsRoute.DELETE(
    new Request(`${ORIGIN}/api/admin/users/u-alice/sessions`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ id: "u-alice" }) }
  );
  assert.equal(revokeAliceRes.status, 200);
  assert.equal((await revokeAliceRes.json()).revokedCount, 2);

  // 8. Cannot delete active pack directly; must fail-and-refund first
  const delActiveRes = await routes.packDeleteRoute.DELETE(
    new Request(`${ORIGIN}/api/admin/packs/${packStuckId}`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ id: packStuckId }) }
  );
  assert.equal(delActiveRes.status, 409);

  // Mark stuck pack failed & refund 15 credits -> balance 200 -> 215
  const failRes = await routes.packFailRefundRoute.POST(
    new Request(`${ORIGIN}/api/admin/packs/${packStuckId}/fail-and-refund`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ reason: "Stuck worker timeout" }),
    }),
    { params: Promise.resolve({ id: packStuckId }) }
  );
  assert.equal(failRes.status, 200);
  assert.deepEqual(await failRes.json(), {
    ok: true,
    refunded: true,
    balance: 215,
    packId: packStuckId,
  });

  // Second fail-and-refund returns 409 because pack is now FAILED
  const failAgainRes = await routes.packFailRefundRoute.POST(
    new Request(`${ORIGIN}/api/admin/packs/${packStuckId}/fail-and-refund`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ id: packStuckId }) }
  );
  assert.equal(failAgainRes.status, 409);

  // 9. Delete failed pack cleans master + exclusive ref while keeping shared ref
  const delFailedRes = await routes.packDeleteRoute.DELETE(
    new Request(`${ORIGIN}/api/admin/packs/${packFailedId}`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ id: packFailedId }) }
  );
  assert.equal(delFailedRes.status, 200);
  const delFailedJson = await delFailedRes.json();
  assert.equal(delFailedJson.ok, true);
  assert.equal(delFailedJson.retainedSharedReferences, 1);
  assert.equal(
    fx.deletedR2Objects.includes("https://r2.test/users/u-alice/references/exclusive.png"),
    true
  );
  assert.equal(
    fx.deletedR2Objects.includes("https://r2.test/users/u-alice/references/shared.png"),
    false
  );

  // 10. Billing endpoint returns orders & ADJUSTMENT ledger entries
  const ledgerRes = await routes.billingRoute.GET(
    new Request(`${ORIGIN}/api/admin/billing?tab=ledger&type=ADJUSTMENT`)
  );
  assert.equal(ledgerRes.status, 200);
  const ledgerJson = await ledgerRes.json();
  assert.equal(ledgerJson.entries.length, 2);
  assert.match(ledgerJson.entries[0].note, /^\[admin:furnace2026@gmail\.com\]/);

  const ordersRes = await routes.billingRoute.GET(
    new Request(`${ORIGIN}/api/admin/billing?tab=orders&status=PAID`)
  );
  assert.equal(ordersRes.status, 200);
  const ordersJson = await ordersRes.json();
  assert.equal(ordersJson.orders.length, 1);
  assert.equal(ordersJson.orders[0].externalId, "cs_live_test_1");
});
