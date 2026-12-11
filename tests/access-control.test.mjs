import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import * as schema from "../src/db/schema.ts";
import { getSignupBonusCredits } from "../src/config/pricing.ts";
import * as accessControl from "../src/lib/access-control.ts";
import { checkTurnstile } from "../src/lib/turnstile.ts";
import {
  applyAdjustment,
  backupWallets,
  restoreBackup,
  verifyBackup,
} from "../scripts/adjust-user-credits-20261125.mjs";

const require = createRequire(import.meta.url);
const origin = "https://sticker.example";
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

function load(file, dependencies) {
  const js = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  compileFunction(js, ["require", "module", "exports"])(
    (id) => dependencies[id] ?? require(id),
    mod,
    mod.exports
  );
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

function createPgliteAdapter(pg) {
  return {
    query: async (text, params = []) => (await pg.query(text, params)).rows,
    transaction: (queries) =>
      pg.transaction(async (tx) => {
        const results = [];
        for (const { text, params = [] } of queries) {
          results.push((await tx.query(text, params)).rows);
        }
        return results;
      }),
  };
}

function makeTempBackupPath(t, name = "backup.json") {
  const dir = mkdtempSync(join(tmpdir(), "sticker-credit-tier-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, name);
}

test("open Google login is enabled by default, new accounts receive 50 credits, and explicit allowlists still restrict access", (t) => {
  setEnv(t, {
    AUTH_ACCESS_ALLOWLIST: undefined,
    CREDITS_SIGNUP_BONUS: undefined,
    CREDITS_VIP_EMAILS: undefined,
    CREDITS_VIP_SIGNUP_BONUS: undefined,
  });

  assert.equal(accessControl.isAccessAllowlistEnabled(), false);
  assert.equal(accessControl.isEmailAllowed("furnace09@gmail.com"), true);
  assert.equal(accessControl.isEmailAllowed("  FURNACE2026@GMAIL.COM "), true);
  assert.equal(accessControl.isEmailAllowed("other@gmail.com"), true);
  assert.equal(accessControl.isEmailAllowed("anyone@example.invalid"), true);

  assert.equal(getSignupBonusCredits(), 50);
  assert.equal(
    accessControl.getSignupBonusCreditsForEmail("furnace09@gmail.com", getSignupBonusCredits()),
    1000
  );
  assert.equal(
    accessControl.getSignupBonusCreditsForEmail("FURNACE2026@gmail.com", getSignupBonusCredits()),
    1000
  );
  assert.equal(
    accessControl.getSignupBonusCreditsForEmail("other@gmail.com", getSignupBonusCredits()),
    50
  );

  process.env.AUTH_ACCESS_ALLOWLIST = "*";
  assert.equal(accessControl.isAccessAllowlistEnabled(), false);
  assert.equal(accessControl.isEmailAllowed("anyone@example.invalid"), true);

  process.env.AUTH_ACCESS_ALLOWLIST = "alpha@example.com, beta@example.com";
  assert.equal(accessControl.isAccessAllowlistEnabled(), true);
  assert.equal(accessControl.isEmailAllowed("alpha@example.com"), true);
  assert.equal(accessControl.isEmailAllowed("furnace09@gmail.com"), false);
  assert.equal(accessControl.isEmailAllowed(""), false);
  assert.equal(accessControl.isEmailAllowed(null), false);
});

function createGoogleIdTokenSigner(clientId) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "test-google-kid";
  const publicJwk = {
    ...publicKey.export({ format: "jwk" }),
    kid,
    alg: "RS256",
    use: "sig",
  };
  const signIdToken = (claims) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        iss: "https://accounts.google.com",
        aud: clientId,
        iat: now,
        exp: now + 3600,
        email_verified: true,
        ...claims,
      })
    ).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    signer.end();
    const signature = signer.sign(privateKey).toString("base64url");
    return `${header}.${payload}.${signature}`;
  };
  return { publicJwk, signIdToken };
}

