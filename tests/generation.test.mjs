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
import { ownedReference } from "../src/lib/storage/media.ts";
import { STYLE_PRESETS, getStylePresetById } from "../src/config/styles.ts";
import {
  CUSTOM_THEME_ID,
  THEME_PACKS,
  buildCustomCaptionPose,
  getThemePackById,
  isCustomThemeId,
  resolveSlotsForGeneration,
} from "../src/config/themes.ts";

const require = createRequire(import.meta.url);
const packsListSrc = fs.readFileSync(new URL("../src/lib/packs-list.ts", import.meta.url), "utf8");
const packsListCompiled = ts.transpileModule(packsListSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const packsListMod = { exports: {} };
compileFunction(packsListCompiled, ["require", "module", "exports"])(id => {
  if (id === "@/config/styles") return { STYLE_PRESETS, getStylePresetById };
  if (id === "@/config/themes") return { CUSTOM_THEME_ID, THEME_PACKS };
  if (id === "@/lib/pack-request-id") return { UUID_RE };
  throw new Error(`Unexpected packs-list dependency: ${id}`);
}, packsListMod, packsListMod.exports);
const source = fs.readFileSync(new URL("../src/app/api/packs/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const referenceUrl = "https://sticker.example/media/refs/user-a/1234.jpg";

function fixture(generate, options = {}) {
  const packsById = new Map();
  const state = { balance: options.balance ?? 100, holds: 0, refunds: 0, pack: null, packs: packsById };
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
  const db = {
    select: () => ({
      from: () => ({
        where: (whereCond) => ({
          orderBy: () => ({
            limit: async () => options.rows ?? [],
          }),
          limit: async () => {
            if (options.skipPrecheck && !options.allowConflictLookup) return [];
            const lookupId = extractPackId(whereCond);
            if (lookupId && packsById.has(lookupId)) {
              const row = packsById.get(lookupId);
              if (row.userId === (options.userId ?? "user-a")) return [row];
            }
            return [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: async values => {
        if (options.failInsert) throw new Error("DB insert failed");
        state.pack = { ...values };
        packsById.set(values.id, state.pack);
      },
    }),
    update: () => ({
      set: values => ({
        where: async (whereCond) => {
          const id = extractPackId(whereCond);
          const target = (id && packsById.get(id)) || state.pack;
          if (target) Object.assign(target, values);
        },
      }),
    }),
  };
  const activeUserId = options.userId ?? "user-a";
  const modules = {
    "@/i18n/copy": { createCopy },
    "@/i18n/catalog.mjs": { loadMessages },
    "@/config/captions.mjs": captions,
    "@/config/fonts": fonts,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": {
      and: (...args) => ({ op: "and", args }),
      desc: value => value,
      eq: (field, value) => ({ op: "eq", field, value }),
      inArray: (field, values) => ({ op: "inArray", field, values }),
      ne: (field, value) => ({ op: "ne", field, value }),
      or: (...args) => ({ op: "or", args }),
      sql: (strings, ...values) => ({ op: "sql", strings, values }),
    },
    zod: require("zod"),
    "@/lib/auth": { getServerSession: async () => options.anonymous ? null : { user: { id: activeUserId } } },
    "@/lib/studio-request": { checkExpectedUser, checkStudioMutation },
    "@/lib/pack-errors": packErrors,
    "@/lib/pack-request-id": { derivePackIdFromRequest, UUID_RE },
    "@/lib/packs-list": packsListMod.exports,
    "@/db": { getDb: () => db, stickerPacks: { id: "id", userId: "userId", status: "status", gridSize: "gridSize", styleId: "styleId", themeId: "themeId", captionMode: "captionMode", userPrompt: "userPrompt", slotsConfig: "slotsConfig", referenceImages: "referenceImages", creditsCost: "creditsCost", createdAt: "createdAt", masterImageUrl: "masterImageUrl", errorMessage: "errorMessage" } },
    "@/config/pricing": { getGridCreditCost: () => 15 },
    "@/config/styles": { getStylePresetById: () => ({}) },
    "@/config/themes": {
      getThemePackById: id => getThemePackById(id) ?? (id === "test" ? {} : undefined),
      isCustomThemeId,
      resolveSlotsForGeneration: input =>
        input.themeId === "test"
          ? Array.from({ length: input.gridSize === "4x4" ? 16 : 9 }, (_, index) => ({ index, pose: "wave", caption: "" }))
          : resolveSlotsForGeneration(input),
    },
    "@/lib/credits": {
      isDeletedPack: async () => false,
      getCreditBalance: async (userId) => {
        assert.equal(userId, activeUserId);
        return state.balance;
      },
      holdCreditsAndCreatePack: async (input) => {
        assert.equal(input.userId, activeUserId);
        if (options.simulateConcurrentInsert) {
          options.allowConflictLookup = true;
          packsById.set(input.packId, {
            id: input.packId,
            userId: activeUserId,
            status: "PROCESSING",
            gridSize: input.gridSize,
            masterImageUrl: null,
            errorMessage: null,
            creditsCost: input.creditsCost,
          });
          throw new Error("duplicate key value violates unique constraint sticker_packs_pkey");
        }
        if (options.failInsert) throw new Error("DB insert failed");
        if (state.balance < input.creditsCost) return null;
        state.holds++;
        state.balance -= input.creditsCost;
        state.pack = {
          id: input.packId,
          userId: input.userId,
          status: input.initialStatus ?? "PENDING",
          gridSize: input.gridSize,
          styleId: input.styleId,
          themeId: input.themeId,
          captionMode: input.captionMode,
          userPrompt: input.userPrompt,
          slotsConfig: input.slotsConfig,
          referenceImages: input.referenceImages,
          masterImageUrl: null,
          errorMessage: null,
          creditsCost: input.creditsCost,
        };
        packsById.set(input.packId, state.pack);
        return state.balance;
      },
      failPackAndRefundCredits: async (params) => {
        assert.equal(params.userId, activeUserId);
        const target = packsById.get(params.packId) ?? state.pack;
        assert.equal(params.packId, target.id);
        target.status = "FAILED";
        target.errorMessage = params.errorMessage.slice(0, 500);
        state.refunds++;
        state.balance += params.creditsCost;
        return { refunded: true, balance: state.balance };
      },
    },
    "@/lib/r2": {
      isR2Configured: () => true, isOwnedReferenceUrl: (url, userId) => ownedReference(url, userId, "https://sticker.example"),
      referenceExists: async () => options.referenceMissing !== true,
      getReferenceImage: options.getRef ?? (async () => {
        if (options.referenceMissing) throw new Error("Reference image is no longer available");
        return new Blob(["fixture"], { type: "image/jpeg" });
      }),
      uploadBufferToR2: options.uploadBufferToR2 ?? (async ({ key }) => `https://sticker.example/media/${key}`),
      getObjectReadUrl: async url => `${url}?signature=test-only`,
      deleteR2Object: options.deleteR2Object ?? (async () => {}),
    },
    "@/lib/prompt/enhancer": { enhanceSubjectDescription: options.enhance ?? (async value => value) },
    "@/lib/prompt/builder": {
      buildStickerGridPrompt: options.buildPrompt ?? (() => "test prompt"),
    },
    "@/lib/ai/factory": { getImageProvider: () => ({ generateGrid: generate }) },
  };
  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(id => {
    assert.ok(id in modules, `Unexpected dependency: ${id}`);
    return modules[id];
  }, mod, mod.exports);
  return { state, post: mod.exports.POST, get: mod.exports.GET };
}

function request(signal, { url = referenceUrl, headers = {}, clientRequestId } = {}) {
  return new Request("https://sticker.example/api/packs", {
    method: "POST", signal, headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ clientRequestId, gridSize: "3x3", styleId: "test", themeId: "test", captionMode: "none", userPrompt: "fixture", references: [{ url, role: "character", mimeType: "image/jpeg" }] }),
  });
}

test("POST /api/packs accepts every caption locale and rejects unsupported languages or overlong captions before charging", async () => {
  const { post, state } = fixture(async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }), { balance: 1000 });
  const makeRequest = (captionMode, caption = "नमस्ते 👩🏽‍🚀") => new Request("https://sticker.example/api/packs", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      gridSize: "3x3", styleId: "test", themeId: "custom", captionMode, userPrompt: "cat", references: [],
      slots: Array.from({ length: 9 }, (_, index) => ({ index, ...buildCustomCaptionPose(caption), caption })),
    }),
  });
  for (const locale of captions.CAPTION_LANGUAGES) {
    const response = await post(makeRequest(locale));
    assert.equal(response.status, 201, locale);
    assert.equal(state.pack.captionMode, locale);
    assert.equal(state.pack.slotsConfig[0].caption, "नमस्ते 👩🏽‍🚀");
  }
  const compoundEmoji = "👨‍👩‍👧‍👦".repeat(captions.MAX_CAPTION_LENGTH);
  assert.equal((await post(makeRequest("en", compoundEmoji))).status, 201);
  assert.equal(state.pack.slotsConfig[0].caption, compoundEmoji);
  const charged = state.holds;
  assert.equal((await post(makeRequest("unsupported"))).status, 400);
  assert.equal((await post(makeRequest("en", "a".repeat(captions.MAX_CAPTION_LENGTH + 1)))).status, 400);
  assert.equal(state.holds, charged);
});

test("a signed-in POST without a captcha waits for AI and returns the charged, completed R2 result", async () => {
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const { post, state } = fixture(async req => {
    assert.ok(req.signal instanceof AbortSignal);
    assert.equal(req.referenceImages[0].image.type, "image/jpeg");
    started(); await gate;
    return { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" };
  });
  let returned = false;
  const pending = post(request()).then(response => { returned = true; return response; });
  await entered;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(returned, false, "Returning 202 before generation would trigger the 30-second background limit");
  assert.equal(state.pack.status, "PROCESSING");
  release();
  const response = await pending;
  assert.equal(response.status, 201);
  const data = await response.json();
  assert.equal(data.pack.status, "COMPLETED");
  assert.match(data.pack.masterImageUrl, /signature=test-only/);
  assert.equal(state.pack.masterImageUrl.includes("?"), false);
  assert.equal(state.pack.referenceImages[0].url, referenceUrl);
  assert.equal(state.balance, 85);
  assert.equal(state.holds, 1);
  assert.equal(state.refunds, 0);
});

test("provider failure returns a failed pack after refunding once", async () => {
  const { post, state } = fixture(async () => { throw Error("Relay failed"); });
  const response = await post(request());
  assert.equal(response.status, 502);
  const data = await response.json();
  assert.equal(data.pack.status, "FAILED");
  assert.equal(data.pack.errorMessage, "Relay failed");
  assert.equal(data.remainingBalance, 100);
  assert.equal(state.refunds, 1);
});

for (const reason of ["deadline", "disconnect"]) test(`${reason} aborts the provider and reaches the refund path`, async t => {
  const controller = new AbortController();
  if (reason === "deadline") t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 300000); return controller.signal;
  });
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const { post, state } = fixture(req => new Promise((resolve, reject) => {
    req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true });
    started();
  }));
  const pending = post(request(reason === "disconnect" ? controller.signal : undefined));
  await entered; controller.abort();
  const response = await pending;
  assert.equal(response.status, 504);
  assert.equal((await response.json()).pack.status, "FAILED");
  assert.equal(state.balance, 100);
  assert.equal(state.refunds, 1);
});

