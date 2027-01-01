import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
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
import * as packErrors from "../src/lib/pack-errors.ts";
import * as localeUtils from "../src/i18n/locales.ts";
import { checkTurnstile } from "../src/lib/turnstile.ts";
import publicRoutes from "../cloudflare/public-routes.json" with { type: "json" };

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

test("admin lists ignore stale successes and errors after switching filters or refreshing", async context => {
  const requests = [];
  context.mock.method(globalThis, "fetch", (url, { signal }) => {
    const response = Promise.withResolvers();
    requests.push({ url, signal, response });
    return response.promise;
  });
  let result = null;
  let cleanup;
  const { useAdminList } = load("src/components/admin/useAdminList.ts", {
    react: {
      useState: () => [result, (next) => { result = next; }],
      useEffect: (start) => { cleanup?.(); cleanup = start(); },
    },
  });
  const users = "/api/admin/users?sort=balance";
  useAdminList("/api/admin/users?sort=newest", 0, "Failed");
  useAdminList(users, 0, "Failed");
  useAdminList(users, 1, "Failed");
  assert.deepEqual(requests.map(({ signal }) => signal.aborted), [true, true, false]);
  const latest = { users: [{ id: "current" }], pagination: { total: 1 } };
  requests[2].response.resolve(Response.json(latest));
  await new Promise(setImmediate);
  assert.deepEqual(result.data, latest);
  requests[1].response.reject(new Error("stale error"));
  requests[0].response.resolve(Response.json({ users: [], pagination: { total: 0 } }));
  await new Promise(setImmediate);
  assert.deepEqual(result.data, latest);
  assert.equal(result.error, null);
  assert.equal(useAdminList(users, 2, "Failed").loading, true);
  requests[3].response.resolve(new Response(null, { status: 503 }));
  await new Promise(setImmediate);
  assert.equal(result.error, "HTTP 503");
  assert.equal(result.data, null);
  cleanup();
  assert.equal(requests[3].signal.aborted, true);
});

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

