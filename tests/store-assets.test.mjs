import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as matte from '../src/lib/slicer/matte.ts';
import * as order from '../src/lib/slicer/order.ts';
import * as direction from '../src/lib/slicer/text-direction.ts';
import { DEFAULT_STYLE_ID, STYLE_PRESETS, getStylePresetById } from "../src/config/styles.ts";
import { THEME_PACKS, getThemePackById } from "../src/config/themes.ts";
import * as studioRequest from "../src/lib/studio-request.ts";
import { UUID_RE } from "../src/lib/pack-request-id.ts";
import * as media from "../src/lib/storage/media.ts";
import { MockImageProvider } from "../src/lib/ai/mock-provider.ts";
import { evaluatePlatformChecklist } from "../src/lib/slicer/platform-specs.ts";
const { imageUrl, ownedPackMaster, validObjectKey } = media;

const require = createRequire(import.meta.url);

function loadModule(relPath, deps) {
  const source = fs.readFileSync(new URL(relPath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(
    (id) => {
      assert.ok(id in deps, `Unexpected dependency in ${relPath}: ${id}`);
      return deps[id];
    },
    mod,
    mod.exports
  );
  return mod.exports;
}

const { buildStoreAssetPrompt } = loadModule("../src/lib/prompt/asset-builder.ts", {
  "@/config/styles": { DEFAULT_STYLE_ID, STYLE_PRESETS, getStylePresetById },
  "@/config/themes": { THEME_PACKS, getThemePackById },
});

const { OpenAIRelayImageProvider, clearRelayCapabilityCache } = loadModule(
  "../src/lib/ai/openai-relay.ts",
  {
    "node:buffer": { Buffer },
    "../storage/media": media,
  }
);

const { getExportPresetDimensions } = loadModule("../src/lib/slicer/sticker-processor.ts", {
  jszip: require("jszip"),
  "./grid": {},
  './matte': matte,
  './order': order,
  './text-direction': direction,
});

const VALID_UUID = "aa11bb22-2222-4333-8444-555555555555";
const ORIGIN = "https://sticker.example";
const MASTER_URL = imageUrl(`packs/user-a/${VALID_UUID}/master.png`, ORIGIN);

test("media key validation supports store assets and restricts pack master ownership", () => {
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/cover.png`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/banner.webp`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/icon.svg`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/cover.jpg`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/reward_guide.png`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/reward_guide.webp`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/reward_thanks.jpg`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/reward_thanks.svg`), true);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/logo.png`), false);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/cover.gif`), false);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/reward_guide.gif`), false);
  assert.equal(validObjectKey(`packs/user-a/${VALID_UUID}/assets/reward_thanks.gif`), false);

  assert.equal(ownedPackMaster(MASTER_URL, "user-a", ORIGIN), true);
  assert.equal(ownedPackMaster(MASTER_URL, "user-b", ORIGIN), false);
  assert.equal(
    ownedPackMaster(imageUrl(`packs/user-a/${VALID_UUID}/assets/cover.png`, ORIGIN), "user-a", ORIGIN),
    false
  );
  assert.equal(
    ownedPackMaster(imageUrl(`packs/user-a/${VALID_UUID}/assets/reward_guide.png`, ORIGIN), "user-a", ORIGIN),
    false
  );
  assert.equal(
    ownedPackMaster(imageUrl(`packs/user-a/${VALID_UUID}/assets/reward_thanks.webp`, ORIGIN), "user-a", ORIGIN),
    false
  );
});

test("buildStoreAssetPrompt enforces no-text banner rules and includes user direction", () => {
  const bannerPrompt = buildStoreAssetPrompt({
    kind: "banner",
    platform: "wechat",
    styleId: "3d-blindbox",
    themeId: "office-worker",
    packUserPrompt: "yellow shiba in striped shirt",
    customUserPrompt: "sitting at a sunny cafe table cheering with iced coffee",
    mood: "cheerful",
  });
  assert.match(bannerPrompt, /ABSOLUTELY NO TEXT ANYWHERE/i);
  assert.match(bannerPrompt, /sitting at a sunny cafe table cheering with iced coffee/);
  assert.match(bannerPrompt, /3D blind box/);

  const coverPrompt = buildStoreAssetPrompt({
    kind: "cover",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    packUserPrompt: "cute cat",
    customUserPrompt: "waving happily",
  });
  assert.match(coverPrompt, /#FFFFFF/);
  assert.match(coverPrompt, /NO opaque scene backdrop blobs/);
  assert.match(coverPrompt, /NO inner white separator halos/);
  assert.match(coverPrompt, /waving happily/);

  const iconPrompt = buildStoreAssetPrompt({
    kind: "icon",
    styleId: "flat-vector",
    themeId: "daily-essentials",
    packUserPrompt: "cute cat",
  });
  assert.match(iconPrompt, /HEAD-AND-FACE CLOSE-UP/);
  assert.match(iconPrompt, /NO opaque scene backdrop blobs/);
  assert.match(iconPrompt, /NO inner white separator halos/);
  assert.match(iconPrompt, /50x50/);

  const rewardGuidePrompt = buildStoreAssetPrompt({
    kind: "reward_guide",
    platform: "wechat",
    styleId: "3d-blindbox",
    themeId: "office-worker",
    packUserPrompt: "yellow shiba in striped shirt",
    customUserPrompt: "holding a glowing heart flower bouquet",
    mood: "cozy",
  });
  assert.match(rewardGuidePrompt, /Reference Image 1/);
  assert.match(rewardGuidePrompt, /APPRECIATION GUIDE IMAGE \(4:3 LANDSCAPE, 750x560\)/);
  assert.match(rewardGuidePrompt, /3D blind box/);
  assert.match(rewardGuidePrompt, /soft warm cozy afternoon atmosphere/);
  assert.match(rewardGuidePrompt, /NO unrelated content/);
  assert.match(rewardGuidePrompt, /NO QR codes/);
  assert.match(rewardGuidePrompt, /NO money\/currency symbols/);
  assert.match(rewardGuidePrompt, /ABSOLUTELY NO TEXT ANYWHERE/);
  assert.match(rewardGuidePrompt, /holding a glowing heart flower bouquet/);
  assert.doesNotMatch(rewardGuidePrompt, /Background MUST be solid pure #FFFFFF|RGBA alpha=0/);

  const rewardThanksPrompt = buildStoreAssetPrompt({
    kind: "reward_thanks",
    platform: "wechat",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    packUserPrompt: "cute cat",
    customUserPrompt: "bowing joyfully with confetti",
    mood: "festive",
  });
  assert.match(rewardThanksPrompt, /Reference Image 1/);
  assert.match(rewardThanksPrompt, /APPRECIATION THANK-YOU IMAGE \(1:1 SQUARE, 750x750\)/);
  assert.match(rewardThanksPrompt, /celebratory confetti, stars/);
  assert.match(rewardThanksPrompt, /NO unrelated content/);
  assert.match(rewardThanksPrompt, /NO QR codes/);
  assert.match(rewardThanksPrompt, /ABSOLUTELY NO TEXT ANYWHERE/);
  assert.match(rewardThanksPrompt, /bowing joyfully with confetti/);
  assert.doesNotMatch(rewardThanksPrompt, /Background MUST be solid pure #FFFFFF|RGBA alpha=0/);
});

test("new styles leave banner backgrounds to the asset format", () => {
  for (const styleId of ["photo-cutout", "paper-collage", "monochrome-manga", "embroidered-patch", "retro-woodcut", "low-poly-3d"]) {
    for (const kind of ["banner", "reward_guide", "reward_thanks"]) {
      const prompt = buildStoreAssetPrompt({ kind, styleId, themeId: "daily-essentials", packUserPrompt: "a dog" });
      assert.match(prompt, /avoid a plain flat white background/);
      assert.doesNotMatch(prompt, /on pure white|Background MUST be solid pure/);
    }
  }
});

test("monochrome banners and covers keep every mood in grayscale", () => {
  for (const kind of ["banner", "cover", "reward_guide", "reward_thanks"]) for (const mood of ["auto", "cheerful", "cozy", "office", "festive", "playful"]) {
    const prompt = buildStoreAssetPrompt({ kind, styleId: "monochrome-manga", themeId: "daily-essentials", packUserPrompt: "a dog", mood });
    assert.match(prompt, /only black, white and gray/);
    if (kind === "banner") assert.match(prompt, /grayscale illustrated background/);
    else if (kind === "reward_guide") assert.match(prompt, /grayscale illustrated backdrop/);
    else if (kind === "reward_thanks") assert.match(prompt, /grayscale illustrated scene/);
    else assert.match(prompt, /Background MUST be solid pure #FFFFFF/);
    assert.doesNotMatch(prompt, /colorful|pastel|color palette/);
  }
});

test("store asset fallback stays chibi independently of catalog order", () => {
  const prompt = buildStoreAssetPrompt({ kind: "cover", styleId: "unknown", themeId: "daily-essentials", packUserPrompt: "a dog" });
  assert.ok(prompt.includes(getStylePresetById(DEFAULT_STYLE_ID).promptSnippet));
});

test("evaluatePlatformChecklist checks WeChat, LINE, WhatsApp, Discord, and Slack", () => {
  const wechatOk = evaluatePlatformChecklist({
    platform: "wechat",
    stickerCount: 16,
    removeBackground: true,
    hasAiBanner: true,
    hasAiCover: true,
    hasAiIcon: false,
  });
  // Before packaging/encoding, byte budget is informational (target spec), not pre-marked pass.
  assert.equal(wechatOk.find((i) => i.id === "size")?.status, "info");
  assert.equal(wechatOk.filter((i) => i.id !== "size").every((i) => i.status === "pass"), true);

  // After packaging: compliant result turns size check to pass; oversized files turn it to warn.
  const wechatVerified = evaluatePlatformChecklist({
    platform: "wechat",
    stickerCount: 16,
    removeBackground: true,
    sizeCheckResult: { allWithinLimits: true, oversizedCount: 0 },
  });
  assert.equal(wechatVerified.find((i) => i.id === "size")?.status, "pass");

  const wechatOversized = evaluatePlatformChecklist({
    platform: "wechat",
    stickerCount: 16,
    removeBackground: true,
    sizeCheckResult: { allWithinLimits: false, oversizedCount: 2 },
  });
  assert.equal(wechatOversized.find((i) => i.id === "size")?.status, "warn");
  assert.match(wechatOversized.find((i) => i.id === "size").labelZh, /2 个文件/);
  assert.match(wechatOversized.find((i) => i.id === "size").labelEn, /2 file\(s\)/);

  const wechat9 = evaluatePlatformChecklist({
    platform: "wechat",
    stickerCount: 9,
    removeBackground: false,
  });
  assert.equal(wechat9.find((i) => i.id === "count")?.status, "warn");
  assert.equal(wechat9.find((i) => i.id === "transparency")?.status, "warn");

  const lineOk = evaluatePlatformChecklist({
    platform: "line",
    stickerCount: 16,
    removeBackground: true,
  });
  assert.equal(lineOk.find((i) => i.id === "count")?.status, "pass");
  assert.equal(lineOk.find((i) => i.id === "size")?.status, "info");

  const kakao16 = evaluatePlatformChecklist({
    platform: "kakaotalk",
    stickerCount: 16,
    removeBackground: true,
  });
  assert.equal(kakao16.find((i) => i.id === "count")?.status, "info");
  assert.equal(kakao16.find((i) => i.id === "transparency")?.status, "pass");

  const kakao24 = evaluatePlatformChecklist({
    platform: "kakaotalk",
    stickerCount: 24,
    removeBackground: true,
  });
  assert.equal(kakao24.find((i) => i.id === "count")?.status, "pass");

  const imessageOk = evaluatePlatformChecklist({
    platform: "imessage",
    stickerCount: 9,
    removeBackground: true,
  });
  assert.equal(imessageOk.find((i) => i.id === "count")?.status, "pass");
  assert.equal(imessageOk.find((i) => i.id === "transparency")?.status, "pass");

  assert.deepEqual(getExportPresetDimensions("discord-sticker"), {
    width: 320,
    height: 320,
    ext: "png",
  });
  assert.deepEqual(getExportPresetDimensions("slack"), {
    width: 128,
    height: 128,
    ext: "png",
  });
});

function assetRouteFixture(generateAsset, options = {}) {
  const heldRefs = new Set();
  const state = { balance: options.balance ?? 50, holds: 0, refundAttempts: [], refunds: 0, uploaded: [] };
  const row = options.missing
    ? []
    : [
        {
          id: VALID_UUID,
          status: options.status ?? "COMPLETED",
          styleId: "3d-blindbox",
          themeId: "office-worker",
          userPrompt: "office shiba",
          masterImageUrl: MASTER_URL,
        },
      ];

  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => row,
        }),
      }),
    }),
  };

  const modules = {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": { and: (...args) => args, eq: () => true },
    zod: require("zod"),
    "@/lib/auth": {
      getServerSession: async () => (options.anonymous ? null : { user: { id: "user-a" } }),
    },
    "@/lib/studio-request": studioRequest,
    "@/lib/pack-request-id": { UUID_RE },
    "@/lib/storage/media": media,
    "@/db": { getDb: () => db, stickerPacks: { id: "id", userId: "user_id" } },
    "@/config/pricing": { getStoreAssetCreditCost: () => options.price ?? 5 },
    "@/lib/credits": {
      getAssetCreditReceipt: options.readReceipt ?? (async (userId, refId) => {
        assert.equal(userId, "user-a");
        const stored = refId.toLowerCase();
        return heldRefs.has(stored) ? {
          refId: stored, refunded: state.refunds > 0 && state.refundAttempts.includes(stored), remainingBalance: state.balance,
        } : null;
      }),
      hasCreditHold: async (userId, refId) => userId === "user-a" && heldRefs.has(refId),
      holdCredits: async (userId, cost, refId) => {
        assert.equal(userId, "user-a");
        if (state.balance < cost || heldRefs.has(refId)) return null;
        heldRefs.add(refId);
        state.holds++;
        return (state.balance -= cost);
      },
      addCredits: async (userId, amount, type, refId) => {
        assert.equal(userId, "user-a");
        assert.equal(type, "REFUND");
        state.refundAttempts.push(refId);
        if (state.refundAttempts.length <= (options.refundFailures ?? 0)) throw new Error("fixture refund unavailable");
        state.refunds++;
        return (state.balance += amount);
      },
    },
    "@/lib/r2": {
      getStoreAssetReadUrl: options.readAsset ?? (async (userId, packId, kind, requestId) => {
        const object = state.uploaded.find((item) => item.userId === userId && item.packId === packId &&
          item.kind === kind && item.clientRequestId === requestId);
        return object ? `${ORIGIN}/media/packs/${userId}/${packId}/assets/${kind}-${requestId}.png?signature=ok` : null;
      }),
      isR2Configured: () => options.storageConfigured ?? true,
      listPriorStoreAssetKeys: options.priorKeys ?? (async () => []),
      listPackStoreAssets: options.listAssets ?? (async () => ({
        banner: `${ORIGIN}/media/packs/user-a/${VALID_UUID}/assets/banner.png?signature=read`,
      })),
      getPackMasterImage: async (url, userId) => {
        assert.equal(url, MASTER_URL);
        assert.equal(userId, "user-a");
        return {
          image: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
          source: { key: media.objectKey(url, ORIGIN), version: "original" },
        };
      },
      uploadPackStoreAsset: async (params) => {
        if (options.masterDeleted) throw new media.PackMasterUnavailableError();
        state.uploaded.push(params);
        const readUrl = `${ORIGIN}/media/packs/${params.userId}/${params.packId}/assets/${params.kind}-${params.clientRequestId}.png?signature=ok`;
        return { url: readUrl.split("?")[0], readUrl };
      },
    },
    "@/lib/ai/factory": {
      getImageProvider: () => ({
        generateAsset,
        supportsTransparentBackground: () => Boolean(options.supportsTransparent),
      }),
    },
    "@/lib/prompt/asset-builder": { buildStoreAssetPrompt },
  };

  const source = fs.readFileSync(
    new URL("../src/app/api/packs/[id]/assets/route.ts", import.meta.url),
    "utf8"
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(
    (id) => {
      assert.ok(id in modules, `Unexpected dependency: ${id}`);
      return modules[id];
    },
    mod,
    mod.exports
  );

  return { state, GET: mod.exports.GET, POST: mod.exports.POST };
}

test("the asset route captures previous keys before starting the provider and uses the billed request ID", async () => {
  const previousKeys = [`packs/user-a/${VALID_UUID}/assets/banner.webp`];
  const clientRequestId = crypto.randomUUID();
  const events = [];
  const { POST, state } = assetRouteFixture(async () => {
    events.push("generate");
    return { imageBytes: new Uint8Array([1]), mimeType: "image/png" };
  }, {
    priorKeys: async (...args) => {
      assert.deepEqual(args, ["user-a", VALID_UUID, "banner"]);
      events.push("list");
      return previousKeys;
    },
  });
  const res = await POST(new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "banner", clientRequestId }),
  }), { params: Promise.resolve({ id: VALID_UUID }) });
  assert.equal(res.status, 201);
  assert.deepEqual(events, ["list", "generate"]);
  assert.equal(state.uploaded[0].clientRequestId, clientRequestId);
  assert.deepEqual(state.uploaded[0].master, { key: media.objectKey(MASTER_URL, ORIGIN), version: "original" });
  assert.deepEqual(state.uploaded[0].previousKeys, previousKeys);
  assert.equal((await res.json()).clientRequestId, clientRequestId);
});

test("deletion during asset generation refunds the original hold without returning an image", async () => {
  const clientRequestId = crypto.randomUUID();
  const { POST, state } = assetRouteFixture(async ({ referenceImages }) => {
    assert.equal(referenceImages[0].image.type, "image/png");
    return { imageBytes: new Uint8Array([1]), mimeType: "image/png" };
  }, { masterDeleted: true });
  const submit = () => POST(new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "cover", clientRequestId }),
  }), { params: Promise.resolve({ id: VALID_UUID }) });
  const result = await submit();
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), {
    code: "GENERATION_FAILED", error: "Missing master image", remainingBalance: 50, creditsCost: 5,
  });
  assert.equal((await (await submit()).json()).code, "DUPLICATE_REQUEST");
  assert.deepEqual(state.refundAttempts, [`${VALID_UUID}:asset:cover:${clientRequestId}`]);
  assert.equal(state.balance, 50);
  assert.equal(state.holds, 1);
  assert.equal(state.refunds, 1);
  assert.equal(state.uploaded.length, 0);
});

test("asset receipts only look up the owner's original request, without billing or generating again", async () => {
  const ctx = { params: Promise.resolve({ id: VALID_UUID }) };
  const url = `${ORIGIN}/api/packs/${VALID_UUID}/assets`;
  const request = { kind: "icon", clientRequestId: crypto.randomUUID() };
  const read = (api, params = request) => api.GET(new Request(`${url}?${new URLSearchParams(params)}`), ctx);
  const submit = (api) => api.POST(new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  }), ctx);
  const forbidden = () => assert.fail("must not read credits or generate");
  for (const [options, status] of [[{ anonymous: true }, 401], [{ missing: true }, 404]]) {
    assert.equal((await read(assetRouteFixture(forbidden, { ...options, readReceipt: forbidden }))).status, status);
  }
  for (const params of [{ kind: "cover" }, { clientRequestId: request.clientRequestId },
    { ...request, kind: "other" }, { ...request, clientRequestId: "invalid" }]) {
    assert.equal((await read(assetRouteFixture(forbidden, { readReceipt: forbidden }), params)).status, 400);
  }
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let calls = 0;
  const api = assetRouteFixture(async () => {
    calls++;
    started.resolve();
    await finish.promise;
    return { imageBytes: new Uint8Array([1]), mimeType: "image/png" };
  }, { balance: 5, listAssets: forbidden });
  assert.equal((await read(api)).status, 404);
  const result = submit(api);
  await started.promise;
  const pending = await read(api);
  assert.equal(pending.status, 202);
  assert.equal(pending.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await pending.json(), { ...request, status: "PENDING" });
  finish.resolve();
  const { imageUrl } = await (await result).json();
  for (const params of [{ ...request, kind: "banner" }, { ...request, clientRequestId: crypto.randomUUID() }]) {
    assert.equal((await read(api, params)).status, 404);
  }
  const ready = await read(api);
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await ready.json(), { ...request, imageUrl, remainingBalance: 0, status: "COMPLETED" });
  assert.deepEqual([calls, api.state.holds, api.state.refunds], [1, 1, 0]);

  const refunded = assetRouteFixture(async () => { throw new Error("fixture failure"); }, { readAsset: forbidden });
  assert.equal((await submit(refunded)).status, 502);
  assert.deepEqual(await (await read(refunded)).json(), { ...request, status: "REFUNDED", remainingBalance: 50 });
  assert.deepEqual([refunded.state.holds, refunded.state.refunds], [1, 1]);
  const outage = assetRouteFixture(forbidden, {
    readReceipt: async (userId, refId) => {
      assert.equal(userId, "user-a");
      assert.equal(refId, `${VALID_UUID}:asset:icon:${request.clientRequestId}`);
      return { refId, remainingBalance: 10, refunded: false };
    },
    readAsset: async () => { throw new Error("R2 unavailable"); },
  });
  assert.equal((await read(outage)).status, 503);
});

test("asset generation, listing and receipts share one canonical pack and request UUID", async () => {
  const requestId = "e113bb22-4444-4333-8444-555555555555";
  const route = (id) => ({ params: Promise.resolve({ id }) });
  const path = (id) => `${ORIGIN}/api/packs/${id}/assets`;
  let renders = 0;
  const api = assetRouteFixture(async () => {
    renders++;
    return { imageBytes: new Uint8Array([1]), mimeType: "image/png" };
  }, {
    listAssets: async (_, id) => {
      assert.equal(id, VALID_UUID);
      return {};
    },
    priorKeys: async (_, id) => {
      assert.equal(id, VALID_UUID);
      return [];
    },
  });
  const submit = (id, clientRequestId) => api.POST(new Request(path(id), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "icon", clientRequestId }),
  }), route(id));
  const upper = VALID_UUID.toUpperCase();
  const generated = await submit(upper, requestId.toUpperCase());
  assert.equal(generated.status, 201);
  const original = await generated.json();
  assert.equal(original.clientRequestId, requestId);
  assert.equal(api.state.uploaded[0].packId, VALID_UUID);
  assert.equal(api.state.uploaded[0].clientRequestId, requestId);
  assert.equal((await api.GET(new Request(path(upper)), route(upper))).status, 200);
  for (const [id, clientRequestId] of [[VALID_UUID, requestId], [upper, requestId], [VALID_UUID, requestId.toUpperCase()]]) {
    const duplicate = await submit(id, clientRequestId);
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).code, "DUPLICATE_REQUEST");
    const query = new URLSearchParams({ kind: "icon", clientRequestId });
    const result = await api.GET(new Request(`${path(id)}?${query}`), route(id));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      kind: "icon", status: "COMPLETED", clientRequestId: requestId,
      remainingBalance: 45, imageUrl: original.imageUrl,
    });
  }
  assert.deepEqual([renders, api.state.holds, api.state.balance], [1, 1, 45]);
});

test("an old hold cannot borrow an image billed under a different pack UUID spelling", async () => {
  const id = VALID_UUID.toUpperCase();
  const clientRequestId = crypto.randomUUID();
  const api = assetRouteFixture(assert.fail, {
    readReceipt: async (_, refId) => {
      assert.equal(refId, `${id}:asset:icon:${clientRequestId}`);
      return { refId, remainingBalance: 40, refunded: false };
    },
    readAsset: async (_, packId) => packId === VALID_UUID ? "other-charge.png" : null,
  });
  const url = `${ORIGIN}/api/packs/${id}/assets?kind=icon&clientRequestId=${clientRequestId}`;
  const result = await api.GET(new Request(url), { params: Promise.resolve({ id }) });
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), { status: "PENDING", kind: "icon", clientRequestId });
});

test("an asset request using the final credits is a duplicate on replay", async () => {
  const { POST, state } = assetRouteFixture(async () => ({
    imageBytes: new Uint8Array([1]), mimeType: "image/png",
  }), { balance: 5 });
  const post = (clientRequestId) => POST(
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "banner", clientRequestId }),
    }),
    { params: Promise.resolve({ id: VALID_UUID }) }
  );
  const id = crypto.randomUUID();
  assert.equal((await post(id)).status, 201);
  const replay = await post(id);
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).code, "DUPLICATE_REQUEST");
  const fresh = await post(crypto.randomUUID());
  assert.equal(fresh.status, 402);
  assert.equal((await fresh.json()).code, "INSUFFICIENT_CREDITS");
  assert.equal(state.holds, 1);
  assert.equal(state.balance, 0);
});

test("GET and POST /api/packs/[id]/assets handle auth, credits, AI generation, and refund", async () => {
  const ctx = { params: Promise.resolve({ id: VALID_UUID }) };

  // Unauthenticated
  const anon = assetRouteFixture(async () => assert.fail("no AI"), { anonymous: true });
  assert.equal((await anon.GET(new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`), ctx)).status, 401);

  // Insufficient credits
  const broke = assetRouteFixture(async () => assert.fail("no AI"), { balance: 2 });
  const brokeRes = await broke.POST(
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "banner", platform: "wechat", userPrompt: "sunny cafe" }),
    }),
    ctx
  );
  assert.equal(brokeRes.status, 402);
  assert.equal((await brokeRes.json()).code, "INSUFFICIENT_CREDITS");

  // Happy path
  let seenReq = null;
  const ok = assetRouteFixture(async (req) => {
    seenReq = req;
    return { imageBytes: new Uint8Array([9, 8, 7]), mimeType: "image/png" };
  });
  const getRes = await ok.GET(new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`), ctx);
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.creditCost, 5);
  assert.match(getJson.assets.banner, /assets\/banner\.png\?signature=read$/);

  const postRes = await ok.POST(
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "banner",
        platform: "wechat",
        userPrompt: "drinking iced coffee in a sunny park",
        mood: "cheerful",
      }),
    }),
    ctx
  );
  assert.equal(postRes.status, 201);
  const postJson = await postRes.json();
  assert.equal(postJson.kind, "banner");
  assert.equal(postJson.remainingBalance, 45);
  assert.equal(seenReq.aspectRatio, "16:9");
  assert.equal(seenReq.resolution, "1K");
  assert.match(seenReq.prompt, /drinking iced coffee in a sunny park/);
  assert.equal(ok.state.uploaded.length, 1);
  assert.match(ok.state.uploaded[0].clientRequestId, /^[a-f0-9-]{36}$/);

  // Provider error refunds credits
  const fail = assetRouteFixture(async () => {
    throw new Error("Upstream error");
  });
  const failRes = await fail.POST(
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "cover", platform: "wechat" }),
    }),
    ctx
  );
  assert.equal(failRes.status, 502);
  const failJson = await failRes.json();
  assert.equal(failJson.remainingBalance, 50);
  assert.equal(fail.state.refunds, 1);
});

test("store timeouts report only confirmed refunds and never return the held balance as settled", async () => {
  for (const refundFailures of [0, 1, 2]) {
    const controller = new AbortController();
    const fixture = assetRouteFixture(async () => {
      controller.abort();
      throw new Error("fixture interrupted");
    }, { refundFailures });
    const response = await fixture.POST(
      new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "icon", clientRequestId: VALID_UUID }),
        signal: controller.signal,
      }),
      { params: Promise.resolve({ id: VALID_UUID }) }
    );
    const result = await response.json();
    assert.equal(response.status, 504);
    assert.equal(result.code, "UPSTREAM_TIMEOUT");
    assert.equal(result.creditsCost, 5);
    assert.equal(fixture.state.holds, 1);
    assert.deepEqual(fixture.state.refundAttempts, Array(refundFailures ? 2 : 1).fill(`${VALID_UUID}:asset:icon:${VALID_UUID}`));
    if (refundFailures < 2) {
      assert.equal(fixture.state.refunds, 1);
      assert.equal(result.remainingBalance, 50);
      assert.equal(result.refundPending, undefined);
    } else {
      assert.equal(fixture.state.refunds, 0);
      assert.equal(fixture.state.balance, 45);
      assert.equal(result.refundPending, true);
      assert.equal(Object.hasOwn(result, "remainingBalance"), false);
      assert.match(result.error, /confirm.*refund/i);
      assert.doesNotMatch(result.error, /credits refunded|fixture/i);
    }
  }
});

test("store asset listings distinguish storage outages from an empty pack and recover on retry", async () => {
  const context = { params: Promise.resolve({ id: VALID_UUID }) };
  const read = (fixture) => fixture.GET(new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`), context);
  const noGeneration = () => assert.fail("Listing must not generate images");
  const lookups = [];
  const listAssets = async (userId, packId) => {
    lookups.push([userId, packId]);
    if (lookups.length === 1) throw new Error("fixture storage outage");
    if (lookups.length === 2) return { icon: `${ORIGIN}/media/icon.png` };
    return {};
  };
  const missing = assetRouteFixture(noGeneration, { missing: true, storageConfigured: false, listAssets });
  assert.equal((await read(missing)).status, 404);
  const unconfigured = assetRouteFixture(noGeneration, { storageConfigured: false, listAssets });
  const disabled = await read(unconfigured);
  assert.equal(disabled.status, 503);
  assert.deepEqual(await disabled.json(), { error: "Image storage is not configured" });
  assert.deepEqual(lookups, []);

  const fixture = assetRouteFixture(noGeneration, { listAssets });
  const unavailable = await read(fixture);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "Store assets temporarily unavailable" });
  const restored = await read(fixture);
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), { assets: { icon: `${ORIGIN}/media/icon.png` }, creditCost: 5 });
  const empty = await read(fixture);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { assets: {}, creditCost: 5 });
  assert.deepEqual(lookups, Array(3).fill(["user-a", VALID_UUID]));
  assert.equal(fixture.state.holds, 0);
});

