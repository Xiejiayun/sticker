import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import * as schema from "../src/db/schema.ts";
import * as pricing from "../src/config/pricing.ts";
import * as accessControl from "../src/lib/access-control.ts";
import * as studioRequest from "../src/lib/studio-request.ts";
import * as media from "../src/lib/storage/media.ts";
import * as localeUtils from "../src/i18n/locales.ts";
import * as packRequestId from "../src/lib/pack-request-id.ts";
import * as matte from "../src/lib/slicer/matte.ts";
import * as grid from "../src/lib/slicer/grid.ts";
import * as order from "../src/lib/slicer/order.ts";
import * as textDirection from "../src/lib/slicer/text-direction.ts";
import { checkTurnstile } from "../src/lib/turnstile.ts";
import publicRoutes from "../cloudflare/public-routes.json" with { type: "json" };
import {
  buildDbIndex,
  classifyR2Object,
  redactR2Key,
} from "../scripts/audit-r2-storage.mjs";

const require = createRequire(import.meta.url);
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

function loadTs(file, deps = {}, globals = {}) {
  const js = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const globalNames = Object.keys(globals);
  compileFunction(js, ["require", "module", "exports", ...globalNames])(
    (id) => {
      if (id in deps) return deps[id];
      return require(id);
    },
    mod,
    mod.exports,
    ...globalNames.map((k) => globals[k])
  );
  return mod.exports;
}

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test("schema enforces credit_ledger uniqueness and rebate survives deleting a FAILED pack", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`
    INSERT INTO "user" (id, name, email) VALUES ('u1', 'User One', 'u1@example.invalid');
    INSERT INTO credit_wallets (user_id, balance, signup_bonus_claimed) VALUES ('u1', 50, true);
  `);

  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const credits = loadTs("src/lib/credits.ts", {
    "@/db": db,
    "@/config/pricing": pricing,
    "@/lib/access-control": accessControl,
  });

  // 1. Unique index rejects direct duplicate (user_id, type, ref_id) in PostgreSQL
  const bal1 = await credits.holdCredits("u1", 2, "look:11111111-2222-4333-8444-555555555551", "Look explore");
  assert.equal(bal1, 48);
  await assert.rejects(
    pg.query(
      `INSERT INTO credit_ledger (user_id, delta, type, ref_id, note)
       VALUES ('u1', -2, 'HOLD', 'look:11111111-2222-4333-8444-555555555551', 'dup')`
    )
  );

  // 2. Non-negative balance CHECK constraint prevents negative balances
  await assert.rejects(pg.query(`UPDATE credit_wallets SET balance = -1 WHERE user_id = 'u1'`));

  // 3. Redeem lookbook rebate on pack 1 -> pack 1 fails -> user deletes failed pack 1 -> pack 2 STILL receives rebate!
  const lookId = "11111111-2222-4333-8444-555555555551";
  const pack1 = "22222222-2222-4333-8444-555555555551";
  const pack2 = "22222222-2222-4333-8444-555555555552";

  const held1 = await credits.holdCreditsAndCreatePackWithRebate({
    packId: pack1,
    userId: "u1",
    gridSize: "3x3",
    styleId: "chibi",
    themeId: "daily",
    captionMode: "en",
    userPrompt: "cat",
    slotsConfig: [],
    referenceImages: [],
    creditsCost: 10,
    holdNote: "Pack 1",
    rebateLookId: lookId,
    initialStatus: "PROCESSING",
  });
  assert.equal(held1?.rebateApplied, 2);
  assert.equal(held1?.creditsCost, 8);
  assert.equal(held1?.balance, 40);

  const refunded = await credits.failPackAndRefundCredits({
    packId: pack1,
    userId: "u1",
    creditsCost: 8,
    errorMessage: "Timed out",
    refundNote: "Refund pack 1",
  });
  assert.equal(refunded.refunded, true);
  assert.equal(refunded.balance, 48);

  // Delete the FAILED pack row (previously caused COALESCE(sp.status, 'COMPLETED') <> 'FAILED' bug!)
  await pg.query(`DELETE FROM sticker_packs WHERE id = $1::uuid`, [pack1]);

  const held2 = await credits.holdCreditsAndCreatePackWithRebate({
    packId: pack2,
    userId: "u1",
    gridSize: "3x3",
    styleId: "chibi",
    themeId: "daily",
    captionMode: "en",
    userPrompt: "cat",
    slotsConfig: [],
    referenceImages: [],
    creditsCost: 10,
    holdNote: "Pack 2",
    rebateLookId: lookId,
    initialStatus: "PROCESSING",
  });
  assert.equal(held2?.rebateApplied, 2, "Rebate must survive deletion of a previously FAILED pack");
  assert.equal(held2?.creditsCost, 8);
  assert.equal(held2?.balance, 40);

  // 4. settlePaidOrderAndGrantCredits validates amount/currency/userId/externalId & expirePendingPaymentOrder works
  const orderId = "33333333-2222-4333-8444-555555555551";
  const expiredOrderId = "33333333-2222-4333-8444-555555555552";
  await pg.exec(`
    INSERT INTO payment_orders (id, user_id, package_id, provider, external_id, amount_cents, currency, credits_granted, status)
    VALUES
      ('${orderId}', 'u1', 'starter', 'stripe', 'cs_ok', 499, 'usd', 50, 'PENDING'),
      ('${expiredOrderId}', 'u1', 'starter', 'stripe', 'cs_exp', 499, 'usd', 50, 'PENDING');
  `);

  const wrongAmount = await credits.settlePaidOrderAndGrantCredits(orderId, "cs_ok", {
    expectedAmountCents: 100,
    expectedCurrency: "usd",
    expectedUserId: "u1",
  });
  assert.equal(wrongAmount.settled, false);

  const wrongCurrency = await credits.settlePaidOrderAndGrantCredits(orderId, "cs_ok", {
    expectedAmountCents: 499,
    expectedCurrency: "eur",
    expectedUserId: "u1",
  });
  assert.equal(wrongCurrency.settled, false);

  const wrongUser = await credits.settlePaidOrderAndGrantCredits(orderId, "cs_ok", {
    expectedAmountCents: 499,
    expectedCurrency: "usd",
    expectedUserId: "other-user",
  });
  assert.equal(wrongUser.settled, false);

  const settled = await credits.settlePaidOrderAndGrantCredits(orderId, "cs_ok", {
    expectedAmountCents: 499,
    expectedCurrency: "USD",
    expectedUserId: "u1",
  });
  assert.equal(settled.settled, true);
  assert.equal(settled.balance, 90);

  const expiredOk = await credits.expirePendingPaymentOrder(expiredOrderId, "cs_exp");
  assert.equal(expiredOk, true);
  const expStatus = (await pg.query(`SELECT status FROM payment_orders WHERE id = $1::uuid`, [expiredOrderId])).rows[0].status;
  assert.equal(expStatus, "FAILED");
});

