import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../src/db/schema.ts";
import * as pricing from "../src/config/pricing.ts";
import * as accessControl from "../src/lib/access-control.ts";
import * as captions from "../src/config/captions.mjs";
import * as fonts from "../src/config/fonts.ts";
import * as styles from "../src/config/styles.ts";
import * as themes from "../src/config/themes.ts";
import * as packRequestId from "../src/lib/pack-request-id.ts";
import * as packErrors from "../src/lib/pack-errors.ts";
import * as media from "../src/lib/storage/media.ts";
import * as studioRequest from "../src/lib/studio-request.ts";
import { createCopy } from "../src/i18n/copy.ts";
import { loadMessages } from "../src/i18n/catalog.mjs";

const require = createRequire(import.meta.url);
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

const ORIGIN = "https://sticker.example";
const PREVIEW_ORIGIN = "https://preview-abc.sticker.workers.dev";
const SECRET = "test-secret-only-not-for-production-123456789";

function loadTs(relPath, mocks = {}) {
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

function setEnv(t, overrides) {
  for (const [key, value] of Object.entries(overrides)) {
    const prev = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    });
  }
}

test("POST /api/uploads/preview accepts up to 5 URLs including owned look sheets", async () => {
  const userId = "user-a";
  const refUrls = [1, 2, 3, 4].map(
    (i) => `${ORIGIN}/media/refs/${userId}/${String(i).repeat(64)}.webp`
  );
  const lookUrl = `${ORIGIN}/media/looks/${userId}/11111111-2222-4333-8444-555555555555/sheet.webp`;
  const otherUserRef = `${ORIGIN}/media/refs/user-b/${"9".repeat(64)}.webp`;
  const existing = new Set([...refUrls, lookUrl, otherUserRef]);

  const previewRoute = loadTs("src/app/api/uploads/preview/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    zod: require("zod"),
    "@/lib/auth": { getServerSession: async () => ({ user: { id: userId } }) },
    "@/lib/studio-request": studioRequest,
    "@/lib/r2": {
      isR2Configured: () => true,
      isOwnedReferenceUrl: (u, uid) => media.ownedReference(u, uid, ORIGIN),
      isOwnedLookSheetUrl: (u, uid) => media.ownedLookSheet(u, uid, ORIGIN),
      referenceExists: async (u) => existing.has(u),
      getObjectReadUrl: async (u) => `${u}?signature=preview-ok`,
    },
  });

  // 5 URLs (4 user refs + 1 locked anchor look sheet) succeed
  const okRes = await previewRoute.POST(
    new Request(`${ORIGIN}/api/uploads/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ urls: [...refUrls, lookUrl] }),
    })
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.items.length, 5);
  assert.equal(okJson.items[4].url, lookUrl);
  assert.equal(okJson.items[4].previewUrl, `${lookUrl}?signature=preview-ok`);

  // Another user's ref is filtered out cleanly
  const mixedRes = await previewRoute.POST(
    new Request(`${ORIGIN}/api/uploads/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ urls: [refUrls[0], otherUserRef] }),
    })
  );
  assert.equal(mixedRes.status, 200);
  const mixedJson = await mixedRes.json();
  assert.equal(mixedJson.items.length, 1);
  assert.equal(mixedJson.items[0].url, refUrls[0]);

  // 6 URLs still rejected with 400
  const tooManyRes = await previewRoute.POST(
    new Request(`${ORIGIN}/api/uploads/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        urls: [...refUrls, lookUrl, `${ORIGIN}/media/refs/${userId}/${"5".repeat(64)}.webp`],
      }),
    })
  );
  assert.equal(tooManyRes.status, 400);
});

test("checkStudioMutation and thumb origin check allow same-origin + configured origin while blocking cross-origin", async (t) => {
  setEnv(t, {
    BETTER_AUTH_URL: ORIGIN,
    NEXT_PUBLIC_APP_URL: ORIGIN,
  });

  // Same-origin on preview deployment URL is allowed even when BETTER_AUTH_URL differs
  const sameOriginPreview = new Request(`${PREVIEW_ORIGIN}/api/packs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: PREVIEW_ORIGIN },
    body: "{}",
  });
  assert.equal(studioRequest.checkStudioMutation(sameOriginPreview), null);

  // Configured BETTER_AUTH_URL origin is also allowed
  const configuredOriginReq = new Request(`${PREVIEW_ORIGIN}/api/packs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: "{}",
  });
  assert.equal(studioRequest.checkStudioMutation(configuredOriginReq), null);

  // Truly cross-origin request is rejected with 403 ORIGIN_MISMATCH
  const crossOriginReq = new Request(`${PREVIEW_ORIGIN}/api/packs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.invalid" },
    body: "{}",
  });
  const blocked = studioRequest.checkStudioMutation(crossOriginReq);
  assert.ok(blocked);
  assert.equal(blocked.status, 403);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.code, "ORIGIN_MISMATCH");

  // auth-client.ts defaults baseURL to "" in browser environments
  const authClientSrc = fs.readFileSync(
    new URL("../src/lib/auth-client.ts", import.meta.url),
    "utf8"
  );
  assert.match(authClientSrc, /typeof window !== "undefined" \? ""/);
});

