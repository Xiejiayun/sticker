import * as captions from "../src/config/captions.mjs";
import * as fonts from "../src/config/fonts.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { createCopy } from "../src/i18n/copy.ts";
import { loadMessages } from "../src/i18n/catalog.mjs";
import { checkExpectedUser, checkStudioMutation } from "../src/lib/studio-request.ts";
import { derivePackIdFromRequest, UUID_RE } from "../src/lib/pack-request-id.ts";
import * as packErrors from "../src/lib/pack-errors.ts";
import { imageUrl, ownedReference } from "../src/lib/storage/media.ts";
import { STYLE_PRESETS, getStylePresetById } from "../src/config/styles.ts";
import {
  CUSTOM_THEME_ID,
  THEME_PACKS,
  getThemePackById,
  isCustomThemeId,
  resolveSlotsForGeneration,
} from "../src/config/themes.ts";

const require = createRequire(import.meta.url);
const ORIGIN = "https://sticker.example";
const SHA256_A = "a".repeat(64);
const SHA256_B = "0123456789abcdef".repeat(4);

function loadModule(relPath, mocks) {
  const source = fs.readFileSync(new URL(`../${relPath}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])(
    (id) => {
      if (id in mocks) return mocks[id];
      if (id.startsWith("@/")) throw new Error(`Unmocked import ${id} in ${relPath}`);
      return require(id);
    },
    mod,
    mod.exports
  );
  return mod.exports;
}

function createPresignFixture(options = {}) {
  const existingKeys = new Set(options.existingKeys ?? []);
  const presignCalls = [];
  const mod = loadModule("src/app/api/uploads/presign/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    zod: require("zod"),
    "@/lib/auth": {
      getServerSession: async () => (options.anonymous ? null : { user: { id: "user-a" } }),
    },
    "@/lib/studio-request": { checkStudioMutation },
    "@/lib/r2": {
      isR2Configured: () => options.r2Configured ?? true,
      buildObjectUrl: (key) => imageUrl(key, ORIGIN),
      referenceExists: async (urlOrKey) => {
        const key = urlOrKey.startsWith(ORIGIN)
          ? new URL(urlOrKey).pathname.replace(/^\/media\//, "")
          : urlOrKey;
        return existingKeys.has(key);
      },
      getObjectReadUrl: async (url) => `${url}?signature=signed-read`,
      createPresignedUploadUrl: async (params) => {
        presignCalls.push(params);
        const url = imageUrl(params.key, ORIGIN);
        return { url, uploadUrl: `${url}?signature=signed-put` };
      },
    },
  });
  return { POST: mod.POST, presignCalls, existingKeys };
}

test("POST /api/uploads/presign deduplicates by sha256 when object already exists and supports fileSize or size", async () => {
  const existingKey = `refs/user-a/${SHA256_A}.webp`;
  const { POST, presignCalls } = createPresignFixture({ existingKeys: [existingKey] });

  // 1. Existing sha256 object returns alreadyExists: true and skips creating a PUT URL.
  const hitRes = await POST(
    new Request(`${ORIGIN}/api/uploads/presign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/webp", fileSize: 12345, sha256: SHA256_A }),
    })
  );
  assert.equal(hitRes.status, 200);
  const hitBody = await hitRes.json();
  assert.equal(hitBody.mode, "r2");
  assert.equal(hitBody.alreadyExists, true);
  assert.equal(hitBody.uploadUrl, null);
  assert.equal(hitBody.method, "PUT");
  assert.deepEqual(hitBody.headers, {});
  assert.equal(hitBody.url, `${ORIGIN}/media/${existingKey}`);
  assert.equal(hitBody.objectUrl, `${ORIGIN}/media/${existingKey}`);
  assert.equal(hitBody.previewUrl, `${ORIGIN}/media/${existingKey}?signature=signed-read`);
  assert.equal(presignCalls.length, 0);

  // 2. Unseen sha256 object returns alreadyExists: false with deterministic key and PUT uploadUrl (accepting `size`).
  const missRes = await POST(
    new Request(`${ORIGIN}/api/uploads/presign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/webp", size: 54321, sha256: SHA256_B }),
    })
  );
  assert.equal(missRes.status, 200);
  const missBody = await missRes.json();
  assert.equal(missBody.alreadyExists, false);
  assert.equal(missBody.url, `${ORIGIN}/media/refs/user-a/${SHA256_B}.webp`);
  assert.equal(missBody.objectUrl, missBody.url);
  assert.equal(missBody.uploadUrl, `${missBody.url}?signature=signed-put`);
  assert.equal(missBody.method, "PUT");
  assert.deepEqual(missBody.headers, { "Content-Type": "image/webp" });
  assert.equal(presignCalls.length, 1);
  assert.equal(presignCalls[0].key, `refs/user-a/${SHA256_B}.webp`);
  assert.equal(presignCalls[0].fileSize, 54321);

  // 3. No sha256 preserves UUID behavior + alreadyExists: false.
  const uuidRes = await POST(
    new Request(`${ORIGIN}/api/uploads/presign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", fileSize: 2048 }),
    })
  );
  assert.equal(uuidRes.status, 200);
  const uuidBody = await uuidRes.json();
  assert.equal(uuidBody.alreadyExists, false);
  assert.match(uuidBody.url, /^https:\/\/sticker\.example\/media\/refs\/user-a\/[0-9a-f-]{36}\.jpg$/);

  // 4. Invalid sha256 (wrong length or uppercase) is rejected with 400.
  for (const badSha of ["not-a-hash", "A".repeat(64), "a".repeat(63)]) {
    const badRes = await POST(
      new Request(`${ORIGIN}/api/uploads/presign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/jpeg", fileSize: 1024, sha256: badSha }),
      })
    );
    assert.equal(badRes.status, 400, `Expected 400 for sha256=${badSha}`);
  }
});

test("GET /api/credits?summary=1 skips ledger query while preserving full default behavior", async () => {
  let balanceCalls = 0;
  let ledgerCalls = 0;
  const sampleLedger = [
    { id: "l-1", delta: 20, type: "SIGNUP_BONUS", note: "Welcome", createdAt: "2026-12-01T00:00:00Z" },
  ];

  const creditsRoute = loadModule("src/app/api/credits/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/config/pricing": { getGridCreditCost: (grid) => (grid === "4x4" ? 15 : 10) },
    "@/db": { creditLedger: {}, paymentOrders: {}, getDb: () => assert.fail("DB not queried without orderId") },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/credits": {
      getCreditSnapshot: async (userId, summary, orderId) => {
        assert.equal(userId, "user-a");
        assert.equal(orderId, undefined);
        balanceCalls++;
        if (!summary) ledgerCalls++;
        return { balance: 42, ledger: summary ? [] : sampleLedger };
      },
    },
    "@/lib/pack-request-id": { UUID_RE },
  });

  // summary=1 skips ledger query
  const sum1 = await creditsRoute.GET(new Request(`${ORIGIN}/api/credits?summary=1`));
  assert.equal(sum1.status, 200);
  const sum1Body = await sum1.json();
  assert.equal(sum1Body.userId, "user-a");
  assert.equal(sum1Body.balance, 42);
  assert.deepEqual(sum1Body.ledger, []);
  assert.deepEqual(sum1Body.gridCosts, { "3x3": 10, "4x4": 15 });
  assert.equal(balanceCalls, 1);
  assert.equal(ledgerCalls, 0);

  // summary=true also skips ledger query
  const sumTrue = await creditsRoute.GET(new Request(`${ORIGIN}/api/credits?summary=true`));
  assert.equal(sumTrue.status, 200);
  assert.deepEqual((await sumTrue.json()).ledger, []);
  assert.equal(ledgerCalls, 0);

  const malformed = await creditsRoute.GET(new Request(`${ORIGIN}/api/credits?summary=1&orderId=invalid`));
  assert.equal(malformed.status, 200);
  assert.equal((await malformed.json()).order, undefined);
  assert.equal(ledgerCalls, 0);

  // Default GET /api/credits still fetches full ledger
  const full = await creditsRoute.GET(new Request(`${ORIGIN}/api/credits`));
  assert.equal(full.status, 200);
  const fullBody = await full.json();
  assert.equal(fullBody.userId, "user-a");
  assert.equal(fullBody.balance, 42);
  assert.deepEqual(fullBody.ledger, sampleLedger);
  assert.equal(ledgerCalls, 1);
});

function createPacksPostFixture(generateGrid, options = {}) {
  const packsById = new Map();
  const state = {
    balance: options.balance ?? 100,
    uploadedKeys: [],
    deletedUrls: [],
    refunds: 0,
    seenGridReq: null,
  };

  let updateCalls = 0;
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (options.existingPack) return [options.existingPack];
            return Array.from(packsById.values()).slice(0, 1);
          },
        }),
      }),
    }),
    update: () => ({
      set: (values) => ({
        where: async () => {
          updateCalls++;
          if (options.failCompletedUpdate && values.status === "COMPLETED") {
            throw new Error("Simulated Neon write failure after R2 upload");
          }
          for (const pack of packsById.values()) {
            Object.assign(pack, values);
          }
        },
      }),
    }),
  };

  const packsList = loadModule("src/lib/packs-list.ts", {
    "@/config/styles": { STYLE_PRESETS, getStylePresetById },
    "@/config/themes": { CUSTOM_THEME_ID, THEME_PACKS },
    "@/lib/pack-request-id": { UUID_RE },
  });

  const route = loadModule("src/app/api/packs/route.ts", {
    "@/i18n/copy": { createCopy },
    "@/i18n/catalog.mjs": { loadMessages },
    "@/config/captions.mjs": captions,
    "@/config/fonts": fonts,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": {
      and: (...a) => a,
      desc: (v) => v,
      eq: (...a) => a,
      inArray: (...a) => a,
      ne: (...a) => a,
      or: (...a) => a,
      sql: (s, ...v) => ({ s, v }),
    },
    zod: require("zod"),
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/studio-request": { checkExpectedUser, checkStudioMutation },
    "@/lib/pack-errors": packErrors,
    "@/lib/pack-request-id": { derivePackIdFromRequest, UUID_RE },
    "@/lib/packs-list": packsList,
    "@/db": {
      getDb: () => db,
      stickerPacks: {
        id: "id",
        userId: "userId",
        status: "status",
        gridSize: "gridSize",
        styleId: "styleId",
        themeId: "themeId",
        captionMode: "captionMode",
        userPrompt: "userPrompt",
        slotsConfig: "slotsConfig",
        referenceImages: "referenceImages",
        creditsCost: "creditsCost",
        createdAt: "createdAt",
        masterImageUrl: "masterImageUrl",
        errorMessage: "errorMessage",
      },
    },
    "@/config/pricing": { getGridCreditCost: () => 10 },
    "@/config/styles": { getStylePresetById: () => ({ id: "chibi-handdrawn" }) },
    "@/config/themes": {
      getThemePackById,
      isCustomThemeId,
      resolveSlotsForGeneration,
    },
    "@/lib/credits": {
      isDeletedPack: async () => false,
      getCreditBalance: async () => state.balance,
      holdCreditsAndCreatePack: async (input) => {
        state.balance -= input.creditsCost;
        packsById.set(input.packId, {
          ...input,
          id: input.packId,
          status: "PENDING",
          masterImageUrl: null,
          errorMessage: null,
          createdAt: new Date("2026-12-07T00:00:00Z"),
        });
        return state.balance;
      },
      failPackAndRefundCredits: async (params) => {
        state.refunds++;
        state.balance += params.creditsCost;
        return { refunded: true, balance: state.balance };
      },
    },
    "@/lib/r2": {
      isR2Configured: () => true,
      isOwnedReferenceUrl: (url, userId) => ownedReference(url, userId, ORIGIN),
      referenceExists: async () => true,
      getReferenceImage: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
      uploadBufferToR2: async (params) => {
        state.uploadedKeys.push(params.key);
        return imageUrl(params.key, ORIGIN);
      },
      deleteR2Object: async (url) => {
        state.deletedUrls.push(url);
        if (options.failDeleteR2) throw new Error("Transient R2 delete failure");
      },
      getObjectReadUrl: async (url) => `${url}?signature=ok`,
    },
    "@/lib/prompt/enhancer": { enhanceSubjectDescription: async (v) => v },
    "@/lib/prompt/builder": { buildStickerGridPrompt: () => "prompt" },
    "@/lib/ai/factory": {
      getImageProvider: () => ({
        generateGrid: async (req) => {
          state.seenGridReq = req;
          return generateGrid(req);
        },
      }),
    },
  });

  return { POST: route.POST, state, getUpdateCalls: () => updateCalls };
}

test("POST /api/packs defaults to 2K (respects AI_IMAGE_RESOLUTION=4K), handles jpeg/webp extensions, and returns full PackDetail", async (t) => {
  const prevRes = process.env.AI_IMAGE_RESOLUTION;
  delete process.env.AI_IMAGE_RESOLUTION;
  t.after(() => {
    if (prevRes === undefined) delete process.env.AI_IMAGE_RESOLUTION;
    else process.env.AI_IMAGE_RESOLUTION = prevRes;
  });

  const refUrl = `${ORIGIN}/media/refs/user-a/${SHA256_A}.webp`;
  const { POST, state } = createPacksPostFixture(async () => ({
    imageBytes: new Uint8Array([1, 2, 3]),
    mimeType: "image/webp",
  }));

  const res = await POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "zh",
        userPrompt: "happy corgi",
        references: [{ url: refUrl, role: "pet", mimeType: "image/webp" }],
      }),
    })
  );
  assert.equal(res.status, 201);
  assert.equal(state.seenGridReq.resolution, "2K");
  assert.match(state.uploadedKeys[0], /\/master\.webp$/);

  const body = await res.json();
  assert.equal(body.status, "COMPLETED");
  assert.equal(body.remainingBalance, 90);
  assert.equal(body.pack.id, body.packId);
  assert.equal(body.pack.status, "COMPLETED");
  assert.equal(body.pack.gridSize, "3x3");
  assert.equal(body.pack.styleId, "chibi-handdrawn");
  assert.equal(body.pack.themeId, "daily-essentials");
  assert.equal(body.pack.userPrompt, "happy corgi");
  assert.equal(body.pack.errorMessage, null);
  assert.equal(Array.isArray(body.pack.slotsConfig), true);
  assert.equal(body.pack.slotsConfig.length, 9);
  assert.equal(typeof body.pack.createdAt, "string");
  assert.ok(!Number.isNaN(Date.parse(body.pack.createdAt)));
  assert.match(body.pack.masterImageUrl, /\/master\.webp\?signature=ok$/);
  assert.equal(body.pack.referenceImages.length, 1);
  assert.equal(body.pack.referenceImages[0].url, refUrl);
  assert.equal(body.pack.referenceImages[0].previewUrl, `${refUrl}?signature=ok`);

  // Explicit env override to 4K + JPEG mime handling
  process.env.AI_IMAGE_RESOLUTION = "4K";
  const fourK = createPacksPostFixture(async () => ({
    imageBytes: new Uint8Array([0xff, 0xd8, 0xff]),
    mimeType: "image/jpeg",
  }));
  const res4k = await fourK.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "zh",
        userPrompt: "happy corgi",
        references: [],
      }),
    })
  );
  assert.equal(res4k.status, 201);
  assert.equal(fourK.state.seenGridReq.resolution, "4K");
  assert.match(fourK.state.uploadedKeys[0], /\/master\.jpg$/);
});

test("POST /api/packs deletes orphaned master object from R2 when post-upload DB update fails (and still refunds even if cleanup throws)", async () => {
  // Case 1: DB update fails after upload -> master deleted from R2, credits refunded, 502 returned.
  const f1 = createPacksPostFixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" }),
    { failCompletedUpdate: true }
  );
  const res1 = await f1.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "zh",
        userPrompt: "orange cat",
        references: [],
      }),
    })
  );
  assert.equal(res1.status, 502);
  const body1 = await res1.json();
  assert.equal(body1.status, "FAILED");
  assert.equal(body1.remainingBalance, 100);
  assert.equal(f1.state.refunds, 1);
  assert.equal(f1.state.uploadedKeys.length, 1);
  assert.equal(f1.state.deletedUrls.length, 1);
  assert.equal(f1.state.deletedUrls[0], imageUrl(f1.state.uploadedKeys[0], ORIGIN));

  // Case 2: R2 cleanup itself throws -> error is caught so credit refund & FAILED response still complete.
  const f2 = createPacksPostFixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" }),
    { failCompletedUpdate: true, failDeleteR2: true }
  );
  const res2 = await f2.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "zh",
        userPrompt: "orange cat",
        references: [],
      }),
    })
  );
  assert.equal(res2.status, 502);
  const body2 = await res2.json();
  assert.equal(body2.status, "FAILED");
  assert.equal(body2.remainingBalance, 100);
  assert.equal(f2.state.refunds, 1);
  assert.equal(f2.state.deletedUrls.length, 1);
});