test("security hardening: Sec-Fetch-Site CSRF, sliding-window rate limiter, Turnstile remoteip, and Worker /__pages block + headers", async (t) => {
  // 1. Sec-Fetch-Site cross-site rejection when Origin header is omitted
  const crossSiteReq = new Request("https://sticker.example/api/packs", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
    body: "{}",
  });
  assert.equal(studioRequest.isAllowedStudioOrigin(crossSiteReq), false);
  assert.equal(studioRequest.checkStudioMutation(crossSiteReq)?.status, 403);

  const sameOriginReq = new Request("https://sticker.example/api/packs", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: "{}",
  });
  assert.equal(studioRequest.isAllowedStudioOrigin(sameOriginReq), true);

  // 2. Sliding-window rate limiter enforces quota and recovers after window elapses
  studioRequest.clearRateLimitBuckets();
  const r1 = studioRequest.consumeRateLimit("scope:u1", { limit: 2, windowMs: 1000 }, 1000);
  const r2 = studioRequest.consumeRateLimit("scope:u1", { limit: 2, windowMs: 1000 }, 1100);
  const r3 = studioRequest.consumeRateLimit("scope:u1", { limit: 2, windowMs: 1000 }, 1200);
  const r4 = studioRequest.consumeRateLimit("scope:u1", { limit: 2, windowMs: 1000 }, 2001);
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  assert.ok(r3.retryAfterSeconds >= 1);
  assert.equal(r4.allowed, true);

  // 3. Turnstile forwards cf-connecting-ip as remoteip when present
  const prevSite = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const prevSecret = process.env.TURNSTILE_SECRET;
  const prevUrl = process.env.BETTER_AUTH_URL;
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "site";
  process.env.TURNSTILE_SECRET = "secret";
  process.env.BETTER_AUTH_URL = "https://sticker.example";
  t.after(() => {
    if (prevSite === undefined) delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    else process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = prevSite;
    if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET;
    else process.env.TURNSTILE_SECRET = prevSecret;
    if (prevUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = prevUrl;
  });
  let capturedBody = null;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    capturedBody = Object.fromEntries(init.body);
    return Response.json({ success: true, action: "google", hostname: "sticker.example" });
  });
  const ok = await checkTurnstile(
    new Headers({ "x-turnstile-token": "tok", "cf-connecting-ip": "203.0.113.7" }),
    "google"
  );
  assert.equal(ok, null);
  assert.deepEqual(capturedBody, { secret: "secret", response: "tok", remoteip: "203.0.113.7" });

  // 4. Worker blocks /__pages/*, adds security headers, and sets Secure on HTTPS NEXT_LOCALE cookie
  const staticRoutes = Object.fromEntries(
    localeUtils.supportedLocales.flatMap((l) => publicRoutes.pages.map((p) => [`/${l}${p}`, `/__pages/${l}${p}`]))
  );
  const workerMod = loadTs("cloudflare/worker.js", {
    "../.open-next/static-routes.json": staticRoutes,
    "./public-routes.json": publicRoutes,
    "../src/i18n/locales.ts": localeUtils,
    "./media.js": { serveMedia: () => new Response("media") },
  });
  const worker = workerMod.default;
  let assetCalls = 0;
  const env = {
    ASSETS: {
      fetch: async () => {
        assetCalls++;
        return new Response("<html></html>", { status: 200 });
      },
    },
  };
  const blockedSnapshot = await worker.fetch(new Request("https://sticker.example/__pages/en/studio.html"), env, {});
  assert.equal(blockedSnapshot.status, 404);
  assert.equal(assetCalls, 0);

  const pageRes = await worker.fetch(new Request("https://sticker.example/studio"), env, {});
  assert.equal(pageRes.status, 200);
  assert.equal(pageRes.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(pageRes.headers.get("X-Frame-Options"), "DENY");
  assert.equal(pageRes.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");

  const httpsLocale = await worker.fetch(new Request("https://sticker.example/ja/studio"), env, {});
  assert.equal(httpsLocale.status, 307);
  assert.match(httpsLocale.headers.get("Set-Cookie"), /; Secure$/);

  const httpLocale = await worker.fetch(new Request("http://127.0.0.1:3000/ja/studio"), env, {});
  assert.equal(httpLocale.status, 307);
  assert.doesNotMatch(httpLocale.headers.get("Set-Cookie"), /; Secure/);
});