function createPacksRouteFixture(generateGrid, options = {}) {
  const packsById = new Map(options.initialPacks ?? []);
  const state = {
    balance: options.balance ?? 100,
    holds: 0,
    refundCalls: 0,
    refundAttempts: 0,
    uploadedKeys: [],
    deletedUrls: [],
    deletedThumbs: [],
    cleanupOrder: [],
    seenGridReq: null,
    initialStatuses: [],
    headCalls: 0,
    getRefCalls: 0,
    getLookCalls: 0,
  };

  const extractPackId = (whereCond) => {
    const stack = Array.isArray(whereCond) ? [...whereCond] : [whereCond];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (node.field === "id") return node.value;
      if (Array.isArray(node.args)) stack.push(...node.args);
    }
    return null;
  };

  const extractInArrayStatuses = (whereCond) => {
    const stack = Array.isArray(whereCond) ? [...whereCond] : [whereCond];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (node.op === "inArray" && node.field === "status") return node.values;
      if (Array.isArray(node.args)) stack.push(...node.args);
    }
    return null;
  };

  const db = {
    select: () => ({
      from: () => ({
        where: (whereCond) => ({
          limit: async () => {
            const id = extractPackId(whereCond);
            if (options.readUnavailable && packsById.has(id)) throw new Error("Read unavailable");
            if (id && packsById.has(id)) return [packsById.get(id)];
            return [];
          },
        }),
      }),
    }),
    update: () => ({
      set: (values) => ({
        where: (whereCond) => {
          const execute = async () => {
            if (options.failCompletedUpdate && values.status === "COMPLETED") {
              throw options.failCompletedUpdate;
            }
            const id = extractPackId(whereCond);
            const allowedStatuses = extractInArrayStatuses(whereCond);
            const target = id ? packsById.get(id) : null;
            if (!target) return [];
            if (allowedStatuses && !allowedStatuses.includes(target.status)) {
              return [];
            }
            Object.assign(target, values);
            if (options.completionReply === "lost") throw new Error("Commit acknowledgement lost");
            if (options.completionReply === "replayed") return [];
            return [{ id: target.id }];
          };
          return {
            returning: () => execute(),
            then: (onFulfilled, onRejected) => execute().then(onFulfilled, onRejected),
          };
        },
      }),
    }),
  };

  const packsList = loadTs("src/lib/packs-list.ts", {
    "@/config/styles": styles,
    "@/config/themes": themes,
    "@/lib/pack-request-id": packRequestId,
  });

  const route = loadTs("src/app/api/packs/route.ts", {
    "@/i18n/copy": { createCopy },
    "@/i18n/catalog.mjs": { loadMessages },
    "@/config/captions.mjs": captions,
    "@/config/fonts": fonts,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": {
      and: (...args) => ({ op: "and", args }),
      desc: (v) => v,
      eq: (field, value) => ({ op: "eq", field, value }),
      inArray: (field, values) => ({ op: "inArray", field, values }),
      ne: (field, value) => ({ op: "ne", field, value }),
      or: (...args) => ({ op: "or", args }),
      sql: (strings, ...values) => ({ op: "sql", strings, values }),
    },
    zod: require("zod"),
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/pack-errors": packErrors,
    "@/lib/studio-request": studioRequest,
    "@/lib/pack-request-id": packRequestId,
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
    "@/config/styles": styles,
    "@/config/themes": themes,
    "@/lib/credits": {
      isDeletedPack: options.isDeletedPack ?? (async () => false),
      getCreditBalance: async () => state.balance,
      holdCreditsAndCreatePackWithRebate: options.holdWithRebate,
      holdCreditsAndCreatePack: async (input) => {
        if (options.failHold) throw options.failHold;
        if (options.insufficient) return null;
        state.holds++;
        state.initialStatuses.push(input.initialStatus ?? "PENDING");
        state.balance -= input.creditsCost;
        packsById.set(input.packId, {
          ...input,
          id: input.packId,
          status: input.initialStatus ?? "PENDING",
          masterImageUrl: null,
          errorMessage: null,
          createdAt: new Date(),
        });
        return state.balance;
      },
      failPackAndRefundCredits: async (params) => {
        state.refundAttempts++;
        if (options.failRefundAlways) {
          throw new Error("Simulated persistent Neon refund outage");
        }
        if (options.failRefundOnce && state.refundAttempts === 1) {
          throw new Error("Simulated transient Neon refund error");
        }
        state.refundCalls++;
        const target = packsById.get(params.packId);
        if (target && (target.status === "PENDING" || target.status === "PROCESSING")) {
          target.status = "FAILED";
          target.errorMessage = params.errorMessage;
          state.balance += params.creditsCost;
          return { refunded: true, balance: state.balance };
        }
        return { refunded: false, balance: state.balance };
      },
    },
    "@/lib/r2": {
      isR2Configured: () => true,
      isOwnedReferenceUrl: (url, uid) => media.ownedReference(url, uid, ORIGIN),
      isOwnedLookSheetUrl: (url, uid) => media.ownedLookSheet(url, uid, ORIGIN),
      referenceExists: async () => {
        state.headCalls++;
        return true;
      },
      getReferenceImage: async (url) => {
        state.getRefCalls++;
        if (options.missingRefUrls?.includes(url)) {
          throw new Error("Reference image is no longer available");
        }
        return new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" });
      },
      getLookSheetImage: async () => {
        state.getLookCalls++;
        return new Blob([new Uint8Array([4, 5, 6])], { type: "image/webp" });
      },
      uploadBufferToR2: async (params) => {
        state.uploadedKeys.push(params.key);
        return media.imageUrl(params.key, ORIGIN);
      },
      deleteR2Object: async (url) => {
        await Promise.resolve();
        state.deletedUrls.push(url);
        state.cleanupOrder.push("master");
      },
      deletePackThumb: async (userId, packId) => {
        state.deletedThumbs.push(`${userId}/${packId}`);
        state.cleanupOrder.push("thumb");
      },
      getObjectReadUrl: async (url) => {
        if (options.failSigningAfterUpload && url.includes("/master.")) {
          throw new Error("Signing failed");
        }
        return `${url}?signature=ok`;
      },
    },
    "@/lib/prompt/enhancer": { enhanceSubjectDescription: async (v) => v },
    "@/lib/prompt/builder": { buildStickerGridPrompt: () => "prompt" },
    "@/lib/ai/factory": {
      getImageProvider: () => ({
        generateGrid: async (req) => {
          state.seenGridReq = req;
          return generateGrid(req, packsById);
        },
      }),
    },
  });

  return { POST: route.POST, state, packsById };
}