test("invalid session, request origin, media type, references or balance never starts AI or charges credits", async () => {
  for (const [options, input, status] of [
    [{ anonymous: true }, {}, 401],
    [{}, { headers: { origin: "https://other.invalid" } }, 403],
    [{}, { headers: { "content-type": "text/plain" } }, 415],
    [{}, { url: referenceUrl.replace("/user-a/", "/user-b/") }, 400],
    [{ referenceMissing: true }, {}, 400],
    [{ balance: 0 }, {}, 402],
  ]) {
    const { post, state } = fixture(() => assert.fail("AI must not run"), options);
    const response = await post(request(undefined, input));
    assert.equal(response.status, status);
    if (status === 402) assert.equal((await response.json()).code, "INSUFFICIENT_CREDITS");
    assert.equal(state.holds, 0);
    assert.equal(state.pack, null);
  }
});

test("leaves balance untouched if atomic pack creation fails", async () => {
  const { post, state } = fixture(() => assert.fail("AI must not run"), { failInsert: true });
  const response = await post(request());
  assert.equal(response.status, 500);
  assert.equal(state.holds, 0);
  assert.equal(state.refunds, 0);
  assert.equal(state.balance, 100);
  assert.equal(state.pack, null);
});

test("passes abort signal to enhancer and reads references once without double head+get", async () => {
  const events = [];
  let releaseEnhance, releaseRef;
  const enhanceGate = new Promise(resolve => { releaseEnhance = resolve; });
  const refGate = new Promise(resolve => { releaseRef = resolve; });

  const { post } = fixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }),
    {
      enhance: async (value, signal, options) => {
        assert.ok(signal instanceof AbortSignal);
        assert.deepEqual(options?.referenceRoles, ["character"]);
        events.push("enhance:start");
        await enhanceGate;
        events.push("enhance:end");
        return value;
      },
      getRef: async () => {
        events.push("ref:start");
        await refGate;
        events.push("ref:end");
        return new Blob(["fixture"], { type: "image/jpeg" });
      },
    }
  );

  const pending = post(request());
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(events, ["ref:start"]);
  releaseRef();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(events, ["ref:start", "ref:end", "enhance:start"]);
  releaseEnhance();
  const response = await pending;
  assert.equal(response.status, 201);
  assert.deepEqual(events, ["ref:start", "ref:end", "enhance:start", "enhance:end"]);
});