test("POST /api/packs/[id]/thumb enforces streaming byte cap even without Content-Length", async () => {
  const thumbRoute = loadTs("src/app/api/packs/[id]/thumb/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": require("drizzle-orm"),
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "u1" } }) },
    "@/db": {
      stickerPacks: schema.stickerPacks,
      getDb: () => ({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ id: "11111111-2222-4333-8444-555555555555", status: "COMPLETED", masterImageUrl: "https://sticker.example/media/packs/u1/11111111-2222-4333-8444-555555555555/master.webp" }],
            }),
          }),
        }),
      }),
    },
    "@/lib/r2": {
      isR2Configured: () => true,
      uploadPackThumb: async () => ({ created: true }),
    },
    "@/lib/storage/media": media,
    "@/lib/pack-request-id": packRequestId,
  });

  // Stream exceeding MAX_THUMB_BYTES (256 KiB) with NO Content-Length header -> immediate 413
  let chunksPulled = 0;
  const hugeStream = new ReadableStream({
    pull(controller) {
      chunksPulled++;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (chunksPulled >= 20) controller.close();
    },
  });
  const req = new Request("https://sticker.example/api/packs/11111111-2222-4333-8444-555555555555/thumb", {
    method: "POST",
    headers: { "content-type": "image/webp", origin: "https://sticker.example" },
    body: hugeStream,
    duplex: "half",
  });
  const res = await thumbRoute.POST(req, { params: Promise.resolve({ id: "11111111-2222-4333-8444-555555555555" }) });
  assert.equal(res.status, 413);
  assert.ok(chunksPulled <= 6, `Stream should abort early on overshoot, pulled ${chunksPulled} chunks`);

  // Cross-site Sec-Fetch-Site without Origin -> 403
  const csrfReq = new Request("https://sticker.example/api/packs/11111111-2222-4333-8444-555555555555/thumb", {
    method: "POST",
    headers: { "content-type": "image/webp", "sec-fetch-site": "cross-site" },
    body: new Uint8Array([1, 2, 3]),
  });
  const csrfRes = await thumbRoute.POST(csrfReq, { params: Promise.resolve({ id: "11111111-2222-4333-8444-555555555555" }) });
  assert.equal(csrfRes.status, 403);
});