test("POST /api/packs rejects stale net quotes before billing and recovers already accepted requests first", async () => {
  const clientRequestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const rebateLookId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1";
  const rebateChecks = [];
  let generations = 0;
  const fixture = createPacksRouteFixture(async () => {
    generations++;
    return { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" };
  }, {
    holdWithRebate: async (input) => {
      rebateChecks.push([input.creditsCost, input.expectedCreditCost, input.rebateLookId]);
      return { priceChanged: true, creditsCost: 7, rebateAmount: 3 };
    },
  });
  const submit = (expectedCreditCost, extra = {}) => fixture.POST(new Request(`${ORIGIN}/api/packs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      clientRequestId, gridSize: "3x3", styleId: "chibi-handdrawn", themeId: "daily-essentials",
      captionMode: "en", userPrompt: "cat", expectedCreditCost, ...extra,
    }),
  }));

  for (const invalid of [0, 10.5, "10", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await submit(invalid)).status, 400);
  }
  for (const [quote, extra, cost, rebate] of [[8, {}, 10, 0], [12, {}, 10, 0], [8, { rebateLookId }, 7, 3]]) {
    const response = await submit(quote, extra);
    assert.equal(response.status, 409);
    const changed = await response.json();
    assert.equal(changed.code, "CREDIT_COST_CHANGED");
    assert.equal(changed.creditCost, cost);
    assert.equal(changed.baseCreditCost, 10);
    assert.equal(changed.rebateAmount, rebate);
    assert.equal(changed.pack, undefined);
  }
  assert.deepEqual(rebateChecks, [[10, 8, rebateLookId]]);
  assert.equal(fixture.state.balance, 100);
  assert.equal(fixture.state.holds, 0);
  assert.equal(fixture.packsById.size, 0);
  assert.equal(generations, 0);

  const accepted = await submit(10);
  assert.equal(accepted.status, 201);
  const duplicate = await submit(8);
  assert.equal(duplicate.status, 200);
  const recovered = await duplicate.json();
  assert.equal(recovered.deduplicated, true);
  assert.equal(recovered.pack.id, (await accepted.json()).pack.id);
  assert.equal(fixture.state.balance, 90);
  assert.equal(fixture.state.holds, 1);
  assert.equal(generations, 1);
});

test("POST /api/packs self-heals stale PROCESSING packs on clientRequestId dedup and returns existingPack before missing-ref failure", async () => {
  const clientRequestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const packId = await packRequestId.derivePackIdFromRequest("user-a", clientRequestId);
  const deletedRefUrl = `${ORIGIN}/media/refs/user-a/${"a".repeat(64)}.webp`;

  // 1. Existing stale PROCESSING pack (>6m old) self-heals & refunds even when ref was deleted
  const stalePack = {
    id: packId,
    userId: "user-a",
    status: "PROCESSING",
    gridSize: "3x3",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    captionMode: "en",
    userPrompt: "orange cat",
    slotsConfig: [],
    referenceImages: [],
    masterImageUrl: null,
    errorMessage: null,
    creditsCost: 10,
    createdAt: new Date(Date.now() - 7 * 60 * 1000),
  };

  const fx = createPacksRouteFixture(
    async () => assert.fail("AI must not run for deduplicated pack"),
    {
      balance: 90,
      initialPacks: [[packId, stalePack]],
      missingRefUrls: [deletedRefUrl],
    }
  );

  const res = await fx.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        clientRequestId,
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "en",
        userPrompt: "orange cat",
        references: [{ url: deletedRefUrl, role: "character", mimeType: "image/webp" }],
      }),
    })
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.deduplicated, true);
  assert.equal(body.status, "FAILED");
  assert.equal(body.pack.status, "FAILED");
  assert.match(body.error, /timed out and credits were refunded/i);
  assert.equal(body.remainingBalance, 100);
  assert.equal(fx.state.refundCalls, 1);
  assert.equal(fx.state.holds, 0);
});

test("POST identifies a deleted pack on replay even after a price change or reference cleanup", async () => {
  const clientRequestId = crypto.randomUUID();
  const packId = await packRequestId.derivePackIdFromRequest("user-a", clientRequestId);
  const url = `${ORIGIN}/media/refs/user-a/${"b".repeat(64)}.webp`;
  for (const [options, extra] of [
    [{ failHold: new Error("Duplicate hold") }, {}],
    [{ insufficient: true }, {}],
    [{}, { expectedCreditCost: 8 }],
    [{ missingRefUrls: [url] }, { references: [{ url, role: "pet", mimeType: "image/webp" }] }],
    [{ holdWithRebate: async () => ({ priceChanged: true, creditsCost: 10, rebateAmount: 0 }) },
      { rebateLookId: crypto.randomUUID(), expectedCreditCost: 7 }],
  ]) {
    const fx = createPacksRouteFixture(() => assert.fail("must not regenerate a deleted pack"), {
      ...options,
      isDeletedPack: async (user, id) => user === "user-a" && id === packId,
    });
    const response = await fx.POST(new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        clientRequestId, gridSize: "3x3", styleId: "chibi-handdrawn", themeId: "daily-essentials",
        captionMode: "en", userPrompt: "cat", ...extra,
      }),
    }));
    assert.equal(response.status, 410);
    assert.deepEqual(await response.json(), { error: "Sticker pack deleted", code: "PACK_DELETED", packId });
    assert.equal(fx.state.holds, 0);
    assert.equal(fx.state.balance, 100);
    assert.equal(fx.state.refundCalls, 0);
  }
});

test("pack database failures keep query text and parameters out of receipts, history and logs", async t => {
  const marker = "local-input-marker";
  const failure = Object.assign(new Error(`Failed query: update sticker_packs params: ${marker}`), {
    query: "update sticker_packs", params: [marker],
  });
  const logs = [];
  for (const level of ["warn", "error"]) {
    t.mock.method(console, level, (...args) => logs.push(String(args), JSON.stringify(args)));
  }
  const submit = POST => POST(new Request(`${ORIGIN}/api/packs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      clientRequestId: "12345678-1234-4234-8234-123456789abc",
      gridSize: "3x3", styleId: "chibi-handdrawn", themeId: "daily-essentials",
      captionMode: "en", userPrompt: "cat",
    }),
  }));
  const generate = async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" });
  const failedHold = createPacksRouteFixture(generate, { failHold: failure });
  assert.equal((await submit(failedHold.POST)).status, 500);
  assert.equal(failedHold.state.holds, 0);

  const { POST, state, packsById } = createPacksRouteFixture(generate, { failCompletedUpdate: failure });
  const result = await submit(POST);
  const body = await result.json();
  assert.equal(result.status, 502);
  assert.equal(body.code, "GENERATION_FAILED");
  assert.equal(body.remainingBalance, 100);
  assert.equal(body.error, "Could not confirm whether the sticker pack was saved.");
  assert.equal(body.pack.errorMessage, body.error);
  assert.equal(packsById.get(body.packId).errorMessage, body.error);
  const replay = await (await submit(POST)).json();
  assert.equal(replay.pack.errorMessage, body.error);
  const stored = packsById.get(body.packId);
  stored.errorMessage = failure.message;
  const legacyReplay = await (await submit(POST)).json();
  assert.equal(legacyReplay.error, body.error);
  assert.equal(legacyReplay.pack.errorMessage, body.error);
  assert.equal(stored.errorMessage, failure.message);
  assert.equal(state.refundCalls, 1);
  assert.equal(state.holds, 1);

  const task = async () => { throw failure; };
  assert.equal(await studioRequest.runWithWaitUntil(task, "fixture:refund"), null);
  assert.match(logs.join(" "), /fixture:refund/);
  assert.doesNotMatch(JSON.stringify([body, replay, logs]), /local-input-marker|update sticker_packs|Failed query/);
});