async function createAdminFixture(t, env = {}) {
  setEnv(t, {
    ADMIN_EMAILS: undefined,
    AUTH_ACCESS_ALLOWLIST: undefined,
    BETTER_AUTH_URL: ORIGIN,
    CREDITS_SIGNUP_BONUS: "100",
    CREDITS_VIP_EMAILS: undefined,
    CREDITS_VIP_SIGNUP_BONUS: undefined,
    ...env,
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
    "@/lib/pack-errors": packErrors,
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
    r2Mock,
    setSession: (sess) => {
      activeSession = sess;
    },
    getLastDisableCookieCache: () => lastDisableCookieCache,
  };
}

test("admin access is strictly locked to a single account (furnace2026@gmail.com) and cannot be widened via env vars", (t) => {
  setEnv(t, { ADMIN_EMAILS: undefined });

  assert.equal(accessControl.getAdminEmail(), "furnace2026@gmail.com");
  assert.equal(accessControl.getAdminEmails().size, 1);
  assert.equal(accessControl.isAdminEmail("furnace2026@gmail.com"), true);
  assert.equal(accessControl.isAdminEmail("  FURNACE2026@GMAIL.COM "), true);
  assert.equal(accessControl.isAdminEmail("furnace09@gmail.com"), false);
  assert.equal(accessControl.isAdminEmail("other@gmail.com"), false);
  assert.equal(accessControl.isAdminEmail(""), false);
  assert.equal(accessControl.isAdminEmail(null), false);

  for (const override of ["*", "off", "false", "disabled", "none", "other-admin@example.com", "furnace2026@gmail.com, second@example.com"]) {
    process.env.ADMIN_EMAILS = override;
    assert.equal(accessControl.getAdminEmails().size, 1);
    assert.equal(accessControl.isAdminEmail("furnace2026@gmail.com"), true);
    assert.equal(accessControl.isAdminEmail("other-admin@example.com"), false);
    assert.equal(accessControl.isAdminEmail("second@example.com"), false);
    assert.equal(accessControl.isAdminEmail("attacker@example.com"), false);
    assert.equal(accessControl.isAdminEmail("*"), false);
  }
});

test("client Navbar, Footer, and public routes hide /pricing and never hardcode the admin email", () => {
  const navbarSrc = fs.readFileSync(
    new URL("../src/components/Navbar.tsx", import.meta.url),
    "utf8"
  );
  assert.equal(navbarSrc.toLowerCase().includes("furnace2026"), false);
  assert.equal(navbarSrc.includes('"/pricing"'), false);

  const footerSrc = fs.readFileSync(
    new URL("../src/components/Footer.tsx", import.meta.url),
    "utf8"
  );
  assert.equal(footerSrc.includes('"/pricing"'), false);

  const publicRoutes = JSON.parse(
    fs.readFileSync(new URL("../cloudflare/public-routes.json", import.meta.url), "utf8")
  );
  assert.equal(publicRoutes.pages.includes("/admin"), false);
  assert.equal(publicRoutes.pages.includes("/pricing"), false);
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

test("admin details preview the pending signup bonus without opening or funding a wallet", async t => {
  const fx = await createAdminFixture(t, { CREDITS_VIP_EMAILS: "vip@example.invalid", CREDITS_VIP_SIGNUP_BONUS: "150" });
  fx.setSession({ user: { id: "operator", email: accessControl.DEFAULT_ADMIN_EMAIL }, session: { id: "local" } });
  await fx.pg.exec(`
    insert into "user" (id, name, email) values
      ('new', 'New', 'new@example.invalid'), ('vip', 'VIP', 'vip@example.invalid'),
      ('existing', 'Existing', 'existing@example.invalid'), ('legacy', 'Legacy', 'legacy@example.invalid');
    insert into credit_wallets (user_id, balance, signup_bonus_claimed) values
      ('vip', 5, false), ('existing', 7, true), ('legacy', 4, true);
  `);
  const preview = async (id, balance, bonus) => {
    const response = await fx.routes.userDetailRoute.GET(
      new Request(`${ORIGIN}/api/admin/users/${id}`), { params: Promise.resolve({ id }) }
    );
    assert.equal(response.status, 200);
    const detail = await response.json();
    assert.equal(detail.wallet?.balance ?? null, balance);
    assert.equal(detail.pendingSignupBonus, bonus);
  };
  await preview("new", null, 100);
  await preview("vip", 5, 150);
  await preview("existing", 7, 0);
  assert.deepEqual((await fx.pg.query("select user_id, balance from credit_wallets order by user_id")).rows, [
    { user_id: "existing", balance: 7 }, { user_id: "legacy", balance: 4 }, { user_id: "vip", balance: 5 },
  ]);
  assert.deepEqual((await fx.pg.query("select * from credit_ledger")).rows, []);

  for (const [userId, before] of [["new", 100], ["vip", 155], ["existing", 7]]) {
    const result = await fx.adminService.adminAdjustUserCredits({
      userId, mode: "set", amount: 3, reason: "Correction", adminEmail: "admin@example.invalid",
    });
    assert.deepEqual(result, { ok: true, changed: true, oldBalance: before, newBalance: 3, delta: 3 - before });
    await preview(userId, 3, 0);
  }
  await fx.pg.exec("alter table credit_wallets drop column signup_bonus_claimed");
  await preview("legacy", 4, 0);
});

test("admin adjustments compare the reviewed balance under the wallet lock and preserve replays", async t => {
  const fx = await createAdminFixture(t);
  fx.setSession({ user: { id: "operator", email: accessControl.DEFAULT_ADMIN_EMAIL }, session: { id: "local" } });
  await fx.pg.exec(`
    insert into "user" (id, name, email) values ('target', 'Target', 'target@example.invalid');
    insert into credit_wallets (user_id, balance) values ('target', 5);
  `);
  const submit = (overrides) => fx.routes.userCreditsRoute.POST(
    new Request(`${ORIGIN}/api/admin/users/target/credits`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ mode: "set", amount: 3, requestId: "correction", reason: "Correction", ...overrides }),
    }),
    { params: Promise.resolve({ id: "target" }) }
  );
  const adjustments = async () => (await fx.credits.getCreditLedger("target")).filter(row => row.type === "ADJUSTMENT");
  await fx.credits.addCredits("target", 25, "PURCHASE", "top-up");
  for (const change of [{}, { mode: "delta", amount: 3 }, { mode: "delta", amount: -40 }, { amount: 30 }]) {
    const stale = await submit({ expectedBalance: 5, ...change });
    assert.equal(stale.status, 409);
    const body = await stale.json();
    assert.equal(body.code, "BALANCE_CHANGED");
    assert.equal(body.currentBalance, 30);
  }
  for (const expectedBalance of [-1, "30", 1.5, null, 2_147_483_648]) {
    assert.equal((await submit({ expectedBalance })).status, 400);
  }
  assert.equal(await fx.credits.getCreditBalance("target"), 30);
  assert.equal((await adjustments()).length, 0);

  const confirmed = await submit({ expectedBalance: 30 });
  assert.equal(confirmed.status, 200);
  assert.deepEqual(await confirmed.json(), { ok: true, changed: true, oldBalance: 30, newBalance: 3, delta: -27 });
  await fx.credits.addCredits("target", 4, "PURCHASE", "next");
  assert.deepEqual(await (await submit({ expectedBalance: 30 })).json(), {
    ok: true, changed: false, oldBalance: 7, newBalance: 7, delta: 0,
  });
  assert.equal((await adjustments()).length, 1);
  assert.equal((await submit({ requestId: "zero", expectedBalance: 0 })).status, 409);
  assert.equal((await submit({ requestId: "legacy", amount: 0 })).status, 200);
  assert.equal((await submit({ requestId: "empty", expectedBalance: 0 })).status, 200);
  assert.equal(await fx.credits.getCreditBalance("target"), 3);
});