test("OpenAI relay isolates URL download failures, blocks SSRF targets, avoids poisoning rejectedSizes on generic 400, and handles prefixed models", async (t) => {
  const relayMod = loadTs("src/lib/ai/openai-relay.ts", {
    "node:buffer": { Buffer },
    "../storage/media": media,
  });
  const { OpenAIRelayImageProvider, clearRelayCapabilityCache, isOpenAIModelTransparentCapable } = relayMod;

  // Prefixed model IDs recognized
  assert.equal(isOpenAIModelTransparentCapable("openai/gpt-image-1.5", {}), true);
  assert.equal(isOpenAIModelTransparentCapable("openai/dall-e-3", {}), false);

  const saved = {
    AI_IMAGE_API_BASE: process.env.AI_IMAGE_API_BASE,
    AI_IMAGE_API_KEY: process.env.AI_IMAGE_API_KEY,
    AI_IMAGE_MODEL: process.env.AI_IMAGE_MODEL,
    AI_IMAGE_SIZE: process.env.AI_IMAGE_SIZE,
    AI_IMAGE_BACKGROUND: process.env.AI_IMAGE_BACKGROUND,
  };
  t.after(() => {
    clearRelayCapabilityCache();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  process.env.AI_IMAGE_API_BASE = "https://relay.example/v1";
  process.env.AI_IMAGE_API_KEY = "secret-key-123";
  process.env.AI_IMAGE_MODEL = "openai/gpt-image-2.5-flare";
  delete process.env.AI_IMAGE_SIZE;
  delete process.env.AI_IMAGE_BACKGROUND;

  const provider = new OpenAIRelayImageProvider();

  // 1. SSRF target (169.254.169.254 / localhost) returned in item.url is blocked without ever calling fetch on it
  const fetchedUrls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    fetchedUrls.push(href);
    if (href.includes("/images/generations")) {
      return Response.json({ data: [{ url: "https://169.254.169.254/latest/meta-data" }] });
    }
    throw new Error("Should not fetch blocked SSRF URL");
  });
  await assert.rejects(
    () =>
      provider.generateGrid({
        prompt: "ssrf test",
        aspectRatio: "1:1",
        resolution: "4K", // Flare must not try 3840x3840 / 4096x4096
        gridSize: "3x3",
        referenceImages: [],
      }),
    (err) => err.code === "UPSTREAM_INVALID_IMAGE"
  );
  assert.equal(fetchedUrls.length, 1, "Must fail immediately without retrying generation or fetching SSRF URL");

  // 2. Result URL returning HTTP 400 must NOT re-trigger /images/generations fallback retries!
  clearRelayCapabilityCache();
  let genCalls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url);
    if (href.includes("/images/generations")) {
      genCalls++;
      return Response.json({ data: [{ url: "https://cdn.example.com/expired.png" }] });
    }
    return new Response("Expired signed URL", { status: 400 });
  });
  await assert.rejects(
    () =>
      provider.generateGrid({
        prompt: "download 400 test",
        aspectRatio: "1:1",
        resolution: "2K",
        gridSize: "3x3",
        referenceImages: [],
      }),
    (err) => err.code === "UPSTREAM_INVALID_IMAGE"
  );
  assert.equal(genCalls, 1, "HTTP 400 on image URL download must NEVER re-submit generation");

  // 3. Generic 400 does NOT poison caps.rejectedSizes for subsequent calls
  clearRelayCapabilityCache();
  let failAllGeneric = true;
  const seenSizes = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(String(init.body));
    seenSizes.push(body.size);
    if (failAllGeneric) {
      return new Response(JSON.stringify({ error: { message: "Generic upstream failure" } }), { status: 400 });
    }
    return Response.json({ data: [{ b64_json: Buffer.from(VALID_PNG).toString("base64") }] });
  });
  await assert.rejects(() =>
    provider.generateGrid({
      prompt: "generic 400 test",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
    })
  );
  // Next healthy call should STILL try 1536x1536 first (not poisoned by generic 400!)
  failAllGeneric = false;
  seenSizes.length = 0;
  await provider.generateGrid({
    prompt: "next healthy call",
    aspectRatio: "1:1",
    resolution: "2K",
    gridSize: "3x3",
    referenceImages: [],
  });
  assert.equal(seenSizes[0], "1536x1536", "Generic 400 must not poison 1536x1536 in capability cache");
});