for (const completionReply of ["lost", "replayed"]) {
  test(`POST /api/packs protects the paid sheet when the completion reply is ${completionReply}`, async () => {
    for (const readUnavailable of [false, true]) {
      const options = { completionReply, readUnavailable, failRefundAlways: readUnavailable };
      const { POST, state, packsById } = createPacksRouteFixture(
        async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" }),
        options
      );
      const clientRequestId = "12345678-1234-4234-8234-123456789abc";
      const submit = () => POST(new Request(`${ORIGIN}/api/packs`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          clientRequestId, gridSize: "3x3", styleId: "chibi-handdrawn",
          themeId: "daily-essentials", captionMode: "en", userPrompt: "cat",
        }),
      }));
      const response = await submit();
      const receipt = await response.json();
      const pack = packsById.get(receipt.packId);
      assert.equal(pack.status, "COMPLETED");
      assert.deepEqual(state.cleanupOrder, []);
      if (readUnavailable) {
        assert.equal(receipt.refundPending, true);
        assert.equal(receipt.pack, undefined);
      } else {
        assert.equal(response.status, 200);
        assert.equal(receipt.pack.status, "COMPLETED");
        assert.equal(receipt.remainingBalance, 90);
      }
      options.readUnavailable = false;
      const recovered = await (await submit()).json();
      assert.equal(recovered.pack.id, pack.id);
      assert.equal(recovered.pack.status, "COMPLETED");
      assert.equal(recovered.pack.masterImageUrl.split("?")[0], pack.masterImageUrl);
      assert.equal(state.holds, 1);
      assert.equal(state.balance, 90);
      assert.equal(state.uploadedKeys.length, 1);
      assert.deepEqual(state.cleanupOrder, []);
    }
  });
}