test("admin adjustment replays preserve subsequent credits and respect the original result", async t => {
  const { pg, credits, adminService } = await createAdminFixture(t);
  await pg.exec(`
    insert into "user" (id, name, email) values
      ('a', 'Alice', 'a@example.invalid'), ('b', 'Bob', 'b@example.invalid');
    insert into credit_wallets (user_id, balance) values ('a', 5), ('b', 5);
  `);
  const adjust = (userId, mode, amount, requestId) => adminService.adminAdjustUserCredits({
    userId, mode, amount, requestId, reason: "Balance correction", adminEmail: "admin@example.invalid",
  });

  await t.test("a debit that spends the last credits can be retried", async () => {
    assert.equal((await adjust("a", "delta", -5, "debit")).changed, true);
    assert.deepEqual(await adjust("a", "delta", -5, "debit"), {
      ok: true, changed: false, oldBalance: 0, newBalance: 0, delta: 0,
    });
    assert.deepEqual(await adjust("a", "delta", -1, "too-much"), {
      ok: false, error: "INSUFFICIENT_BALANCE", currentBalance: 0,
    });
    const entries = await credits.getCreditLedger("a");
    assert.deepEqual(entries.map(row => [row.refId, row.delta]), [["admin:debit", -5]]);
  });

  await t.test("setting the current balance cannot undo a later purchase", async () => {
    assert.equal((await adjust("b", "set", 5, "same")).changed, false);
    await credits.addCredits("b", 2, "PURCHASE", "top-up");
    assert.deepEqual(await adjust("b", "set", 5, "same"), {
      ok: true, changed: false, oldBalance: 7, newBalance: 7, delta: 0,
    });
    assert.equal(await credits.getCreditBalance("b"), 7);
    const entries = (await credits.getCreditLedger("b")).filter(row => row.type === "ADJUSTMENT");
    assert.deepEqual(entries.map(row => [row.refId, row.delta]), [["admin:same", 0]]);
  });

  await t.test("a rejected wallet write rolls back its request ID", async () => {
    await pg.exec("alter table credit_wallets add constraint reject_nine check (balance <> 9)");
    await assert.rejects(adjust("b", "set", 9, "retry"));
    await pg.exec("alter table credit_wallets drop constraint reject_nine");
    assert.equal((await adjust("b", "set", 9, "retry")).changed, true);
    assert.equal(await credits.getCreditBalance("b"), 9);
  });
});