test("Stripe webhook rejects missing signature with 400 and handles async_payment_succeeded & expired", async () => {
  class MockStripe {
    static createFetchHttpClient() { return {}; }
    static createSubtleCryptoProvider() { return {}; }
    webhooks = {
      constructEventAsync: async (rawBody) => JSON.parse(rawBody),
    };
  }
  const prevKey = process.env.STRIPE_SECRET_KEY;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_SECRET_KEY = "sk_test";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  try {
    const stripeMod = loadTs("src/lib/payment/stripe.ts", {
      stripe: { __esModule: true, default: MockStripe },
    });
    const settledCalls = [];
    const expiredCalls = [];
    const webhookRoute = loadTs("src/app/api/webhooks/stripe/route.ts", {
      "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
      "@/lib/payment/stripe": stripeMod,
      "@/lib/credits": {
        settlePaidOrderAndGrantCredits: async (...args) => { settledCalls.push(args); return { settled: true }; },
        expirePendingPaymentOrder: async (...args) => { expiredCalls.push(args); return true; },
      },
    });

    // Missing stripe-signature -> 400 (never 200)
    const missingSigRes = await webhookRoute.POST(
      new Request("https://sticker.example/api/webhooks/stripe", { method: "POST", body: "{}" })
    );
    assert.equal(missingSigRes.status, 400);

    // checkout.session.async_payment_succeeded -> settles with amount/currency/userId verification
    const asyncRes = await webhookRoute.POST(
      new Request("https://sticker.example/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "sig" },
        body: JSON.stringify({
          type: "checkout.session.async_payment_succeeded",
          data: {
            object: {
              id: "cs_async_1",
              mode: "payment",
              payment_status: "paid",
              amount_total: 499,
              currency: "usd",
              metadata: { orderId: "11111111-2222-4333-8444-555555555555", userId: "u1" },
            },
          },
        }),
      })
    );
    assert.equal(asyncRes.status, 200);
    assert.equal(settledCalls.length, 1);
    assert.deepEqual(settledCalls[0][2], { expectedAmountCents: 499, expectedCurrency: "usd", expectedUserId: "u1" });

    // checkout.session.expired -> marks order FAILED
    const expRes = await webhookRoute.POST(
      new Request("https://sticker.example/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "sig" },
        body: JSON.stringify({
          type: "checkout.session.expired",
          data: {
            object: {
              id: "cs_exp_1",
              mode: "payment",
              metadata: { orderId: "11111111-2222-4333-8444-555555555556", userId: "u1" },
            },
          },
        }),
      })
    );
    assert.equal(expRes.status, 200);
    assert.deepEqual(expiredCalls, [["11111111-2222-4333-8444-555555555556", "cs_exp_1"]]);
  } finally {
    if (prevKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = prevKey;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
  }
});