test("POST /api/packs applies poseVariant and custom slot captions", async () => {
  let capturedPromptSlots = null;
  const { post, state } = fixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }),
  );
  const slots = Array.from({ length: 9 }, (_, index) => ({
    index,
    pose: "saluting politely with a professional smile",
    caption: index === 6 ? "不想上班" : "",
  }));
  const req = new Request("https://sticker.example/api/packs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      gridSize: "3x3",
      styleId: "test",
      themeId: "office-worker",
      captionMode: "zh",
      poseVariant: 1,
      userPrompt: "office shiba",
      slots,
      references: [],
    }),
  });
  const response = await post(req);
  assert.equal(response.status, 201);
  capturedPromptSlots = state.pack.slotsConfig;
  assert.equal(capturedPromptSlots[6].caption, "不想上班");
  assert.match(capturedPromptSlots[6].pose, /不想上班/);
  assert.match(capturedPromptSlots[3].pose, /rolling office chair/);
});

test("POST /api/packs preserves customPose in none mode and cross-theme swapped slots", async () => {
  const { post, state } = fixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }),
  );
  const slots = Array.from({ length: 9 }, (_, index) => {
    if (index === 0) {
      return {
        index: 0,
        pose: "placeholder pose",
        poseZh: "戴墨镜端咖啡微笑",
        caption: "",
        customPose: "戴墨镜端咖啡微笑",
      };
    }
    if (index === 2) {
      return {
        index: 2,
        pose: "hugging a jumbo cup of boba milk tea sipping happily",
        poseZh: "抱紧超大杯珍珠奶茶疯狂续命",
        caption: "",
        sourceThemeId: "foodie-life",
        sourceSlotIndex: 1,
      };
    }
    return {
      index,
      pose: "cheerfully waving hello with a sunny smile",
      caption: "",
    };
  });

  const req = new Request("https://sticker.example/api/packs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      gridSize: "3x3",
      styleId: "test",
      themeId: "daily-essentials",
      captionMode: "none",
      poseVariant: 0,
      userPrompt: "orange tabby cat",
      slots,
      references: [],
    }),
  });

  const response = await post(req);
  assert.equal(response.status, 201);
  const saved = state.pack.slotsConfig;
  assert.equal(saved[0].customPose, "戴墨镜端咖啡微笑");
  assert.match(saved[0].pose, /戴墨镜端咖啡微笑/);
  assert.equal(saved[0].caption, "");
  assert.equal(saved[2].sourceThemeId, "foodie-life");
  assert.equal(saved[2].sourceSlotIndex, 1);
  assert.match(saved[2].pose, /boba milk tea/);
});

test("POST /api/packs accepts themeId='custom' with customPose slots", async () => {
  const { post, state } = fixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }),
  );
  const slots = Array.from({ length: 9 }, (_, index) => ({
    index,
    pose: "",
    caption: `词${index}`,
    customPose: `自定义动作${index}`,
  }));
  const req = new Request("https://sticker.example/api/packs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      gridSize: "3x3",
      styleId: "test",
      themeId: "custom",
      captionMode: "zh",
      poseVariant: 0,
      userPrompt: "coder cat",
      slots,
      references: [],
    }),
  });
  const response = await post(req);
  assert.equal(response.status, 201);
  assert.equal(state.pack.themeId, "custom");
  assert.equal(state.pack.slotsConfig[0].customPose, "自定义动作0");
  assert.match(state.pack.slotsConfig[0].pose, /自定义动作0/);
});

test("POST /api/themes/plan enforces auth, handles unconfigured LLM, and parses JSON plans", async () => {
  const plannerSrc = fs.readFileSync(new URL("../src/lib/prompt/theme-planner.ts", import.meta.url), "utf8");
  const plannerCompiled = ts.transpileModule(plannerSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const plannerMod = { exports: {} };
  const stylesMod = await import("../src/config/styles.ts");
  const themesMod = await import("../src/config/themes.ts");
  const marketsMod = await import("../src/config/markets.ts");
  compileFunction(plannerCompiled, ["require", "module", "exports"])(id => {
    if (id === "@/config/captions.mjs") return captions;
    if (id === "@/config/markets") return marketsMod;
    if (id === "@/config/styles") return stylesMod;
    if (id === "@/config/themes") return themesMod;
    throw new Error(`Unexpected planner dependency: ${id}`);
  }, plannerMod, plannerMod.exports);

  const routeSrc = fs.readFileSync(new URL("../src/app/api/themes/plan/route.ts", import.meta.url), "utf8");
  const routeCompiled = ts.transpileModule(routeSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

  function loadPlanRoute(anonymous = false) {
    const mod = { exports: {} };
    compileFunction(routeCompiled, ["require", "module", "exports"])(id => {
      if (id === "next/server") return { NextResponse: { json: (body, init) => Response.json(body, init) } };
      if (id === "zod") return require("zod");
      if (id === "@/lib/auth") return { getServerSession: async () => (anonymous ? null : { user: { id: "user-a" } }) };
      if (id === "@/lib/studio-request") return { checkStudioMutation };
      if (id === "@/config/captions.mjs") return captions;
      if (id === "@/lib/prompt/theme-planner") return plannerMod.exports;
      throw new Error(`Unexpected plan route dependency: ${id}`);
    }, mod, mod.exports);
    return mod.exports.POST;
  }

  const makeReq = () =>
    new Request("https://sticker.example/api/themes/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idea: "程序员改Bug日常", gridSize: "3x3", captionMode: "zh", tone: "funny" }),
    });

  // 1. Anonymous rejected with 401
  const anonRes = await loadPlanRoute(true)(makeReq());
  assert.equal(anonRes.status, 401);

  // 2. Unconfigured LLM returns 503 with LLM_NOT_CONFIGURED
  const savedEnhanceKey = process.env.LLM_ENHANCE_API_KEY;
  const savedPlanKey = process.env.LLM_THEME_PLAN_API_KEY;
  delete process.env.LLM_ENHANCE_API_KEY;
  delete process.env.LLM_THEME_PLAN_API_KEY;
  try {
    const unconfRes = await loadPlanRoute(false)(makeReq());
    assert.equal(unconfRes.status, 503);
    assert.equal((await unconfRes.json()).code, "LLM_NOT_CONFIGURED");
  } finally {
    if (savedEnhanceKey !== undefined) process.env.LLM_ENHANCE_API_KEY = savedEnhanceKey;
    if (savedPlanKey !== undefined) process.env.LLM_THEME_PLAN_API_KEY = savedPlanKey;
  }

  // 3. parseThemePlanResponse handles fenced JSON cleanly
  const sampleJson = "```json\n" + JSON.stringify({
    slots: Array.from({ length: 9 }, (_, i) => ({
      pose: `coding pose ${i}`,
      poseZh: `狂敲键盘修第${i}个Bug`,
      captionZh: `修Bug${i}`,
      captionEn: `Fix ${i}`,
    })),
  }) + "\n```";
  const parsedSlots = plannerMod.exports.parseThemePlanResponse(sampleJson, {
    gridSize: "3x3",
    captionMode: "zh",
    locale: "zh",
  });
  assert.equal(parsedSlots.length, 9);
  assert.equal(parsedSlots[0].customPose, "狂敲键盘修第0个Bug");
  assert.equal(parsedSlots[0].caption, "修Bug0");
});

test("themes generate one sheet and derive story mode and close-up framing on the server", async () => {
  for (const [themeId, gridSize, expectedMode] of [
    ["story-flip", "4x4", "flip"], ["story-comic", "3x3", "comic"], ["office-worker", "3x3", undefined],
    ["reaction-faces", "3x3", undefined], ["comfort-cheer", "4x4", undefined], ["family-check-in", "3x3", undefined],
  ]) {
    let requests = 0;
    const { post, state } = fixture(async () => {
      requests++;
      return { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" };
    }, { buildPrompt(input) {
      assert.equal(input.storyMode, expectedMode);
      assert.equal(Boolean(input.faceCloseUp), themeId === "reaction-faces");
      assert.equal(input.slots.length, gridSize === "4x4" ? 16 : 9);
      return "one sheet";
    } });
    const response = await post(new Request("https://sticker.example/api/packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize, styleId: "test", themeId, captionMode: "zh", userPrompt: "a cat", references: [],
        storyMode: "untrusted",
        faceCloseUp: themeId !== "reaction-faces",
      }),
    }));
    assert.equal(response.status, 201);
    assert.equal(state.pack.themeId, themeId);
    assert.equal(state.holds, 1);
    assert.equal(requests, 1);
  }
});