test("Better Auth disables email auth, enforces allowlist on Google OAuth & sessions, and grants tiered credits", async (t) => {
  const googleClientId = "test-google-client-id";
  setEnv(t, {
    NODE_ENV: "test",
    DATABASE_URL: "pglite://test",
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: crypto.randomUUID(),
    GOOGLE_CLIENT_ID: googleClientId,
    GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
    TURNSTILE_SECRET: undefined,
    AUTH_ACCESS_ALLOWLIST: undefined,
    CREDITS_SIGNUP_BONUS: undefined,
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
    "@/config/pricing": { getSignupBonusCredits },
    "@/lib/access-control": accessControl,
  });
  const authMod = load("src/lib/auth.ts", {
    "@/db": db,
    "@/db/schema": schema,
    "@/lib/access-control": accessControl,
    "@/lib/credits": credits,
    "@/lib/turnstile": { checkTurnstile },
  });
  const auth = authMod.getAuth();

  const { publicJwk, signIdToken } = createGoogleIdTokenSigner(googleClientId);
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
      assert.ok(profile, `Unexpected OAuth code: ${code}`);
      return Response.json({
        access_token: `access-${code}`,
        token_type: "Bearer",
        expires_in: 3600,
        id_token: signIdToken(profile),
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  const post = (path, body) =>
    auth.handler(
      new Request(`${origin}/api/auth/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(body),
      })
    );

  async function signInWithGoogle(profile) {
    const start = await post("sign-in/social", {
      provider: "google",
      callbackURL: "/studio",
      errorCallbackURL: "/auth",
    });
    assert.equal(start.status, 200);
    const { url } = await start.json();
    const state = new URL(url).searchParams.get("state");
    assert.ok(state);
    const code = `code-${crypto.randomUUID()}`;
    codeToProfile.set(code, profile);
    return auth.handler(
      new Request(`${origin}/api/auth/callback/google?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
        method: "GET",
      })
    );
  }

  // 0. Email/password signup and signin are disabled
  const disabledSignup = await post("sign-up/email", {
    email: "furnace09@gmail.com",
    password: "password-12345",
    name: "Owner",
  });
  assert.equal(disabledSignup.status, 400);
  assert.equal((await disabledSignup.json()).code, "EMAIL_PASSWORD_SIGN_UP_DISABLED");

  const disabledSignin = await post("sign-in/email", {
    email: "furnace09@gmail.com",
    password: "password-12345",
  });
  assert.equal(disabledSignin.status, 400);
  assert.equal((await disabledSignin.json()).code, "EMAIL_PASSWORD_DISABLED");

  function extractCookieHeader(headers) {
    const raw = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie")].filter(Boolean);
    return raw.map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
  }

  // 1. By default, any Google account can sign in and new regular accounts receive 50 credits
  const regularCallback = await signInWithGoogle({
    sub: "google-regular",
    email: "regular@example.invalid",
    name: "Regular",
  });
  assert.equal(regularCallback.status, 302);
  assert.equal(new URL(regularCallback.headers.get("location"), origin).pathname, "/studio");
  const regularCookie = extractCookieHeader(regularCallback.headers);
  assert.ok(regularCookie);

  // Regular session works while open, and cookieCache populates session_data cookie
  const openGetSession = await auth.handler(
    new Request(`${origin}/api/auth/get-session`, {
      method: "GET",
      headers: { cookie: regularCookie, origin },
    })
  );
  assert.equal(openGetSession.status, 200);
  const openSessionJson = await openGetSession.json();
  assert.equal(openSessionJson?.user?.email, "regular@example.invalid");
  const cachedSessionCookies = extractCookieHeader(openGetSession.headers);
  const regularCookieWithCache = [regularCookie, cachedSessionCookies].filter(Boolean).join("; ");
  assert.match(regularCookieWithCache, /session_data=/);

  const openSession = await authMod.getServerSession(new Headers({ cookie: regularCookieWithCache }));
  assert.equal(openSession?.user?.email, "regular@example.invalid");
  assert.equal(await credits.getCreditBalance(openSession.user.id), 50);

  // 2. VIP accounts furnace09 & furnace2026 can sign in with Google and each gets 1000 credits
  for (const vipEmail of ["furnace09@gmail.com", "furnace2026@gmail.com"]) {
    const callback = await signInWithGoogle({
      sub: `google-${vipEmail}`,
      email: vipEmail,
      name: vipEmail.split("@")[0],
    });
    assert.equal(callback.status, 302);
    assert.equal(new URL(callback.headers.get("location"), origin).pathname, "/studio");
    const cookie = extractCookieHeader(callback.headers);
    assert.ok(cookie);
    const session = await authMod.getServerSession(new Headers({ cookie }));
    assert.equal(session?.user?.email, vipEmail);
    assert.equal(await credits.getCreditBalance(session.user.id), 1000);
  }

  // 3. Explicit allowlist restricts new signups and immediately invalidates non-allowlisted sessions
  //    even when served from Better Auth's signed session_data cookie cache
  process.env.AUTH_ACCESS_ALLOWLIST = "furnace09@gmail.com,furnace2026@gmail.com";
  const blockedCallback = await signInWithGoogle({
    sub: "google-stranger",
    email: "stranger@gmail.com",
    name: "Stranger",
  });
  assert.equal(blockedCallback.status, 302);
  const blockedRedirect = new URL(blockedCallback.headers.get("location"), origin);
  assert.equal(blockedRedirect.pathname, "/auth");
  assert.ok(blockedRedirect.searchParams.get("error"));
  assert.equal((await pg.query(`SELECT count(*)::int AS cnt FROM "user" WHERE email = 'stranger@gmail.com'`)).rows[0].cnt, 0);

  const blockedServerSession = await authMod.getServerSession(new Headers({ cookie: regularCookieWithCache }));
  assert.equal(blockedServerSession, null);

  const getSessionResponse = await auth.handler(
    new Request(`${origin}/api/auth/get-session`, {
      method: "GET",
      headers: { cookie: regularCookieWithCache, origin },
    })
  );
  assert.equal(getSessionResponse.status, 200);
  assert.equal(await getSessionResponse.json(), null);

  // 4. Existing non-allowlisted Google user cannot create a new session while allowlist is active
  const reloginBlocked = await signInWithGoogle({
    sub: "google-regular",
    email: "regular@example.invalid",
    name: "Regular",
  });
  assert.equal(reloginBlocked.status, 302);
  const reloginRedirect = new URL(reloginBlocked.headers.get("location"), origin);
  assert.equal(reloginRedirect.pathname, "/auth");
  assert.ok(reloginRedirect.searchParams.get("error"));

  // Clearing allowlist re-opens Google sign-in
  delete process.env.AUTH_ACCESS_ALLOWLIST;

  // 6. Turnstile gate runs on Google sign-in initiation (required by verify:deployment)
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "test-site";
  process.env.TURNSTILE_SECRET = "test-secret";
  const turnstileFirst = await post("sign-in/social", {
    provider: "google",
  });
  assert.equal(turnstileFirst.status, 403);
  assert.equal((await turnstileFirst.json()).code, "TURNSTILE_REJECTED");
});