test("slicer honors Zoom, Shift X/Y, and autoCenter=false when removeBackground=true, and tolerance=0 does not erode edges", async () => {
  // 1. matte.ts tolerance=0 skips edge decontamination erosion
  const w = 16, h = 16;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 255;
    data[i * 4 + 1] = 255;
    data[i * 4 + 2] = 255;
    data[i * 4 + 3] = 255;
  }
  // Draw an opaque subject with a soft anti-aliased light-gray edge (230, 230, 230)
  for (let y = 5; y <= 10; y++) {
    for (let x = 5; x <= 10; x++) {
      const o = (y * w + x) * 4;
      const isEdge = x === 5 || x === 10 || y === 5 || y === 10;
      data[o] = isEdge ? 225 : 40;
      data[o + 1] = isEdge ? 225 : 40;
      data[o + 2] = isEdge ? 225 : 40;
      data[o + 3] = 255;
    }
  }
  const imgData = { width: w, height: h, data };
  matte.recoverCoverage(imgData, 0);
  // Pure white background cleared, edge pixel (5,5) stays intact at alpha=255
  assert.equal(data[3], 0);
  assert.equal(data[(5 * w + 5) * 4 + 3], 255, "tolerance=0 must not erode non-exact edge pixels");

  // 2. sticker-processor.ts honors offsetX, zoom, and autoCenter=false when removeBackground=true
  class FakeImageData {
    constructor(d, width, height) {
      this.data = d instanceof Uint8ClampedArray ? d : new Uint8ClampedArray(width * height * 4);
      this.width = width;
      this.height = height;
    }
  }
  class FakeCanvas {
    constructor() {
      this._w = 0;
      this._h = 0;
      this._buf = new Uint8ClampedArray(0);
    }
    get width() { return this._w; }
    set width(v) { this._w = v | 0; this._buf = new Uint8ClampedArray(Math.max(0, this._w * this._h * 4)); }
    get height() { return this._h; }
    set height(v) { this._h = v | 0; this._buf = new Uint8ClampedArray(Math.max(0, this._w * this._h * 4)); }
    getContext() {
      const self = this;
      return {
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
        fillStyle: "#000",
        fillRect(x, y, rw, rh) {
          for (let py = Math.max(0, y | 0); py < Math.min(self._h, (y + rh) | 0); py++) {
            for (let px = Math.max(0, x | 0); px < Math.min(self._w, (x + rw) | 0); px++) {
              const o = (py * self._w + px) * 4;
              self._buf[o] = 255; self._buf[o + 1] = 255; self._buf[o + 2] = 255; self._buf[o + 3] = 255;
            }
          }
        },
        drawImage(src, ...args) {
          const srcW = src._w ?? src.naturalWidth;
          const srcH = src._h ?? src.naturalHeight;
          const srcBuf = src._buf;
          let sx = 0, sy = 0, sw = srcW, sh = srcH, dx = 0, dy = 0, dw = srcW, dh = srcH;
          if (args.length === 2) { [dx, dy] = args; }
          else if (args.length === 4) { [dx, dy, dw, dh] = args; }
          else if (args.length === 8) { [sx, sy, sw, sh, dx, dy, dw, dh] = args; }
          const x0 = Math.max(0, Math.floor(dx));
          const y0 = Math.max(0, Math.floor(dy));
          const x1 = Math.min(self._w, Math.ceil(dx + dw));
          const y1 = Math.min(self._h, Math.ceil(dy + dh));
          for (let py = y0; py < y1; py++) {
            const fy = sy + ((py + 0.5 - dy) / Math.max(1e-6, dh)) * sh;
            const syi = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
            for (let px = x0; px < x1; px++) {
              const fx = sx + ((px + 0.5 - dx) / Math.max(1e-6, dw)) * sw;
              const sxi = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
              const so = (syi * srcW + sxi) * 4;
              const doff = (py * self._w + px) * 4;
              if (srcBuf[so + 3] > 0) {
                self._buf[doff] = srcBuf[so];
                self._buf[doff + 1] = srcBuf[so + 1];
                self._buf[doff + 2] = srcBuf[so + 2];
                self._buf[doff + 3] = srcBuf[so + 3];
              }
            }
          }
        },
        getImageData(x, y, rw, rh) {
          const out = new Uint8ClampedArray(rw * rh * 4);
          for (let py = 0; py < rh; py++) {
            for (let px = 0; px < rw; px++) {
              const so = ((y + py) * self._w + (x + px)) * 4;
              const doff = (py * rw + px) * 4;
              out[doff] = self._buf[so]; out[doff + 1] = self._buf[so + 1];
              out[doff + 2] = self._buf[so + 2]; out[doff + 3] = self._buf[so + 3];
            }
          }
          return new FakeImageData(out, rw, rh);
        },
        putImageData(id, dx, dy) {
          for (let py = 0; py < id.height; py++) {
            for (let px = 0; px < id.width; px++) {
              const so = (py * id.width + px) * 4;
              const doff = ((dy + py) * self._w + (dx + px)) * 4;
              self._buf[doff] = id.data[so]; self._buf[doff + 1] = id.data[so + 1];
              self._buf[doff + 2] = id.data[so + 2]; self._buf[doff + 3] = id.data[so + 3];
            }
          }
        },
      };
    }
  }

  // Create a 3x3 sheet (192x192 => 64x64 cells) with an off-center small red square in cell 0 (top-left quadrant of cell)
  const side = 192;
  const sheetBuf = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < side * side; i++) {
    sheetBuf[i * 4] = 255; sheetBuf[i * 4 + 1] = 255; sheetBuf[i * 4 + 2] = 255; sheetBuf[i * 4 + 3] = 255;
  }
  for (let y = 10; y < 26; y++) {
    for (let x = 10; x < 26; x++) {
      const o = (y * side + x) * 4;
      sheetBuf[o] = 220; sheetBuf[o + 1] = 40; sheetBuf[o + 2] = 40; sheetBuf[o + 3] = 255;
    }
  }
  class FakeImage {
    set src(url) {
      this._src = url;
      this.naturalWidth = side;
      this.naturalHeight = side;
      this._buf = sheetBuf;
      queueMicrotask(() => this.onload && this.onload());
    }
    get src() { return this._src; }
  }
  const processor = loadTs(
    "src/lib/slicer/sticker-processor.ts",
    {
      jszip: { __esModule: true, default: require("jszip") },
      "./grid": grid,
      "./matte": matte,
      "./order": order,
      "./text-direction": textDirection,
    },
    {
      document: { createElement: () => new FakeCanvas() },
      Image: FakeImage,
      ImageData: FakeImageData,
    }
  );

  function alphaCentroidAndWidth(canvas) {
    let minX = canvas.width, maxX = -1, sumX = 0, cnt = 0;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (canvas._buf[(y * canvas.width + x) * 4 + 3] > 128) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          sumX += x;
          cnt++;
        }
      }
    }
    return { cx: sumX / Math.max(1, cnt), spanW: maxX - minX + 1 };
  }

  const baseOpts = {
    gridSize: "3x3",
    removeBackground: true,
    matteMode: "coverage",
    tolerance: 32,
    whiteBorderPx: 0,
    smartSeam: false,
    autoCenter: true,
  };
  const centered = await processor.renderSingleStickerCanvas("https://mock/zoom.png", 0, baseOpts, 200);
  const shiftedRight = await processor.renderSingleStickerCanvas(
    "https://mock/zoom.png",
    0,
    { ...baseOpts, cellAdjustments: { 0: { offsetX: 0.2 } } },
    200
  );
  const zoomedIn = await processor.renderSingleStickerCanvas(
    "https://mock/zoom.png",
    0,
    { ...baseOpts, cellAdjustments: { 0: { zoom: 1.5 } } },
    200
  );
  const uncentered = await processor.renderSingleStickerCanvas(
    "https://mock/zoom.png",
    0,
    { ...baseOpts, autoCenter: false },
    200
  );

  const mBase = alphaCentroidAndWidth(centered);
  const mShift = alphaCentroidAndWidth(shiftedRight);
  const mZoom = alphaCentroidAndWidth(zoomedIn);
  const mUncentered = alphaCentroidAndWidth(uncentered);

  assert.ok(mShift.cx > mBase.cx + 25, `Expected offsetX=+0.2 to shift centroid right (${mBase.cx} -> ${mShift.cx})`);
  assert.ok(mZoom.spanW > mBase.spanW * 1.3, `Expected zoom=1.5 to enlarge subject (${mBase.spanW} -> ${mZoom.spanW})`);
  assert.ok(mUncentered.cx < mBase.cx - 10, `Expected autoCenter=false to keep off-center subject left (${mUncentered.cx} vs ${mBase.cx})`);
});