test("repricing an asset preserves the original receipt and rejects only new stale requests", async () => {
  const options = { price: 5 };
  const api = assetRouteFixture(async () => ({
    imageBytes: new Uint8Array([1]), mimeType: "image/png",
  }), options);
  const id = crypto.randomUUID();
  const post = (clientRequestId, kind = "icon") => api.POST(
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId, kind, expectedCreditCost: 5 }),
    }),
    { params: Promise.resolve({ id: VALID_UUID }) }
  );
  assert.equal((await post(id)).status, 201);
  for (const price of [4, 7]) {
    options.price = price;
    const retry = await post(id.toUpperCase());
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).code, "DUPLICATE_REQUEST");
    for (const fresh of [await post(crypto.randomUUID()), await post(id, "banner")]) {
      assert.equal(fresh.status, 409);
      const data = await fresh.json();
      assert.equal(data.code, "CREDIT_COST_CHANGED");
      assert.equal(data.creditCost, price);
    }
  }
  assert.deepEqual([api.state.holds, api.state.uploaded.length, api.state.balance], [1, 1, 45]);
});

test("store asset generation rejects invalid or stale quotes before charging or generating", async () => {
  const context = { params: Promise.resolve({ id: VALID_UUID }) };
  let generations = 0;
  const fixture = assetRouteFixture(async () => {
    generations++;
    return { imageBytes: new Uint8Array([1]), mimeType: "image/png" };
  });
  const submit = (expectedCreditCost) => fixture.POST(
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "icon", expectedCreditCost }),
    }),
    context
  );

  for (const invalid of [0, -1, 1.5, "5", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await submit(invalid)).status, 400);
  }
  for (const stale of [4, 7]) {
    const response = await submit(stale);
    assert.equal(response.status, 409);
    const result = await response.json();
    assert.equal(result.code, "CREDIT_COST_CHANGED");
    assert.equal(result.creditCost, 5);
  }
  assert.deepEqual(fixture.state, { balance: 50, holds: 0, refundAttempts: [], refunds: 0, uploaded: [] });
  assert.equal(generations, 0);
  const confirmed = await submit(5);
  assert.equal(confirmed.status, 201);
  assert.equal((await confirmed.json()).creditsCost, 5);
  assert.equal(fixture.state.balance, 45);
  assert.equal(fixture.state.holds, 1);
  assert.equal(generations, 1);
});