test("admin pack lists and user details do not show stored driver diagnostics", async t => {
  const { pg, adminService } = await createAdminFixture(t);
  await pg.exec(`
    insert into "user" (id, name, email) values ('target', 'Local', 'target@example.invalid');
    insert into sticker_packs (user_id, status, style_id, theme_id, slots_config, credits_cost, error_message)
    values ('target', 'FAILED', 'chibi-handdrawn', 'daily-essentials', '[]', 10, 'Failed query: update sticker_packs params: local-input'),
           ('target', 'FAILED', 'chibi-handdrawn', 'daily-essentials', '[]', 10, 'Generation timed out');
  `);
  for (const result of [await adminService.listAdminPacks({}), await adminService.getAdminUserDetail("target")]) {
    assert.deepEqual(result.packs.map(p => p.errorMessage).sort(), [
      "Could not confirm whether the sticker pack was saved.",
      "Generation timed out",
    ]);
  }
});

test("admin refund conflicts if generation completes or another refund wins after the initial read", async t => {
  const fx = await createAdminFixture(t);
  fx.setSession({ user: { id: "operator", email: accessControl.DEFAULT_ADMIN_EMAIL }, session: { id: "local" } });
  await fx.pg.exec(`
    insert into "user" (id, name, email) values ('target', 'Local', 'target@example.invalid');
    insert into credit_wallets (user_id, balance, signup_bonus_claimed) values ('target', 20, true);
  `);
  const refund = fx.credits.failPackAndRefundCredits;
  for (const winner of ["completion", "refund"]) {
    const id = crypto.randomUUID();
    await fx.pg.query(`
      insert into sticker_packs (id, user_id, status, style_id, theme_id, slots_config, credits_cost)
      values ($1, 'target', 'PROCESSING', 'chibi-handdrawn', 'daily-essentials', '[]', 10)
    `, [id]);
    // Interleave a real database transition between the service read and the conditional update.
    t.mock.method(fx.credits, "failPackAndRefundCredits", async params => {
      if (winner === "completion") {
        await fx.pg.query("update sticker_packs set status = 'COMPLETED' where id = $1", [id]);
      } else {
        assert.equal((await refund(params)).refunded, true);
      }
      return refund(params);
    }, { times: 1 });
    const response = await fx.routes.packFailRefundRoute.POST(
      new Request(`${ORIGIN}/api/admin/packs/${id}/fail-and-refund`, {
        method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: "{}",
      }),
      { params: Promise.resolve({ id }) }
    );
    assert.equal(response.status, 409);
    const { rows } = await fx.pg.query("select status from sticker_packs where id = $1", [id]);
    assert.equal(rows[0].status, winner === "completion" ? "COMPLETED" : "FAILED");
    const refunds = (await fx.credits.getCreditLedger("target")).filter(row => row.type === "REFUND" && row.refId === id);
    assert.equal(refunds.length, winner === "completion" ? 0 : 1);
    assert.equal(await fx.credits.getCreditBalance("target"), winner === "completion" ? 20 : 30);
  }
});

test("admin balance sort treats missing wallets as displayed zero without changing nullable balances", async context => {
  const { pg, adminService } = await createAdminFixture(context);
  await pg.exec(`
    INSERT INTO "user" (id, name, email, created_at) VALUES
      ('funded', 'Funded', 'funded@example.invalid', '2026-01-01'),
      ('zero', 'Zero', 'zero@example.invalid', '2026-01-02'),
      ('missing', 'Missing', 'missing@example.invalid', '2026-01-03');
    INSERT INTO credit_wallets (user_id, balance) VALUES ('funded', 85), ('zero', 0);
  `);
  const first = await adminService.listAdminUsers({ sort: "balance", page: 1, pageSize: 2 });
  const second = await adminService.listAdminUsers({ sort: "balance", page: 2, pageSize: 2 });
  assert.deepEqual(first.users.map(user => [user.id, user.balance]), [["funded", 85], ["missing", null]]);
  assert.deepEqual(second.users.map(user => [user.id, user.balance]), [["zero", 0]]);
});