test("audit-r2-storage classifies looks/* and thumb.webp properly and redacts looks userId", () => {
  const packId = "11111111-2222-4333-8444-555555555551";
  const dbIndex = buildDbIndex([
    {
      id: packId,
      user_id: "secret-uid-42",
      status: "COMPLETED",
      grid_size: "3x3",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/secret-uid-42/${packId}/master.webp`,
      reference_keys: [
        { url: "https://sticker.jeremyxie.com/media/looks/secret-uid-42/look-1/sheet.webp", role: "character_anchor" },
      ],
    },
  ]);

  const thumb = classifyR2Object({ key: `packs/secret-uid-42/${packId}/thumb.webp`, size: 12000 }, dbIndex);
  assert.equal(thumb.objectClass, "pack_thumb");
  assert.equal(thumb.reconciliationCategory, "active_store_asset");

  const usedLook = classifyR2Object({ key: "looks/secret-uid-42/look-1/sheet.webp", size: 50000 }, dbIndex);
  assert.equal(usedLook.objectClass, "look_sheet");
  assert.equal(usedLook.reconciliationCategory, "referenced_ref");

  const unusedLook = classifyR2Object({ key: "looks/secret-uid-42/look-2/sheet.webp", size: 50000 }, dbIndex);
  assert.equal(unusedLook.objectClass, "look_sheet");
  assert.equal(unusedLook.reconciliationCategory, "orphan_ref");

  const redacted = redactR2Key("looks/secret-uid-42/look-2/sheet.webp");
  assert.equal(redacted.includes("secret-uid-42"), false);
  assert.match(redacted, /^looks\/user_[0-9a-f]{8}\/look-2\/sheet\.webp$/);
});