test("POST /api/packs guards COMPLETED against already-FAILED race, cleans up orphan master, and never deletes master after COMPLETED", async () => {
  // Case 1: While AI runs, pack transitions to FAILED (e.g. stale reaper / admin refund).
  // Late completion must NOT overwrite FAILED to COMPLETED and must delete the newly uploaded R2 master.
  const raceFx = createPacksRouteFixture(async (_req, packsById) => {
    for (const pack of packsById.values()) {
      pack.status = "FAILED";
      pack.errorMessage = "Timed out and refunded";
    }
    return { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" };
  });

  const raceRes = await raceFx.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "en",
        userPrompt: "orange cat",
        references: [],
      }),
    })
  );
  assert.equal(raceRes.status, 409);
  const raceBody = await raceRes.json();
  assert.equal(raceBody.status, "FAILED");
  assert.equal(raceFx.state.initialStatuses[0], "PROCESSING");
  assert.equal(raceFx.state.uploadedKeys.length, 1);
  assert.equal(raceFx.state.deletedUrls.length, 1);
  assert.equal(raceFx.state.deletedThumbs.length, 1);
  assert.deepEqual(raceFx.state.cleanupOrder, ["master", "thumb"]);

  // Case 2: Signing runs BEFORE COMPLETED update; if signing fails, master is cleaned up & refunded.
  const signFailFx = createPacksRouteFixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" }),
    { failSigningAfterUpload: true }
  );
  const signFailRes = await signFailFx.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "en",
        userPrompt: "orange cat",
        references: [],
      }),
    })
  );
  assert.equal(signFailRes.status, 502);
  assert.equal(signFailFx.state.deletedUrls.length, 1);
  assert.deepEqual(signFailFx.state.cleanupOrder, ["master", "thumb"]);
  assert.equal(signFailFx.state.refundCalls, 1);

  // Case 3: If an error happens AFTER COMPLETED was persisted (e.g. post-commit side effect),
  // the uploaded master must NOT be deleted from R2.
  const originalInfo = console.info;
  const postCommitFx = createPacksRouteFixture(async () => ({
    imageBytes: new Uint8Array([1, 2, 3]),
    mimeType: "image/webp",
  }));
  console.info = () => {
    throw new Error("Simulated post-commit logger failure");
  };
  try {
    const postCommitRes = await postCommitFx.POST(
      new Request(`${ORIGIN}/api/packs`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          gridSize: "3x3",
          styleId: "chibi-handdrawn",
          themeId: "daily-essentials",
          captionMode: "en",
          userPrompt: "orange cat",
          references: [],
        }),
      })
    );
    assert.equal(postCommitRes.status, 502);
    assert.equal(
      postCommitFx.state.deletedUrls.length,
      0,
      "R2 master must NEVER be deleted once COMPLETED is committed"
    );
  } finally {
    console.info = originalInfo;
  }
});