test("POST /api/packs/[id]/assets maps reward_guide and reward_thanks aspect ratios and opaque backgrounds even when provider supports transparency", async () => {
  const ctx = { params: Promise.resolve({ id: VALID_UUID }) };
  const seen = [];
  const fixture = assetRouteFixture(
    async (req) => {
      seen.push(req);
      return { imageBytes: new Uint8Array([9, 8, 7]), mimeType: "image/png" };
    },
    { supportsTransparent: true }
  );

  for (const [kind, expectedAspectRatio, expectedBackground] of [
    ["reward_guide", "4:3", "opaque"],
    ["reward_thanks", "1:1", "opaque"],
    ["banner", "16:9", "opaque"],
    ["cover", "1:1", "transparent"],
    ["icon", "1:1", "transparent"],
  ]) {
    const res = await fixture.POST(
      new Request(`${ORIGIN}/api/packs/${VALID_UUID}/assets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, platform: "wechat", mood: "cozy" }),
      }),
      ctx
    );
    assert.equal(res.status, 201, kind);
    const json = await res.json();
    assert.equal(json.kind, kind);
    const req = seen[seen.length - 1];
    assert.equal(req.kind, kind);
    assert.equal(req.aspectRatio, expectedAspectRatio, kind);
    assert.equal(req.background, expectedBackground, kind);
    assert.equal(Boolean(req.opaqueFallbackPrompt), expectedBackground === "transparent", kind);
  }
});

test("MockImageProvider.generateAsset produces landscape 4:3 SVG for reward_guide and square 1:1 SVG for reward_thanks", async () => {
  const provider = new MockImageProvider();

  const guide = await provider.generateAsset({
    kind: "reward_guide",
    prompt: "guide prompt",
    aspectRatio: "4:3",
    resolution: "1K",
    referenceImages: [],
    background: "opaque",
  });
  assert.equal(guide.mimeType, "image/svg+xml");
  assert.deepEqual(guide.rawMeta, { provider: "mock", kind: "reward_guide" });
  const guideSvg = new TextDecoder().decode(guide.imageBytes);
  assert.match(guideSvg, /width="1500" height="1120" viewBox="0 0 1500 1120"/);
  assert.match(guideSvg, /url\(#guideBg\)/);

  const thanks = await provider.generateAsset({
    kind: "reward_thanks",
    prompt: "thanks prompt",
    aspectRatio: "1:1",
    resolution: "1K",
    referenceImages: [],
    background: "opaque",
  });
  assert.equal(thanks.mimeType, "image/svg+xml");
  assert.deepEqual(thanks.rawMeta, { provider: "mock", kind: "reward_thanks" });
  const thanksSvg = new TextDecoder().decode(thanks.imageBytes);
  assert.match(thanksSvg, /width="1024" height="1024" viewBox="0 0 1024 1024"/);
  assert.match(thanksSvg, /url\(#thanksBg\)/);
});

test("OpenAIRelayImageProvider.generateAsset handles 4:3 reward_guide and opaque appreciation backgrounds without requesting transparent", async () => {
  const origFetch = globalThis.fetch;
  const savedEnv = {
    AI_IMAGE_PROVIDER: process.env.AI_IMAGE_PROVIDER,
    AI_IMAGE_API_BASE: process.env.AI_IMAGE_API_BASE,
    AI_IMAGE_API_KEY: process.env.AI_IMAGE_API_KEY,
    AI_IMAGE_MODEL: process.env.AI_IMAGE_MODEL,
    AI_IMAGE_FAST_MODEL: process.env.AI_IMAGE_FAST_MODEL,
    AI_IMAGE_BACKGROUND: process.env.AI_IMAGE_BACKGROUND,
  };
  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const pngB64 = Buffer.from(validPng).toString("base64");

  try {
    process.env.AI_IMAGE_PROVIDER = "openai";
    process.env.AI_IMAGE_API_BASE = "https://mock-appreciation.local/v1";
    process.env.AI_IMAGE_API_KEY = "sk-test-appreciation";
    process.env.AI_IMAGE_MODEL = "gpt-image-1.5";
    delete process.env.AI_IMAGE_FAST_MODEL;
    delete process.env.AI_IMAGE_BACKGROUND;
    clearRelayCapabilityCache();

    const seenBodies = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      seenBodies.push(body);
      if (body.size === "1536x1024" && seenBodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: "Invalid value: 1536x1024 for size" } }), {
          status: 400,
        });
      }
      return Response.json({ data: [{ b64_json: pngB64 }] });
    };

    const provider = new OpenAIRelayImageProvider();

    // reward_guide: tries 1536x1024 first, falls back to 1024x1024, never requests transparent
    await provider.generateAsset({
      kind: "reward_guide",
      prompt: "appreciation guide",
      aspectRatio: "4:3",
      resolution: "1K",
      referenceImages: [],
      background: "opaque",
    });
    assert.equal(seenBodies[0].size, "1536x1024");
    assert.equal(seenBodies[0].background, "opaque");
    assert.equal(seenBodies[1].size, "1024x1024");
    assert.equal(seenBodies[1].background, "opaque");

    // reward_thanks: uses 1024x1024 and never sends background="transparent" even if caller omits/mis-sets it
    await provider.generateAsset({
      kind: "reward_thanks",
      prompt: "appreciation thanks",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    });
    assert.equal(seenBodies[2].size, "1024x1024");
    assert.equal(seenBodies[2].background, undefined);

    await provider.generateAsset({
      kind: "reward_thanks",
      prompt: "appreciation thanks forced opaque",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
      background: "transparent",
    });
    assert.equal(seenBodies[3].size, "1024x1024");
    assert.equal(seenBodies[3].background, undefined);
  } finally {
    globalThis.fetch = origFetch;
    clearRelayCapabilityCache();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