test("POST /api/packs rejects legacy animated themeIds without charging credits", async () => {
  const { post, state } = fixture(async () => assert.fail("AI must not run"));
  for (const themeId of ["anim-sprite-9", "anim-sprite-16", "anim-sprite-dual", "anim-sprite-quad"]) {
    const res = await post(
      new Request("https://sticker.example/api/packs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          gridSize: "3x3",
          styleId: "test",
          themeId,
          captionMode: "zh",
          userPrompt: "cute cat",
          references: [],
        }),
      })
    );
    assert.equal(res.status, 400);
  }
  assert.equal(state.holds, 0);
});

test("pack generation checks the displayed author before creating or charging for a pack", async () => {
  const { post, state } = fixture(async () => ({
    imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png",
  }));
  const clientRequestId = crypto.randomUUID();
  const submit = expectedUserId => post(new Request("https://sticker.example/api/packs", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      expectedUserId, clientRequestId, gridSize: "3x3", styleId: "test", themeId: "test",
      captionMode: "none", userPrompt: "cat", references: [],
    }),
  }));

  const changed = await submit("user-b");
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, "ACCOUNT_CHANGED");
  assert.equal((await submit("")).status, 400);
  assert.equal(state.holds, 0);
  assert.equal(state.packs.size, 0);
  assert.equal((await submit("user-a")).status, 201);
  assert.equal(state.holds, 1);
  assert.equal(state.pack.userId, "user-a");
  assert.equal((await submit("user-b")).status, 409, "a duplicate also needs the original author");
  assert.equal(state.holds, 1);
});

test("POST /api/packs deduplicates retries by user-scoped clientRequestId without double charging", async () => {
  const clientRequestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const idUserA = await derivePackIdFromRequest("user-a", clientRequestId);
  const idUserB = await derivePackIdFromRequest("user-b", clientRequestId);
  assert.match(idUserA, UUID_RE);
  assert.notEqual(idUserA, idUserB);
  assert.equal(idUserA, await derivePackIdFromRequest("user-a", clientRequestId.toUpperCase()));

  let aiCalls = 0;
  const { post, state } = fixture(async () => {
    aiCalls++;
    return { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" };
  });

  const makeReq = (reqId) =>
    new Request("https://sticker.example/api/packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId: reqId,
        gridSize: "3x3",
        styleId: "test",
        themeId: "test",
        captionMode: "none",
        userPrompt: "fixture",
        references: [],
      }),
    });

  // First submission succeeds and charges once.
  const first = await post(makeReq(clientRequestId));
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.packId, idUserA);
  assert.equal(state.holds, 1);
  assert.equal(state.balance, 85);
  assert.equal(aiCalls, 1);

  // Lost-response retry with the same clientRequestId returns the existing completed pack with no extra charge or AI call.
  const retry = await post(makeReq(clientRequestId));
  assert.equal(retry.status, 200);
  const retryBody = await retry.json();
  assert.equal(retryBody.deduplicated, true);
  assert.equal(retryBody.packId, idUserA);
  assert.equal(retryBody.pack.status, "COMPLETED");
  assert.match(retryBody.pack.masterImageUrl, /signature=test-only/);
  assert.equal(state.holds, 1);
  assert.equal(state.balance, 85);
  assert.equal(aiCalls, 1);

  // Explicit new generation (fresh clientRequestId) creates a second pack and charges normally.
  const second = await post(makeReq("11111111-2222-4333-8444-555555555555"));
  assert.equal(second.status, 201);
  assert.equal(state.holds, 2);
  assert.equal(state.balance, 70);
  assert.equal(aiCalls, 2);
});

test("a concurrent retry recovers the accepted pack even when the first hold drains the wallet", async () => {
  const clientRequestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const bothChecked = Promise.withResolvers();
  let reads = 0;
  let generations = 0;
  const { post, state } = fixture(async () => {
    generations++;
    return { imageBytes: new Uint8Array([1]), mimeType: "image/png" };
  }, {
    balance: 15,
    getRef: async () => {
      // Neither request can hold credits until both have missed the initial lookup.
      if (++reads === 2) bothChecked.resolve();
      await bothChecked.promise;
      return new Blob(["fixture"], { type: "image/jpeg" });
    },
  });
  const submit = (id) => post(request(undefined, { clientRequestId: id }));
  const responses = await Promise.all([submit(clientRequestId), submit(clientRequestId)]);
  const accepted = responses.find((response) => response.status === 201);
  const retry = responses.find((response) => response !== accepted);
  assert.ok(accepted);
  assert.ok([200, 202].includes(retry.status), `unexpected retry status ${retry.status}`);
  const recovered = await retry.json();
  assert.equal(recovered.deduplicated, true);
  assert.equal(recovered.packId, (await accepted.json()).packId);
  assert.equal(recovered.remainingBalance, 0);
  const fresh = await submit("11111111-2222-4333-8444-555555555555");
  assert.equal(fresh.status, 402);
  assert.equal((await fresh.json()).code, "INSUFFICIENT_CREDITS");
  assert.equal(state.balance, 0);
  assert.equal(state.holds, 1);
  assert.equal(state.packs.size, 1);
  assert.equal(generations, 1);
});