test("POST /api/packs retries transient refund failures, never crashes if refund fails persistently, and maps structured error codes", async () => {
  // 1. UPSTREAM_TIMEOUT -> 504 + retries transient DB refund failure once
  const timeoutFx = createPacksRouteFixture(
    async () => {
      throw Object.assign(new Error("Request timed out"), {
        code: "UPSTREAM_TIMEOUT",
        userMessage: "Image generation timed out while waiting for the AI service.",
      });
    },
    { failRefundOnce: true }
  );
  const timeoutRes = await timeoutFx.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "en",
        userPrompt: "orange cat",
        references: [],
      }),
    })
  );
  assert.equal(timeoutRes.status, 504);
  const timeoutJson = await timeoutRes.json();
  assert.equal(timeoutJson.code, "UPSTREAM_TIMEOUT");
  assert.equal(timeoutJson.remainingBalance, 100);
  assert.equal(timeoutJson.pack.status, "FAILED");
  assert.ok(!timeoutJson.refundPending);
  assert.equal(timeoutFx.state.refundAttempts, 2);
  assert.equal(timeoutFx.state.refundCalls, 1);

  // 2. UPSTREAM_CONTENT_POLICY -> 422 even if refund DB throws persistently (must still return structured JSON!)
  const policyFx = createPacksRouteFixture(
    async () => {
      throw Object.assign(new Error("<!DOCTYPE html><html><title>Blocked</title></html>"), {
        code: "UPSTREAM_CONTENT_POLICY",
        userMessage: "The request was blocked by the AI safety filter.",
      });
    },
    { failRefundAlways: true }
  );
  const policyRes = await policyFx.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "en",
        userPrompt: "orange cat",
        references: [],
      }),
    })
  );
  assert.equal(policyRes.status, 422);
  const policyJson = await policyRes.json();
  assert.equal(policyJson.code, "UPSTREAM_CONTENT_POLICY");
  assert.equal(policyJson.status, "FAILED");
  assert.equal(policyJson.error, "The request was blocked by the AI safety filter.");
  assert.equal(policyFx.state.refundAttempts, 2);
  assert.equal(policyJson.refundPending, true);
  assert.equal(policyJson.pack, undefined);
  assert.equal(policyJson.remainingBalance, undefined);
  assert.ok(policyJson.packId);
});

test("POST /api/packs accepts looks/* URL for character_anchor and reads references without R2 head double-read", async () => {
  const lookUrl = `${ORIGIN}/media/looks/user-a/11111111-2222-4333-8444-555555555555/sheet.webp`;
  const refUrl = `${ORIGIN}/media/refs/user-a/${"b".repeat(64)}.webp`;
  const fx = createPacksRouteFixture(async () => ({
    imageBytes: new Uint8Array([1, 2, 3]),
    mimeType: "image/webp",
  }));

  const res = await fx.POST(
    new Request(`${ORIGIN}/api/packs`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "chibi-handdrawn",
        themeId: "daily-essentials",
        captionMode: "en",
        userPrompt: "orange cat",
        references: [
          { url: lookUrl, role: "character_anchor", mimeType: "image/webp" },
          { url: refUrl, role: "pet", mimeType: "image/webp" },
        ],
      }),
    })
  );
  assert.equal(res.status, 201);
  assert.equal(fx.state.headCalls, 0, "Must not perform redundant R2 head() before get()");
  assert.equal(fx.state.getLookCalls, 1);
  assert.equal(fx.state.getRefCalls, 1);
  assert.equal(fx.state.seenGridReq.referenceImages.length, 2);
  assert.equal(fx.state.seenGridReq.referenceImages[0].role, "character_anchor");
});

test("GET only confirms a deleted pack when the same owner has a HOLD without a pack", async t => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`
    insert into "user" (id, name, email)
    values ('a', 'Author', 'a@example.invalid'), ('b', 'Other', 'b@example.invalid');
  `);
  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const credits = loadTs("src/lib/credits.ts", {
    "@/db": db, "@/config/pricing": pricing, "@/lib/access-control": accessControl,
  });
  let owner = "a";
  const route = loadTs("src/app/api/packs/[id]/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: owner } }) },
    "@/db": db, "@/lib/credits": credits, "@/lib/r2": {},
    "@/lib/pack-errors": packErrors, "@/lib/pack-request-id": packRequestId,
  });
  const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const read = () => route.GET(new Request(`${ORIGIN}/api/packs/${id.toUpperCase()}`), {
    params: Promise.resolve({ id: id.toUpperCase() }),
  });
  assert.equal((await read()).status, 404);
  await pg.query(`insert into credit_ledger (user_id, delta, type, ref_id)
    values ('b', -10, 'HOLD', $1), ('a', 10, 'REFUND', $1), ('a', -4, 'HOLD', $2)`, [id, "look:" + id]);
  assert.equal((await read()).status, 404);
  await pg.query(`insert into sticker_packs (id, user_id, status, style_id, theme_id, slots_config, credits_cost)
    values ($1, 'a', 'PROCESSING', 'chibi-handdrawn', 'daily-essentials', '[]', 10)`, [id]);
  await pg.query("insert into credit_ledger (user_id, delta, type, ref_id) values ('a', -10, 'HOLD', $1)", [id]);
  // A delayed insert may have committed between the initial miss and the ledger check.
  assert.equal(await credits.isDeletedPack(owner, id), false);
  assert.equal((await read()).status, 200);
  await pg.query("delete from sticker_packs where id = $1", [id]);
  const removed = await read();
  assert.equal(removed.status, 410);
  assert.deepEqual(await removed.json(), { error: "Sticker pack deleted", code: "PACK_DELETED", packId: id });
  owner = "b";
  await pg.query("delete from credit_ledger where user_id = 'b'");
  assert.equal((await read()).status, 404);
});