test("admin pagination keeps tied records in a stable order across page boundaries", async context => {
  const { pg, adminService } = await createAdminFixture(context);
  await pg.exec(`
    INSERT INTO "user" (id, name, email, created_at)
      SELECT '00000000-0000-4000-8000-' || lpad(sample::text, 12, '0'), 'Tester',
        sample || '@example.invalid', timestamp '2026-01-01' + (sample % 3) * interval '1 day'
      FROM generate_series(1, 65) AS sample;
    INSERT INTO sticker_packs (id, user_id, status, style_id, theme_id, slots_config, credits_cost, created_at)
      SELECT id::uuid, id, 'FAILED', 'flat-vector', 'daily-essentials', '[]', 10, created_at FROM "user";
    INSERT INTO payment_orders (id, user_id, package_id, provider, amount_cents, credits_granted, created_at)
      SELECT id::uuid, id, 'starter', 'stripe', 500, 50, created_at FROM "user";
    INSERT INTO credit_ledger (id, user_id, type, delta, created_at)
      SELECT id::uuid, id, 'ADJUSTMENT', 1, created_at FROM "user";
  `);
  const expected = (await pg.query('SELECT id FROM "user" ORDER BY created_at DESC, id DESC')).rows.map(row => row.id);

  async function checkPages(label, field, readPage) {
    await context.test(label, async () => {
      const first = await readPage(1);
      const rows = [...first[field]];
      for (let page = 2; page <= first.pagination.totalPages; page++) {
        const result = await readPage(page);
        rows.push(...result[field]);
      }
      const ids = rows.map(row => row.id);
      assert.equal(new Set(ids).size, expected.length);
      assert.deepEqual(ids, expected);
    });
  }

  for (const sort of ["newest", "lastLogin", "balance", "packs", "spent"]) {
    await checkPages(`users by ${sort}`, "users", page => adminService.listAdminUsers({ sort, page }));
  }
  await checkPages("packs", "packs", page => adminService.listAdminPacks({ page }));
  await checkPages("orders", "orders", page => adminService.listAdminOrders({ page }));
  await checkPages("ledger", "entries", page => adminService.listAdminLedger({ page }));
});