test("POST /api/packs returns 202 when clientRequestId matches an in-flight pack or races on insert", async () => {
  const clientRequestId = "99999999-8888-4777-8666-555555555555";
  const { post, state } = fixture(
    () => assert.fail("AI must not run for concurrent duplicate"),
    { skipPrecheck: true, simulateConcurrentInsert: true }
  );

  const res = await post(
    new Request("https://sticker.example/api/packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientRequestId,
        gridSize: "3x3",
        styleId: "test",
        themeId: "test",
        captionMode: "none",
        userPrompt: "fixture",
        references: [],
      }),
    })
  );
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.deduplicated, true);
  assert.equal(body.pack.status, "PROCESSING");
  assert.equal(state.holds, 0);
  assert.equal(state.balance, 100);
});

test("POST /api/packs stores WebP and JPEG masters with matching extension and Content-Type, defaulting to 2K resolution", async () => {
  const uploads = [];
  const resolutions = [];
  const { post } = fixture(
    async (req) => {
      resolutions.push(req.resolution);
      return uploads.length === 0
        ? { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" }
        : { imageBytes: new Uint8Array([4, 5, 6]), mimeType: "image/jpeg" };
    },
    {
      uploadBufferToR2: async (params) => {
        uploads.push(params);
        return `https://sticker.example/media/${params.key}`;
      },
    }
  );

  const webpRes = await post(request());
  assert.equal(webpRes.status, 201);
  assert.match(uploads[0].key, /^packs\/user-a\/[0-9a-f-]+\/master\.webp$/);
  assert.equal(uploads[0].contentType, "image/webp");

  const jpegRes = await post(request());
  assert.equal(jpegRes.status, 201);
  assert.match(uploads[1].key, /^packs\/user-a\/[0-9a-f-]+\/master\.jpg$/);
  assert.equal(uploads[1].contentType, "image/jpeg");

  assert.deepEqual(resolutions, ["2K", "2K"]);
});

test("POST /api/packs forwards valid captionFontId to prompt builder and rejects unknown font IDs before charging", async () => {
  const seenFontIds = [];
  const { post, state } = fixture(
    async () => ({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/png" }),
    {
      buildPrompt: (input) => {
        seenFontIds.push(input.captionFontId);
        return `prompt:${input.captionFontId}`;
      },
    }
  );

  const badRes = await post(
    new Request("https://sticker.example/api/packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "test",
        themeId: "test",
        captionMode: "zh",
        captionFontId: "comic-unknown",
        userPrompt: "fixture",
        references: [],
      }),
    })
  );
  assert.equal(badRes.status, 400);
  assert.equal(state.holds, 0);

  const okRes = await post(
    new Request("https://sticker.example/api/packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gridSize: "3x3",
        styleId: "test",
        themeId: "test",
        captionMode: "zh",
        captionFontId: "handwritten",
        userPrompt: "fixture",
        references: [],
      }),
    })
  );
  assert.equal(okRes.status, 201);
  assert.deepEqual(seenFontIds, ["handwritten"]);
});