test("GET /api/packs/[id] self-heals stale PROCESSING packs (>6m) and DELETE filters shared refs in SQL", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`
    insert into "user" (id, name, email) values ('user-a', 'User A', 'a@example.invalid');
    insert into credit_wallets (user_id, balance, signup_bonus_claimed) values ('user-a', 90, true);
  `);

  const staleId = "11111111-2222-4333-8444-555555555551";
  const sharedPackId = "11111111-2222-4333-8444-555555555552";
  const delPackId = "11111111-2222-4333-8444-555555555553";
  const sharedRef = `${ORIGIN}/media/refs/user-a/${"c".repeat(64)}.webp`;
  const exclusiveRef = `${ORIGIN}/media/refs/user-a/${"d".repeat(64)}.webp`;

  await pg.exec(`
    insert into sticker_packs (id, user_id, status, grid_size, style_id, theme_id, caption_mode, user_prompt, slots_config, reference_keys, master_image_key, credits_cost, created_at)
    values
      ('${staleId}', 'user-a', 'PROCESSING', '3x3', 'chibi-handdrawn', 'daily-essentials', 'en', 'cat', '[]'::jsonb, '[]'::jsonb, null, 10, now() - interval '8 minutes'),
      ('${sharedPackId}', 'user-a', 'COMPLETED', '3x3', 'chibi-handdrawn', 'daily-essentials', 'en', 'cat', '[]'::jsonb, '${JSON.stringify([{ url: sharedRef, role: "pet", mimeType: "image/webp" }])}'::jsonb, '${ORIGIN}/media/packs/user-a/${sharedPackId}/master.webp', 10, now() - interval '1 hour'),
      ('${delPackId}', 'user-a', 'COMPLETED', '3x3', 'chibi-handdrawn', 'daily-essentials', 'en', 'cat', '[]'::jsonb, '${JSON.stringify([{ url: sharedRef, role: "pet", mimeType: "image/webp" }, { url: exclusiveRef, role: "prop", mimeType: "image/webp" }])}'::jsonb, '${ORIGIN}/media/packs/user-a/${delPackId}/master.webp', 10, now() - interval '30 minutes');
  `);

  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const credits = loadTs("src/lib/credits.ts", {
    "@/db": db,
    "@/config/pricing": pricing,
    "@/lib/access-control": accessControl,
  });

  const deletedObjects = [];
  const route = loadTs("src/app/api/packs/[id]/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/db": db,
    "@/lib/pack-errors": packErrors,
    "@/lib/pack-request-id": packRequestId,
    "@/lib/credits": credits,
    "@/lib/studio-request": studioRequest,
    "@/lib/r2": {
      isR2Configured: () => true,
      isOwnedReferenceUrl: (u, uid) => media.ownedReference(u, uid, ORIGIN),
      getObjectReadUrl: async (u) => `${u}?signature=ok`,
      deleteR2Object: async (u) => deletedObjects.push(u),
      deletePackStoreAssets: async () => {},
      deletePackThumb: async () => {},
    },
  });

  // 1. Stale PROCESSING pack automatically fails & refunds on GET
  const getRes = await route.GET(
    new Request(`${ORIGIN}/api/packs/${staleId}`),
    { params: Promise.resolve({ id: staleId }) }
  );
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.pack.status, "FAILED");
  assert.match(getBody.pack.errorMessage, /timed out and credits were refunded/i);
  assert.equal(await credits.getCreditBalance("user-a"), 100);

  // 2. DELETE removes exclusiveRef while keeping sharedRef using SQL jsonb check
  const delRes = await route.DELETE(
    new Request(`${ORIGIN}/api/packs/${delPackId}`, { method: "DELETE" }),
    { params: Promise.resolve({ id: delPackId }) }
  );
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.retainedSharedReferences, 1);
  assert.equal(deletedObjects.includes(exclusiveRef), true);
  assert.equal(deletedObjects.includes(sharedRef), false);
});