test("admin API routes enforce auth, CSRF, live DB checks, and full operational controls", async (t) => {
  const fx = await createAdminFixture(t);
  const { pg, routes } = fx;

  const packDoneId = "11111111-1111-4111-8111-111111111111";
  const packStuckId = "22222222-2222-4222-8222-222222222222";
  const packFailedId = "3333abcd-3333-4333-8333-333333333333";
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
  assert.equal(ovJson.overview.users.withPacks, 1);
  assert.equal(ovJson.overview.users.withCompletedPacks, 1);
  assert.equal(ovJson.overview.sessions.active, 3);
  assert.equal(ovJson.overview.sessions.total, 4);
  assert.equal(ovJson.overview.sessions.logins24h, 4);
  assert.equal(ovJson.overview.sessions.logins7d, 4);
  assert.equal(ovJson.overview.packs.total, 3);
  assert.equal(ovJson.overview.packs.stuck, 1);
  assert.equal(ovJson.overview.packs.successRate, 50);
  assert.equal(ovJson.overview.packs.avgPerUser, 1);
  assert.equal(ovJson.overview.stuckPacks[0].id, packStuckId);
  assert.equal(ovJson.overview.billing.paidOrders, 1);
  assert.equal(ovJson.overview.credits.lookbookExplores, 1);
  assert.equal(ovJson.overview.credits.storeAssetGenerations, 0);
  assert.equal(ovJson.overview.topCreators.length, 1);
  assert.equal(ovJson.overview.topCreators[0].userEmail, "alice@example.invalid");
  assert.equal(ovJson.overview.topCreators[0].packsTotal, 3);
  assert.equal(ovJson.overview.topCreators[0].loginCount, 2);
  assert.equal(ovJson.overview.recentLogins.length, 4);
  assert.equal(ovJson.overview.runtimeConfig.adminEmail, "furnace2026@gmail.com");
  assert.equal(ovJson.overview.runtimeConfig.adminCount, 1);
  assert.equal(ovJson.overview.runtimeConfig.billingPageEnabled, false);
  assert.equal(ovJson.overview.runtimeConfig.allowlistEnabled, false);

  // 4. Users list & detail expose login info & usage stats but NEVER tokens/passwords
  const usersRes = await routes.usersRoute.GET(
    new Request(`${ORIGIN}/api/admin/users?search=alice&sort=packs`)
  );
  assert.equal(usersRes.status, 200);
  const usersJson = await usersRes.json();
  assert.equal(usersJson.users.length, 1);
  assert.equal(usersJson.users[0].email, "alice@example.invalid");
  assert.equal(usersJson.users[0].activeSessionsCount, 1);
  assert.equal(usersJson.users[0].totalSessionsCount, 2);
  assert.equal(usersJson.users[0].lastIpAddress, "198.51.100.22");
  assert.equal(usersJson.users[0].lastDeviceSummary, "Safari · macOS");
  assert.equal(usersJson.users[0].lookbookExplores, 1);
  assert.equal(usersJson.users[0].storeAssetGenerations, 0);
  assert.ok(usersJson.users[0].lastPackAt);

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
  t.mock.method(fx.r2Mock, "deleteR2Object", async () => {
    throw new Error("Fixture master deletion failure");
  }, { times: 1 });
  assert.deepEqual(await fx.adminService.adminDeletePack(packFailedId), { ok: false, error: "STORAGE_FAILED" });
  assert.deepEqual(fx.deletedStoreAssets, []);
  assert.deepEqual(fx.deletedThumbs, []);
  assert.deepEqual(fx.deletedR2Objects, []);
  const retryId = packFailedId.toUpperCase();
  const delFailedRes = await routes.packDeleteRoute.DELETE(
    new Request(`${ORIGIN}/api/admin/packs/${retryId}`, {
      method: "DELETE",
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ id: retryId }) }
  );
  assert.equal(delFailedRes.status, 200);
  const delFailedJson = await delFailedRes.json();
  assert.equal(delFailedJson.ok, true);
  assert.equal(delFailedJson.retainedSharedReferences, 1);
  assert.deepEqual(fx.deletedStoreAssets, [`u-alice/${packFailedId}`]);
  assert.deepEqual(fx.deletedThumbs, [`u-alice/${packFailedId}`]);
  assert.equal((await pg.query("select id from sticker_packs where id = $1", [packFailedId])).rows.length, 0);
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

test("cloudflare/worker.js returns 404 for anonymous /admin without loading SSR and forwards cookie-bearing /admin to OpenNext", async () => {
  const staticRoutes = Object.fromEntries(
    localeUtils.supportedLocales.flatMap((locale) =>
      publicRoutes.pages.map((page) => [`/${locale}${page}`, `/__pages/${locale}${page}`])
    )
  );
  const rawSource = fs.readFileSync(new URL("../cloudflare/worker.js", import.meta.url), "utf8");
  const matches = rawSource.match(/await import\("\.\.\/\.open-next\/worker\.js"\)/g) ?? [];
  assert.equal(matches.length, 1, "worker.js should have a single OpenNext dynamic import helper");

  const patchedSource = rawSource.replace(
    'await import("../.open-next/worker.js")',
    "await __loadOpenNextWorker()"
  );
  const { outputText } = ts.transpileModule(patchedSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });

  const forwarded = [];
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports", "__loadOpenNextWorker"])(
    (id) => {
      if (id === "../.open-next/static-routes.json") return staticRoutes;
      if (id === "./public-routes.json") return publicRoutes;
      if (id === "../src/i18n/locales.ts") return localeUtils;
      if (id === "./media.js") return { serveMedia: async () => new Response("media") };
      throw new Error(`Unexpected Worker dependency: ${id}`);
    },
    mod,
    mod.exports,
    async () => ({
      default: {
        fetch: async (req) => {
          forwarded.push({
            path: new URL(req.url).pathname,
            search: new URL(req.url).search,
            rsc: req.headers.get("RSC"),
            cookie: req.headers.get("cookie"),
          });
          return new Response("<html>admin</html>", { status: 200 });
        },
      },
    })
  );
  const worker = mod.exports.default;

  // 1. Anonymous GET /admin -> 404 at edge without loading OpenNext
  for (const cookie of [null, "", "NEXT_LOCALE=zh"]) {
    const headers = cookie !== null ? { Cookie: cookie } : {};
    const res = await worker.fetch(new Request(`${ORIGIN}/admin`, { headers }), {}, {});
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  }
  assert.equal(forwarded.length, 0);

  // 1b. /pricing is hidden and returns 404 at edge without loading OpenNext
  const pricingRes = await worker.fetch(
    new Request(`${ORIGIN}/pricing`),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    {}
  );
  assert.equal(pricingRes.status, 404);
  assert.equal(forwarded.length, 0);

  // 2. /zh/admin redirects to /admin and sets NEXT_LOCALE=zh
  const localeRedirect = await worker.fetch(new Request(`${ORIGIN}/zh/admin`), {}, {});
  assert.equal(localeRedirect.status, 307);
  assert.equal(new URL(localeRedirect.headers.get("location")).pathname, "/admin");
  assert.match(localeRedirect.headers.get("set-cookie") || "", /NEXT_LOCALE=zh;/);
  assert.equal(forwarded.length, 0);

  // 3. /admin/ redirects 308 to /admin
  const trailingRedirect = await worker.fetch(new Request(`${ORIGIN}/admin/`), {}, {});
  assert.equal(trailingRedirect.status, 308);
  assert.equal(new URL(trailingRedirect.headers.get("location")).pathname, "/admin");
  assert.equal(forwarded.length, 0);

  // 4. Cookie-bearing GET /admin (HTML and RSC) forwards to OpenNext
  const htmlRes = await worker.fetch(
    new Request(`${ORIGIN}/admin`, {
      headers: { Cookie: "NEXT_LOCALE=zh; __Secure-better-auth.session_token=tok.sig" },
    }),
    {},
    {}
  );
  assert.equal(htmlRes.status, 200);

  const rscRes = await worker.fetch(
    new Request(`${ORIGIN}/admin?_rsc=abc123`, {
      headers: {
        RSC: "1",
        Cookie: "NEXT_LOCALE=zh; better-auth.session_token=tok.sig",
      },
    }),
    {},
    {}
  );
  assert.equal(rscRes.status, 200);
  assert.equal(forwarded.length, 2);
  assert.equal(forwarded[0].path, "/admin");
  assert.equal(forwarded[1].rsc, "1");
});