test("OpenAIRelayImageProvider defaults to background=transparent on native models, supports opaque opt-out, coerces jpeg to webp, and falls back on 400", async () => {
  const mediaMod = await import("../src/lib/storage/media.ts");
  const relaySrc = fs.readFileSync(new URL("../src/lib/ai/openai-relay.ts", import.meta.url), "utf8");
  const relayCompiled = ts.transpileModule(relaySrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const relayMod = { exports: {} };
  compileFunction(relayCompiled, ["require", "module", "exports"])(id => {
    if (id === "node:buffer") return { Buffer };
    if (id === "../storage/media") return mediaMod;
    throw new Error(`Unexpected openai-relay dependency: ${id}`);
  }, relayMod, relayMod.exports);
  const { OpenAIRelayImageProvider, isOpenAIImagesTransparentEnabled } = relayMod.exports;

  // Defaults to transparent when AI_IMAGE_BACKGROUND is unset on OpenAI /images/* models
  assert.equal(
    isOpenAIImagesTransparentEnabled({
      AI_IMAGE_PROVIDER: "openai",
      AI_IMAGE_MODEL: "gpt-image-1",
    }),
    true
  );
  assert.equal(
    isOpenAIImagesTransparentEnabled({
      AI_IMAGE_PROVIDER: "openai-relay",
      AI_IMAGE_MODEL: "gpt-image-1.5",
    }),
    true
  );
  // Explicit opaque / non-transparent setting disables transparent background
  assert.equal(
    isOpenAIImagesTransparentEnabled({
      AI_IMAGE_BACKGROUND: "opaque",
      AI_IMAGE_PROVIDER: "openai",
      AI_IMAGE_MODEL: "gpt-image-1",
    }),
    false
  );
  // Non-native-alpha models (custom non-gpt-image relay models, DALL-E) stay opaque even by default
  assert.equal(
    isOpenAIImagesTransparentEnabled({
      AI_IMAGE_PROVIDER: "openai-relay",
      AI_IMAGE_MODEL: "custom-opaque-model",
    }),
    false
  );
  assert.equal(
    isOpenAIImagesTransparentEnabled({
      AI_IMAGE_BACKGROUND: "transparent",
      AI_IMAGE_PROVIDER: "openai-relay",
      AI_IMAGE_MODEL: "custom-opaque-model",
    }),
    false
  );
  assert.equal(
    isOpenAIImagesTransparentEnabled({
      AI_IMAGE_PROVIDER: "openai",
      AI_IMAGE_MODEL: "dall-e-3",
    }),
    false
  );

  const savedEnv = {
    AI_IMAGE_PROVIDER: process.env.AI_IMAGE_PROVIDER,
    AI_IMAGE_API_BASE: process.env.AI_IMAGE_API_BASE,
    AI_IMAGE_API_KEY: process.env.AI_IMAGE_API_KEY,
    AI_IMAGE_MODEL: process.env.AI_IMAGE_MODEL,
    AI_IMAGE_BACKGROUND: process.env.AI_IMAGE_BACKGROUND,
    AI_IMAGE_OUTPUT_FORMAT: process.env.AI_IMAGE_OUTPUT_FORMAT,
    AI_IMAGE_SIZE: process.env.AI_IMAGE_SIZE,
  };
  const origFetch = globalThis.fetch;

  try {
    process.env.AI_IMAGE_PROVIDER = "openai";
    process.env.AI_IMAGE_API_BASE = "https://mock-openai.local/v1";
    process.env.AI_IMAGE_API_KEY = "test-key";
    process.env.AI_IMAGE_MODEL = "gpt-image-1";
    delete process.env.AI_IMAGE_BACKGROUND;
    process.env.AI_IMAGE_OUTPUT_FORMAT = "jpeg";
    process.env.AI_IMAGE_SIZE = "1024x1024";

    const calls = [];
    // Minimal 1x1 PNG header bytes so resolveImageMimeType detects image/png
    const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
    globalThis.fetch = async (url, init) => {
      const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ url: String(url), body: parsedBody });
      // Reject the second request that includes background to verify automatic 400 fallback
      if (calls.length === 2 && parsedBody?.background === "transparent") {
        return new Response("Unknown parameter: background", { status: 400 });
      }
      return Response.json({ output_format: "png", data: [{ b64_json: pngB64 }] });
    };

    const provider = new OpenAIRelayImageProvider();
    assert.equal(provider.nativeTransparentBackground, true);

    // 1. Grid generation sends background="transparent" by default and coerces jpeg -> webp
    await provider.generateGrid({
      prompt: "sticker grid",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.background, "transparent");
    assert.equal(calls[0].body.output_format, "webp");

    // 2. On 400 rejecting background, automatically retries at the same size without background
    //    and switches to opaqueFallbackPrompt so the model paints pure #FFFFFF instead of a colored backdrop.
    await provider.generateGrid({
      prompt: "sticker grid transparent prompt",
      opaqueFallbackPrompt: "sticker grid solid #FFFFFF fallback prompt",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
    });
    assert.equal(calls.length, 3);
    assert.equal(calls[1].body.background, "transparent");
    assert.equal(calls[1].body.prompt, "sticker grid transparent prompt");
    assert.equal(calls[2].body.background, undefined);
    assert.equal(calls[2].body.prompt, "sticker grid solid #FFFFFF fallback prompt");
    assert.equal(calls[2].body.size, "1024x1024");

    // 3. Store banner asset never requests background="transparent"
    await provider.generateAsset({
      kind: "banner",
      prompt: "colorful banner",
      aspectRatio: "16:9",
      resolution: "1K",
      referenceImages: [],
    });
    assert.equal(calls[3].body.background, undefined);

    // 4. Character lookbook requests background="transparent" by default
    await provider.generateLook({
      mode: "style_grid_2x2",
      prompt: "character lookbook",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    });
    assert.equal(calls[4].body.background, "transparent");
    assert.equal(calls[4].body.output_format, "webp");
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("MockImageProvider defaults to transparent SVG for grids, covers/icons, and looks while keeping banners opaque", async () => {
  const mockSrc = fs.readFileSync(new URL("../src/lib/ai/mock-provider.ts", import.meta.url), "utf8");
  const mockCompiled = ts.transpileModule(mockSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mockMod = { exports: {} };
  compileFunction(mockCompiled, ["require", "module", "exports"])(() => {
    throw new Error("Unexpected mock-provider dependency");
  }, mockMod, mockMod.exports);
  const { MockImageProvider, isMockTransparentEnabled } = mockMod.exports;

  assert.equal(isMockTransparentEnabled({}), true);
  assert.equal(isMockTransparentEnabled({ AI_IMAGE_BACKGROUND: "transparent" }), true);
  assert.equal(isMockTransparentEnabled({ AI_IMAGE_BACKGROUND: "opaque" }), false);

  const savedBg = process.env.AI_IMAGE_BACKGROUND;
  const origSetTimeout = globalThis.setTimeout;
  try {
    delete process.env.AI_IMAGE_BACKGROUND;
    globalThis.setTimeout = (fn, _ms, ...args) => origSetTimeout(fn, 0, ...args);

    const provider = new MockImageProvider();
    assert.equal(provider.nativeTransparentBackground, true);

    const decode = (res) => new TextDecoder().decode(res.imageBytes);

    const gridSvg = decode(await provider.generateGrid({
      prompt: "cute cat",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
    }));
    assert.doesNotMatch(gridSvg, /<rect[^>]*fill="#FFFFFF"/i);

    const opaqueGridSvg = decode(await provider.generateGrid({
      prompt: "cute cat",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
      background: "opaque",
    }));
    assert.match(opaqueGridSvg, /<rect[^>]*fill="#FFFFFF"/i);

    const coverSvg = decode(await provider.generateAsset({
      kind: "cover",
      prompt: "cover",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    }));
    assert.doesNotMatch(coverSvg, /<rect[^>]*fill="#FFFFFF"/i);

    const iconSvg = decode(await provider.generateAsset({
      kind: "icon",
      prompt: "icon",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    }));
    assert.doesNotMatch(iconSvg, /<rect[^>]*fill="#FFFFFF"/i);

    const bannerSvg = decode(await provider.generateAsset({
      kind: "banner",
      prompt: "banner",
      aspectRatio: "16:9",
      resolution: "1K",
      referenceImages: [],
    }));
    assert.match(bannerSvg, /fill="url\(#sky\)"/);

    const lookSvg = decode(await provider.generateLook({
      mode: "style_grid_2x2",
      prompt: "look",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    }));
    assert.doesNotMatch(lookSvg, /<rect[^>]*fill="#FFFFFF"/i);

    const refineSvg = decode(await provider.generateLook({
      mode: "single_refine",
      prompt: "refine",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    }));
    assert.doesNotMatch(refineSvg, /<rect[^>]*fill="#FFFFFF"/i);

    process.env.AI_IMAGE_BACKGROUND = "opaque";
    assert.equal(provider.nativeTransparentBackground, false);
    const envOpaqueLookSvg = decode(await provider.generateLook({
      mode: "single_refine",
      prompt: "refine",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    }));
    assert.match(envOpaqueLookSvg, /<rect[^>]*fill="#FFFFFF"/i);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    if (savedBg === undefined) delete process.env.AI_IMAGE_BACKGROUND;
    else process.env.AI_IMAGE_BACKGROUND = savedBg;
  }
});

test("OpenAIRelayImageProvider fails fast on 502/503 without retrying and preserves transparent/webp on size-only 400 fallback", async () => {
  const relaySrc = fs.readFileSync(new URL("../src/lib/ai/openai-relay.ts", import.meta.url), "utf8");
  const relayCompiled = ts.transpileModule(relaySrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mediaMod = await import("../src/lib/storage/media.ts");
  const relayMod = { exports: {} };
  compileFunction(relayCompiled, ["require", "module", "exports"])(
    (id) => {
      if (id === "node:buffer") return { Buffer };
      if (id === "../storage/media") return mediaMod;
      throw new Error(`Unexpected openai-relay dependency: ${id}`);
    },
    relayMod,
    relayMod.exports
  );
  const { OpenAIRelayImageProvider, clearRelayCapabilityCache } = relayMod.exports;

  const savedEnv = {
    AI_IMAGE_PROVIDER: process.env.AI_IMAGE_PROVIDER,
    AI_IMAGE_API_BASE: process.env.AI_IMAGE_API_BASE,
    AI_IMAGE_API_KEY: process.env.AI_IMAGE_API_KEY,
    AI_IMAGE_MODEL: process.env.AI_IMAGE_MODEL,
    AI_IMAGE_BACKGROUND: process.env.AI_IMAGE_BACKGROUND,
    AI_IMAGE_OUTPUT_FORMAT: process.env.AI_IMAGE_OUTPUT_FORMAT,
    AI_IMAGE_SIZE: process.env.AI_IMAGE_SIZE,
  };
  const origFetch = globalThis.fetch;

  try {
    clearRelayCapabilityCache();
    process.env.AI_IMAGE_PROVIDER = "openai";
    process.env.AI_IMAGE_API_BASE = "https://mock-openai.local/v1";
    process.env.AI_IMAGE_API_KEY = "test-key";
    process.env.AI_IMAGE_MODEL = "gpt-image-1";
    delete process.env.AI_IMAGE_BACKGROUND;
    delete process.env.AI_IMAGE_OUTPUT_FORMAT;
    delete process.env.AI_IMAGE_SIZE;

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngB64 = Buffer.from(pngBytes).toString("base64");
    const provider = new OpenAIRelayImageProvider();

    // 1. Upstream 502/503 fails immediately after a single attempt (no transient retries)
    let gatewayAttempts = 0;
    globalThis.fetch = async () => {
      gatewayAttempts++;
      return new Response(
        JSON.stringify({ error: { type: "gateway_error", message: "The upstream service could not be reached." } }),
        { status: 502 }
      );
    };
    await assert.rejects(
      () =>
        provider.generateGrid({
          prompt: "orange cat stickers",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [{ image: new Blob([pngBytes], { type: "image/png" }), role: "character" }],
        }),
      /Images endpoint failed \(502\)/
    );
    assert.equal(gatewayAttempts, 1);

    let unavailableAttempts = 0;
    globalThis.fetch = async () => {
      unavailableAttempts++;
      return new Response("Service Unavailable", { status: 503 });
    };
    await assert.rejects(
      () =>
        provider.generateGrid({
          prompt: "orange cat stickers",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        }),
      /Images endpoint failed \(503\)/
    );
    assert.equal(unavailableAttempts, 1);

    // 2. Non-transient 401 fails immediately without retrying
    let authAttempts = 0;
    globalThis.fetch = async () => {
      authAttempts++;
      return new Response("Unauthorized", { status: 401 });
    };
    await assert.rejects(
      () =>
        provider.generateGrid({
          prompt: "test",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        }),
      /Images endpoint failed \(401\)/
    );
    assert.equal(authAttempts, 1);

    // 3. Size-only 400 rejection on a non-gpt-image-1 relay model skips straight from 1536x1536 to 1024x1024
    //    while keeping background="transparent" & output_format="webp", and caches the rejected size for subsequent calls.
    process.env.AI_IMAGE_MODEL = "custom-relay-hd";
    const sizeCalls = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sizeCalls.push(body);
      if (body.size === "1536x1536") {
        return new Response(
          JSON.stringify({ error: { message: "Invalid value: '1536x1536'. Supported size values are '1024x1024'." } }),
          { status: 400 }
        );
      }
      return Response.json({ output_format: "webp", data: [{ b64_json: pngB64 }] });
    };

    await provider.generateGrid({
      prompt: "size fallback test",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
    });
    assert.equal(sizeCalls.length, 2);
    assert.equal(sizeCalls[0].size, "1536x1536");
    assert.equal(sizeCalls[0].background, "transparent");
    assert.equal(sizeCalls[1].size, "1024x1024");
    assert.equal(sizeCalls[1].background, "transparent");
    assert.equal(sizeCalls[1].output_format, "webp");

    // Second call hits capability cache and skips 1536x1536 immediately (only 1 network call).
    await provider.generateGrid({
      prompt: "size cache hit test",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "3x3",
      referenceImages: [],
    });
    assert.equal(sizeCalls.length, 3);
    assert.equal(sizeCalls[2].size, "1024x1024");
    process.env.AI_IMAGE_MODEL = "gpt-image-1";

    // 4. Aborted signal stops immediately without retrying
    const controller = new AbortController();
    let abortAttempts = 0;
    globalThis.fetch = async () => {
      abortAttempts++;
      controller.abort(new Error("user cancelled"));
      return new Response("Bad Gateway", { status: 502 });
    };
    await assert.rejects(() =>
      provider.generateGrid({
        signal: controller.signal,
        prompt: "aborted",
        aspectRatio: "1:1",
        resolution: "2K",
        gridSize: "3x3",
        referenceImages: [],
      })
    );
    assert.equal(abortAttempts, 1);
  } finally {
    clearRelayCapabilityCache();
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("OpenAIRelayImageProvider allows slow 80s /images/edits to succeed in one shot without per-attempt cutoff, and keeps fast gpt-image defaults", async (t) => {
  const relaySrc = fs.readFileSync(new URL("../src/lib/ai/openai-relay.ts", import.meta.url), "utf8");
  const relayCompiled = ts.transpileModule(relaySrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mediaMod = await import("../src/lib/storage/media.ts");
  const relayMod = { exports: {} };
  compileFunction(relayCompiled, ["require", "module", "exports"])(
    (id) => {
      if (id === "node:buffer") return { Buffer };
      if (id === "../storage/media") return mediaMod;
      throw new Error(`Unexpected openai-relay dependency: ${id}`);
    },
    relayMod,
    relayMod.exports
  );
  const { OpenAIRelayImageProvider, clearRelayCapabilityCache } = relayMod.exports;

  const envKeys = [
    "AI_IMAGE_PROVIDER",
    "AI_IMAGE_API_BASE",
    "AI_IMAGE_API_KEY",
    "AI_IMAGE_MODEL",
    "AI_IMAGE_FAST_MODEL",
    "AI_IMAGE_QUALITY",
    "AI_IMAGE_SIZE",
    "AI_IMAGE_BACKGROUND",
    "AI_IMAGE_OUTPUT_FORMAT",
  ];
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  const origFetch = globalThis.fetch;

  try {
    clearRelayCapabilityCache();
    for (const k of envKeys) delete process.env[k];
    process.env.AI_IMAGE_PROVIDER = "openai";
    process.env.AI_IMAGE_API_BASE = "https://mock-relay.local/v1";
    process.env.AI_IMAGE_API_KEY = "test-key";
    process.env.AI_IMAGE_MODEL = "gpt-image-1.5";

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngB64 = Buffer.from(pngBytes).toString("base64");
    const provider = new OpenAIRelayImageProvider();

    // 1. gpt-image-* skips invalid 2048x2048 directly to 1024x1024 and defaults to medium (grid) / low (look)
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return Response.json({ output_format: "webp", data: [{ b64_json: pngB64 }] });
    };

    await provider.generateGrid({
      prompt: "fast grid",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "4x4",
      referenceImages: [],
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://mock-relay.local/v1/images/generations");
    assert.equal(calls[0].body.size, "1024x1024");
    assert.equal(calls[0].body.quality, "medium");

    process.env.AI_IMAGE_FAST_MODEL = "gpt-image-1-mini";
    await provider.generateLook({
      mode: "style_grid_2x2",
      prompt: "fast look",
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: [],
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body.model, "gpt-image-1-mini");
    assert.equal(calls[1].body.quality, "low");
    delete process.env.AI_IMAGE_FAST_MODEL;

    // 2. Always stays on /images/* and never calls /chat/completions
    const strictUrls = [];
    globalThis.fetch = async (url) => {
      strictUrls.push(String(url));
      return new Response("Not Found", { status: 404 });
    };
    await assert.rejects(
      () =>
        provider.generateGrid({
          prompt: "strict images",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        }),
      /Images endpoint failed \(404\)/
    );
    assert.deepEqual(strictUrls, ["https://mock-relay.local/v1/images/generations"]);

    // 3. Regression check: an 80-second /images/edits call must NOT be aborted at 55s and must succeed in 1 attempt.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const callerController = new AbortController();
    let editAttempts = 0;
    let passedSignal;
    globalThis.fetch = async (url, init) => {
      editAttempts++;
      passedSignal = init?.signal;
      assert.equal(String(url), "https://mock-relay.local/v1/images/edits");
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          resolve(Response.json({ output_format: "webp", data: [{ b64_json: pngB64 }] }));
        }, 80_000);
        init?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(init.signal.reason ?? new Error("Aborted"));
          },
          { once: true }
        );
      });
    };

    const pendingSlowEdit = provider.generateGrid({
      signal: callerController.signal,
      prompt: "slow 80s edit",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "4x4",
      referenceImages: [{ image: new Blob([pngBytes], { type: "image/png" }), role: "character" }],
    });
    // Advance past the old 55s cutoff; request must still be active and untouched
    t.mock.timers.tick(55_000);
    assert.equal(editAttempts, 1);
    assert.equal(passedSignal, callerController.signal);
    assert.equal(passedSignal.aborted, false);
    // Complete at 80s in one shot
    t.mock.timers.tick(25_000);
    const slowEditResult = await pendingSlowEdit;
    assert.equal(editAttempts, 1);
    assert.equal(slowEditResult.mimeType, "image/png");

    // 4. Official gpt-image-2.5-flare defaults to 1536x1536 + quality=medium, normalizes deprecated
    //    AI_IMAGE_SIZE=2048x2048 to 1536x1536, honors AI_IMAGE_SIZE=none, and emits non-secret diagnostics.
    t.mock.timers.reset();
    clearRelayCapabilityCache();
    process.env.AI_IMAGE_MODEL = "gpt-image-2.5-flare";
    delete process.env.AI_IMAGE_SIZE;
    let seenDefaultForm = null;
    globalThis.fetch = async (url, init) => {
      seenDefaultForm = await new Request(url, init).formData();
      return Response.json({ output_format: "webp", data: [{ b64_json: pngB64 }] });
    };
    await provider.generateGrid({
      prompt: "flare default test",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "4x4",
      referenceImages: [{ image: new Blob([pngBytes], { type: "image/png" }), role: "character" }],
    });
    assert.equal(seenDefaultForm.get("size"), "1536x1536");
    assert.equal(seenDefaultForm.get("quality"), "medium");

    // Deprecated AI_IMAGE_SIZE=2048x2048 is normalized to 1536x1536 (never sent as 2048x2048)
    process.env.AI_IMAGE_SIZE = "2048x2048";
    let seenNormalizedForm = null;
    globalThis.fetch = async (url, init) => {
      seenNormalizedForm = await new Request(url, init).formData();
      return Response.json({ output_format: "webp", data: [{ b64_json: pngB64 }] });
    };
    await provider.generateGrid({
      prompt: "flare clamp 2048 test",
      aspectRatio: "1:1",
      resolution: "2K",
      gridSize: "4x4",
      referenceImages: [{ image: new Blob([pngBytes], { type: "image/png" }), role: "character" }],
    });
    assert.equal(seenNormalizedForm.get("size"), "1536x1536");

    // AI_IMAGE_SIZE=none omits `size`, and custom non-official model omits `quality`
    process.env.AI_IMAGE_MODEL = "custom-relay-model";
    process.env.AI_IMAGE_SIZE = "none";
    let seenForm = null;
    globalThis.fetch = async (url, init) => {
      seenForm = await new Request(url, init).formData();
      return new Response("upstream rejected edit", {
        status: 502,
        headers: { "x-request-id": "req-aerial-123" },
      });
    };
    await assert.rejects(
      () =>
        provider.generateGrid({
          prompt: "aerial edit test",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [{ image: new Blob([pngBytes], { type: "image/png" }), role: "character" }],
        }),
      (err) => {
        assert.match(err.message, /Images endpoint failed \(502\)/);
        assert.match(err.message, /\/images\/edits/);
        assert.match(err.message, /model=custom-relay-model/);
        assert.match(err.message, /size=omitted/);
        assert.match(err.message, /refs=1\(image\/png,1KB\)/);
        assert.match(err.message, /reqId=req-aerial-123/);
        assert.doesNotMatch(err.message, /quality=/);
        assert.doesNotMatch(err.message, /test-key/);
        return true;
      }
    );
    assert.equal(seenForm.get("quality"), null);
    assert.equal(seenForm.get("size"), null);
    assert.equal(seenForm.get("model"), "custom-relay-model");
    delete process.env.AI_IMAGE_SIZE;
  } finally {
    t.mock.timers.reset();
    clearRelayCapabilityCache();
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("POST /api/packs supports AI_IMAGE_RESOLUTION=1K and emits Server-Timing headers", async () => {
  const savedRes = process.env.AI_IMAGE_RESOLUTION;
  process.env.AI_IMAGE_RESOLUTION = "1K";
  try {
    const resolutions = [];
    const { post } = fixture(async (req) => {
      resolutions.push(req.resolution);
      return { imageBytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" };
    });
    const res = await post(request());
    assert.equal(res.status, 201);
    assert.deepEqual(resolutions, ["1K"]);
    const timing = res.headers.get("Server-Timing") ?? "";
    assert.match(timing, /prep;dur=\d+/);
    assert.match(timing, /ai;dur=\d+/);
    assert.match(timing, /storage;dur=\d+/);
    assert.match(timing, /total;dur=\d+/);
  } finally {
    if (savedRes === undefined) delete process.env.AI_IMAGE_RESOLUTION;
    else process.env.AI_IMAGE_RESOLUTION = savedRes;
  }
});