test("tiered credit adjustment script sets furnace09 & furnace2026 to 1000, others to 100, and restores cleanly", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  const adapter = createPgliteAdapter(pg);

  await pg.exec(`
    INSERT INTO "user" (id, name, email) VALUES
      ('u-f09', 'Owner One', 'Furnace09@gmail.com'),
      ('u-f26', 'Owner Two', 'furnace2026@gmail.com'),
      ('u-other-1', 'Other One', 'other1@example.invalid'),
      ('u-other-2', 'Other Two', 'other2@example.invalid');
    INSERT INTO credit_wallets (user_id, balance, updated_at) VALUES
      ('u-f09', 100, '2026-11-24T10:00:00.000Z'),
      ('u-other-1', 50, '2026-11-24T10:00:00.000Z');
  `);

  const backupFile = makeTempBackupPath(t);
  const backupResult = await backupWallets(adapter, backupFile);
  assert.deepEqual(
    {
      backedUp: backupResult.backedUp,
      withWallet: backupResult.withWallet,
      withoutWallet: backupResult.withoutWallet,
      checksumVerified: backupResult.checksumVerified,
    },
    { backedUp: 4, withWallet: 2, withoutWallet: 2, checksumVerified: true }
  );

  // Backup must not contain email or name PII
  const rawBackup = readFileSync(backupFile, "utf8");
  assert.equal(rawBackup.toLowerCase().includes("furnace09@gmail.com"), false);
  assert.equal(rawBackup.includes("Owner One"), false);

  const verifyResult = await verifyBackup(adapter, backupFile);
  assert.equal(verifyResult.restoreVerified, true);
  assert.equal(verifyResult.fingerprintMatches, true);
  assert.equal(verifyResult.matchedOverrideCount, 2);
  assert.deepEqual(verifyResult.plannedChanges, [
    { userId: "u-f09", tier: "vip", oldBalance: 100, newBalance: 1000, delta: 900, hadWallet: true },
    { userId: "u-f26", tier: "vip", oldBalance: 0, newBalance: 1000, delta: 1000, hadWallet: false },
    { userId: "u-other-1", tier: "default", oldBalance: 50, newBalance: 100, delta: 50, hadWallet: true },
    { userId: "u-other-2", tier: "default", oldBalance: 0, newBalance: 100, delta: 100, hadWallet: false },
  ]);

  const applyResult = await applyAdjustment(adapter, backupFile);
  assert.equal(applyResult.applied, true);
  assert.equal(applyResult.matchedUsers, 4);
  assert.equal(applyResult.updatedWallets, 2);
  assert.equal(applyResult.createdWallets, 2);
  assert.equal(applyResult.ledgerEntriesInserted, 4);

  const balances = (
    await pg.query("SELECT user_id, balance FROM credit_wallets ORDER BY user_id")
  ).rows;
  assert.deepEqual(balances, [
    { user_id: "u-f09", balance: 1000 },
    { user_id: "u-f26", balance: 1000 },
    { user_id: "u-other-1", balance: 100 },
    { user_id: "u-other-2", balance: 100 },
  ]);

  // Restore rolls back both modified and newly created wallets + ADJUSTMENT ledger rows
  const restoreResult = await restoreBackup(adapter, backupFile);
  assert.deepEqual(restoreResult, {
    restored: true,
    batchRefId: applyResult.batchRefId,
    restoredWallets: 2,
    deletedCreatedWallets: 2,
    deletedLedgerRows: 4,
  });

  const restoredBalances = (
    await pg.query("SELECT user_id, balance FROM credit_wallets ORDER BY user_id")
  ).rows;
  assert.deepEqual(restoredBalances, [
    { user_id: "u-f09", balance: 100 },
    { user_id: "u-other-1", balance: 50 },
  ]);

  // Tamper check
  writeFileSync(backupFile, rawBackup.replace("100", "999"), "utf8");
  await assert.rejects(verifyBackup(adapter, backupFile), /checksum/i);
});