test("credits.ts skips ensureWalletWithSignupBonus roundtrip on warm wallet hot path and supports initialStatus='PROCESSING'", async (t) => {
  setEnv(t, { CREDITS_SIGNUP_BONUS: "20", CREDITS_VIP_EMAILS: "" });
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`
    insert into "user" (id, name, email) values ('hot-user', 'Hot User', 'hot@example.invalid');
    insert into credit_wallets (user_id, balance, signup_bonus_claimed) values ('hot-user', 50, true);
  `);

  const drizzleDb = drizzle(pg, { schema });
  let selectCalls = 0;
  let executeCalls = 0;
  const countedDb = new Proxy(drizzleDb, {
    get(target, prop, receiver) {
      if (prop === "select") {
        return (...args) => {
          selectCalls++;
          return target.select(...args);
        };
      }
      if (prop === "execute") {
        return (...args) => {
          executeCalls++;
          return target.execute(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const credits = loadTs("src/lib/credits.ts", {
    "@/db": { ...schema, getDb: () => countedDb },
    "@/config/pricing": pricing,
    "@/lib/access-control": accessControl,
  });

  const packId = "55555555-6666-4777-8888-999999999999";
  const bal = await credits.holdCreditsAndCreatePack({
    packId,
    userId: "hot-user",
    gridSize: "3x3",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    captionMode: "en",
    userPrompt: "cat",
    slotsConfig: [],
    referenceImages: [],
    creditsCost: 10,
    holdNote: "Generate 3x3 pack",
    initialStatus: "PROCESSING",
  });
  assert.equal(bal, 40);
  assert.equal(selectCalls, 0, "Hot path must NOT run ensureWalletWithSignupBonus SELECT");
  assert.equal(executeCalls, 1, "Single SQL roundtrip for credit hold + PROCESSING pack insert");
  assert.equal(
    (await pg.query(`select status from sticker_packs where id = '${packId}'`)).rows[0].status,
    "PROCESSING"
  );

  // Refund hot path also runs in 1 execute with 0 ensureWallet SELECTs
  selectCalls = 0;
  executeCalls = 0;
  const refunded = await credits.failPackAndRefundCredits({
    packId,
    userId: "hot-user",
    creditsCost: 10,
    errorMessage: "Timeout",
    refundNote: "Auto refund",
  });
  assert.deepEqual(refunded, { refunded: true, balance: 50 });
  assert.equal(selectCalls, 0);
  assert.equal(executeCalls, 1);
});

test("r2.ts uploadPackStoreAsset preserves existing asset on PUT failure and uploadBufferToR2 skips orphan thumb on master PUT failure", async () => {
  const objects = new Map([
    ["packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover.png", new Uint8Array([1, 2, 3])],
  ]);
  let failPut = true;
  let thumbAttempts = 0;
  const waitUntilTasks = [];
  const master = { key: "packs/user-a/11111111-2222-4333-8444-555555555555/master.png", version: "original" };

  const env = {
    STICKER_IMAGES: {
      async head(key) { return key === master.key ? master : null; },
      async put(key, body) {
        if (failPut && (key.includes("/assets/") || key.includes("/master."))) {
          throw new Error("Simulated R2 PUT failure");
        }
        objects.set(key, new Uint8Array(body));
        return { key };
      },
      async list({ prefix }) {
        return {
          objects: Array.from(objects.keys())
            .filter((k) => k.startsWith(prefix))
            .map((key) => ({ key })),
          truncated: false,
        };
      },
      async delete(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) objects.delete(k);
      },
    },
    IMAGES: {
      input() {
        return {
          transform() {
            return this;
          },
          async output() {
            thumbAttempts++;
            return {
              response: () =>
                new Response(
                  new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
                  { status: 200 }
                ),
            };
          },
        };
      },
    },
    R2_SIGNING_SECRET: SECRET,
    NEXT_PUBLIC_APP_URL: ORIGIN,
  };

  const r2 = loadTs("src/lib/r2.ts", {
    "@opennextjs/cloudflare": {
      getCloudflareContext: () => ({
        env,
        ctx: { waitUntil: (p) => waitUntilTasks.push(p) },
      }),
    },
    "./storage/media": media,
  });

  // 1. uploadPackStoreAsset fails on PUT -> old cover.png MUST remain intact
  const clientRequestId = crypto.randomUUID();
  const previousKeys = await r2.listPriorStoreAssetKeys("user-a", "11111111-2222-4333-8444-555555555555", "cover");
  assert.deepEqual(previousKeys, ["packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover.png"]);
  await assert.rejects(() =>
    r2.uploadPackStoreAsset({
      clientRequestId, previousKeys, master,
      userId: "user-a",
      packId: "11111111-2222-4333-8444-555555555555",
      kind: "cover",
      body: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
      contentType: "image/webp",
    })
  );
  assert.equal(
    objects.has("packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover.png"),
    true,
    "Old cover.png must survive a failed PUT"
  );

  // 2. When PUT succeeds with new extension (.webp), old cover.png is deleted afterwards
  failPut = false;
  await r2.uploadPackStoreAsset({
    clientRequestId, previousKeys, master,
    userId: "user-a",
    packId: "11111111-2222-4333-8444-555555555555",
    kind: "cover",
    body: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    contentType: "image/webp",
  });
  assert.equal(
    objects.has(`packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover-${clientRequestId}.webp`),
    true
  );
  assert.equal(
    objects.has("packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover.png"),
    false
  );

  // 3. uploadBufferToR2 failing on master PUT must NEVER invoke IMAGES thumbnail generation or write orphan thumb
  failPut = true;
  thumbAttempts = 0;
  await assert.rejects(() =>
    r2.uploadBufferToR2({
      key: "packs/user-a/11111111-2222-4333-8444-555555555555/master.webp",
      body: new Uint8Array([1, 2, 3, 4]),
      contentType: "image/webp",
    })
  );
  assert.equal(thumbAttempts, 0);
  assert.equal(waitUntilTasks.length, 0);
  assert.equal(
    objects.has("packs/user-a/11111111-2222-4333-8444-555555555555/thumb.webp"),
    false
  );
});