test("real Better Auth getServerSession with disableCookieCache verifies live admin DB session and enforces non-admin isolation", async (t) => {
  const googleClientId = "test-admin-google-client";
  setEnv(t, {
    NODE_ENV: "test",
    DATABASE_URL: "pglite://test-admin",
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    GOOGLE_CLIENT_ID: googleClientId,
    GOOGLE_CLIENT_SECRET: "test-admin-google-secret",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
    TURNSTILE_SECRET: undefined,
    AUTH_ACCESS_ALLOWLIST: undefined,
    ADMIN_EMAILS: undefined,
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
  const authMod = load("src/lib/auth.ts", {
    "@/db": db,
    "@/db/schema": schema,
    "@/lib/access-control": accessControl,
    "@/lib/credits": credits,
    "@/lib/turnstile": { checkTurnstile },
  });
  const adminAuth = load("src/lib/admin-auth.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": authMod,
    "@/lib/access-control": accessControl,
  });
  const creditsRoute = load("src/app/api/credits/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/config/pricing": pricing,
    "@/db": db,
    "@/lib/auth": authMod,
    "@/lib/credits": credits,
    "@/lib/pack-request-id": packRequestId,
  });

  const auth = authMod.getAuth();
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "admin-test-kid";
  const publicJwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
  const signIdToken = (claims) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: googleClientId,
        iat: now,
        exp: now + 3600,
        email_verified: true,
        ...claims,
      })
    ).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    signer.end();
    return `${header}.${payload}.${signer.sign(privateKey).toString("base64url")}`;
  };

  const codeToProfile = new Map();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const href = typeof url === "string" ? url : url.toString();
    if (href === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [publicJwk] });
    }
    if (href === "https://oauth2.googleapis.com/token") {
      const params = new URLSearchParams(typeof init?.body === "string" ? init.body : init?.body?.toString() || "");
      const code = params.get("code");
      const profile = codeToProfile.get(code);
      return Response.json({
        access_token: `access-${code}`,
        token_type: "Bearer",
        expires_in: 3600,
        id_token: signIdToken(profile),
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  function extractCookieHeader(headers) {
    const raw =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : [headers.get("set-cookie")].filter(Boolean);
    return raw.map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
  }

  async function signIn(profile) {
    const start = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ provider: "google", callbackURL: "/studio", errorCallbackURL: "/auth" }),
      })
    );
    const { url } = await start.json();
    const state = new URL(url).searchParams.get("state");
    const code = `code-${crypto.randomUUID()}`;
    codeToProfile.set(code, profile);
    const cb = await auth.handler(
      new Request(`${ORIGIN}/api/auth/callback/google?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
        method: "GET",
        headers: { "cf-connecting-ip": "203.0.113.77" },
      })
    );
    assert.equal(cb.status, 302);
    const baseCookie = extractCookieHeader(cb.headers);
    const getSessRes = await auth.handler(
      new Request(`${ORIGIN}/api/auth/get-session`, {
        method: "GET",
        headers: { cookie: baseCookie, origin: ORIGIN },
      })
    );
    const cacheCookie = extractCookieHeader(getSessRes.headers);
    return [baseCookie, cacheCookie].filter(Boolean).join("; ");
  }

  // 1. Admin signs in: cf-connecting-ip is captured, /api/credits returns isAdmin: true,
  //    and getAdminSession (with disableCookieCache: true) succeeds
  const adminCookie = await signIn({
    sub: "g-admin-live",
    email: "furnace2026@gmail.com",
    name: "Admin Live",
  });
  const adminSession = await adminAuth.getAdminSession(new Headers({ cookie: adminCookie }));
  assert.equal(adminSession?.user?.email, "furnace2026@gmail.com");
  assert.equal(adminSession?.session?.ipAddress, "203.0.113.77");

  const adminCreditsRes = await creditsRoute.GET(
    new Request(`${ORIGIN}/api/credits?summary=1`, { headers: { cookie: adminCookie } })
  );
  assert.equal((await adminCreditsRes.json()).isAdmin, true);

  // 2. Non-admin (furnace09@gmail.com) signs in: /api/credits returns isAdmin: false,
  //    and getAdminSession returns null
  const nonAdminCookie = await signIn({
    sub: "g-vip-live",
    email: "furnace09@gmail.com",
    name: "VIP NonAdmin",
  });
  const nonAdminCreditsRes = await creditsRoute.GET(
    new Request(`${ORIGIN}/api/credits?summary=1`, { headers: { cookie: nonAdminCookie } })
  );
  assert.equal((await nonAdminCreditsRes.json()).isAdmin, false);
  assert.equal(await adminAuth.getAdminSession(new Headers({ cookie: nonAdminCookie })), null);

  // 3. Revoke admin session in DB: getAdminSession immediately returns null even while
  //    the signed session_data cookie cache is still attached
  await pg.exec(`DELETE FROM session WHERE id = '${adminSession.session.id}';`);
  const afterRevoke = await adminAuth.getAdminSession(new Headers({ cookie: adminCookie }));
  assert.equal(afterRevoke, null);
  for (const path of ["/api/credits?summary=1", "/api/credits"]) {
    const response = await creditsRoute.GET(new Request(ORIGIN + path, { headers: { cookie: adminCookie } }));
    assert.equal(response.status, 401, path);
  }
});
