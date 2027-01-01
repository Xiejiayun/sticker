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
import * as styles from "../src/config/styles.ts";
import * as accessControl from "../src/lib/access-control.ts";
import * as packRequestId from "../src/lib/pack-request-id.ts";
import * as media from "../src/lib/storage/media.ts";
import * as studioRequest from "../src/lib/studio-request.ts";
import {
  filterDraftLockedAnchorForUser,
  readStudioDraft,
  writeStudioDraft,
} from "../src/lib/studio-draft.ts";

const require = createRequire(import.meta.url);
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

function loadTs(relPath, mocks = {}) {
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

const lookBuilder = loadTs("src/lib/prompt/look-builder.ts", {
  "@/config/styles": styles,
});

const gridBuilder = loadTs("src/lib/prompt/builder.ts", {
  "@/config/captions.mjs": await import("../src/config/captions.mjs"),
  "@/config/fonts": await import("../src/config/fonts.ts"),
  "@/config/markets": loadTs("src/config/markets.ts", {
    "@/config/captions.mjs": await import("../src/config/captions.mjs"),
  }),
  "@/config/styles": styles,
});

test("look-builder picks 4 diverse compare styles and builds prompts for all 3 lookbook modes", () => {
  const compared = lookBuilder.pickDefaultCompareStyleIds("pixel-retro", [
    "chibi-handdrawn",
    "3d-blindbox",
  ]);
  assert.equal(compared.length, 4);
  assert.equal(compared[0], "pixel-retro");
  assert.equal(new Set(compared).size, 4);

  const stylePrompt = lookBuilder.buildCharacterLookPrompt({
    mode: "style_grid_2x2",
    styleId: "chibi-handdrawn",
    candidateStyleIds: ["chibi-handdrawn", "3d-blindbox", "watercolor-cute", "doodle-meme"],
    subjectDescription: "A chubby orange tabby cat with a red scarf",
    referenceRoles: ["pet"],
  });
  assert.match(stylePrompt, /2 rows and 2 columns/);
  assert.match(stylePrompt, /Pure #FFFFFF|#FFFFFF/i);
  assert.match(stylePrompt, /Chibi Hand-Drawn/);
  assert.match(stylePrompt, /3D Blind Box/);
  assert.match(stylePrompt, /Soft Watercolor/);
  assert.match(stylePrompt, /Meme Doodle/);
  assert.match(stylePrompt, /Reference Image 1: Use as original pet/);
  assert.match(stylePrompt, /PRIORITY RULE \(PHOTO-FIRST\)/);
  assert.match(stylePrompt, /FUSION RULE \(PHOTO PRIMARY \+ DESCRIPTION SECONDARY\)/);
  assert.match(stylePrompt, /CONFLICT RESOLUTION/);

  const variantPrompt = lookBuilder.buildCharacterLookPrompt({
    mode: "variant_grid_2x2",
    styleId: "3d-blindbox",
    subjectDescription: "A chubby orange tabby cat",
    referenceRoles: [],
  });
  assert.match(variantPrompt, /SAME locked art style/);
  assert.match(variantPrompt, /QUADRANT DESIGN VARIATIONS/);
  assert.match(variantPrompt, /\[CHARACTER \/ SUBJECT DESCRIPTION\]/);
  assert.doesNotMatch(variantPrompt, /PHOTO-FIRST|SUPPLEMENTARY DESCRIPTION/);

  const refinePrompt = lookBuilder.buildCharacterLookPrompt({
    mode: "single_refine",
    styleId: "3d-blindbox",
    subjectDescription: "A chubby orange tabby cat",
    referenceRoles: ["character_anchor", "pet"],
    quickTweakIds: ["bigger-eyes", "bolder-outlines"],
    tweakInstruction: "Change scarf to mint green",
  });
  assert.match(refinePrompt, /NOT a grid/);
  assert.match(refinePrompt, /Reference Image 1: Use as BASE CHARACTER LOOK TO MODIFY/);
  assert.match(refinePrompt, /SUPPLEMENTARY DESCRIPTION — SECONDARY CONTEXT ONLY/);
  assert.match(refinePrompt, /Change scarf to mint green/);
  assert.match(refinePrompt, /eyes noticeably larger/);

  const transparentStylePrompt = lookBuilder.buildCharacterLookPrompt({
    mode: "style_grid_2x2",
    styleId: "chibi-handdrawn",
    subjectDescription: "A chubby orange tabby cat",
    referenceRoles: [],
    transparentBackground: true,
  });
  assert.match(transparentStylePrompt, /True transparent background \(RGBA alpha=0\)/);
  assert.match(transparentStylePrompt, /do NOT draw a fake checkerboard pattern/);
  assert.doesNotMatch(transparentStylePrompt, /Solid pure #FFFFFF white background/);

  const transparentRefinePrompt = lookBuilder.buildCharacterLookPrompt({
    mode: "single_refine",
    styleId: "3d-blindbox",
    subjectDescription: "A chubby orange tabby cat",
    referenceRoles: ["character_anchor"],
    transparentBackground: true,
  });
  assert.match(transparentRefinePrompt, /True transparent background \(RGBA alpha=0\)/);
  assert.match(transparentRefinePrompt, /balanced transparent breathing room/);
  assert.doesNotMatch(transparentRefinePrompt, /#FFFFFF/);
});

test("buildStickerGridPrompt gives character_anchor highest-priority visual lock instructions", () => {
  const prompt = gridBuilder.buildStickerGridPrompt({
    styleId: "chibi-handdrawn",
    gridSize: "3x3",
    captionMode: "en",
    subjectDescription: "Orange tabby cat",
    slots: [{ index: 0, pose: "waving hello", caption: "Hi!" }],
    referenceRoles: ["character_anchor", "pet"],
  });
  assert.match(prompt, /Reference Image 1: Use as APPROVED FINAL CHARACTER DESIGN SHEET/);
  assert.match(prompt, /HIGHEST PRIORITY/);
  assert.match(prompt, /Reference Image 2: Use as main pet/);
});

test("R2 look sheet keys are valid, immutable, and owner-scoped", () => {
  const origin = "https://sticker.example.com";
  const key = media.lookSheetKey("user-a", "11111111-2222-4333-8444-555555555555", "webp");
  assert.equal(key, "looks/user-a/11111111-2222-4333-8444-555555555555/sheet.webp");
  assert.equal(media.validObjectKey(key), true);
  assert.equal(media.isImmutableObjectKey(key), true);
  assert.equal(media.mediaCacheControlForKey(key), "private, max-age=3600, immutable");

  const url = media.imageUrl(key, origin);
  assert.equal(media.ownedLookSheet(url, "user-a", origin), true);
  assert.equal(media.ownedLookSheet(url, "user-b", origin), false);
  assert.equal(media.ownedLookSheet(`${url}?signature=abc`, "user-a", origin), false);
});

test("zero-DB-migration lookbook rebate is atomic, single-use, owner-scoped, and restored if pack fails", async (t) => {
  const prevBonus = process.env.CREDITS_SIGNUP_BONUS;
  const prevVip = process.env.CREDITS_VIP_EMAILS;
  process.env.CREDITS_SIGNUP_BONUS = "30";
  process.env.CREDITS_VIP_EMAILS = "";
  t.after(() => {
    if (prevBonus === undefined) delete process.env.CREDITS_SIGNUP_BONUS;
    else process.env.CREDITS_SIGNUP_BONUS = prevBonus;
    if (prevVip === undefined) delete process.env.CREDITS_VIP_EMAILS;
    else process.env.CREDITS_VIP_EMAILS = prevVip;
  });

  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`
    insert into "user" (id, name, email) values
      ('alice', 'Alice', 'alice@example.invalid'),
      ('bob', 'Bob', 'bob@example.invalid');
  `);

  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const credits = loadTs("src/lib/credits.ts", {
    "@/db": db,
    "@/config/pricing": pricing,
    "@/lib/access-control": accessControl,
  });

  const look1 = "abcddcba-2222-4333-8444-555555555551";
  const lookFailed = "abcddcba-2222-4333-8444-555555555552";
  const pack1 = "22222222-3333-4444-8555-666666666661";
  const pack2 = "22222222-3333-4444-8555-666666666662";
  const pack3 = "22222222-3333-4444-8555-666666666663";
  const packBob = "22222222-3333-4444-8555-666666666664";

  // Alice pays 2 credits for look1 (30 -> 28)
  const afterLook = await credits.holdCredits("alice", 2, `look:${look1}`, "Character lookbook 4-style test");
  assert.equal(afterLook, 28);

  // Alice also has a failed/refunded lookFailed (28 -> 26 -> 28)
  await credits.holdCredits("alice", 2, `look:${lookFailed}`, "Character lookbook failed test");
  await credits.addCredits("alice", 2, "REFUND", `look:${lookFailed}`, "Auto refund failed look");
  assert.equal(await credits.getCreditBalance("alice"), 28);

  await t.test("look receipts are read-only, session-scoped and distinguish pending, ready and refunded", async () => {
    const origin = "https://sticker.example";
    let userId = null;
    const stored = new Set();
    const reads = [];
    const route = loadTs("src/app/api/characters/explore/route.ts", {
      "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
      "@/lib/auth": { getServerSession: async () => userId ? { user: { id: userId } } : null },
      "@/lib/studio-request": studioRequest,
      "@/config/pricing": pricing,
      "@/config/styles": styles,
      "@/lib/credits": credits,
      "@/lib/pack-request-id": packRequestId,
      "@/lib/r2": {
        isR2Configured: () => true,
        buildObjectUrl: (key) => media.imageUrl(key, origin),
        referenceExists: async (key) => { reads.push(key); return stored.has(key); },
        getObjectReadUrl: async (url) => url + "?signature=fresh",
      },
      "@/lib/storage/media": media,
      "@/lib/prompt/enhancer": {},
      "@/lib/prompt/look-builder": lookBuilder,
      "@/lib/ai/factory": { getImageProvider: () => assert.fail("Lookup must not generate") },
    });
    const read = (id) => route.GET(new Request(`${origin}/api/characters/explore?lookId=${id}`));
    const ledger = await credits.getCreditLedger("alice");
    assert.equal((await read(look1)).status, 401);
    userId = "bob";
    assert.equal((await read(look1)).status, 404);
    userId = "alice";
    assert.equal((await read("invalid")).status, 400);
    const refund = await read(lookFailed);
    assert.equal(refund.status, 200);
    assert.deepEqual(await refund.json(), { lookId: lookFailed, status: "REFUNDED", remainingBalance: 28 });
    assert.deepEqual(await (await read(lookFailed.toUpperCase())).json(), {
      lookId: lookFailed, status: "REFUNDED", remainingBalance: 28,
    });
    assert.deepEqual(reads, []);

    const pending = await read(look1);
    assert.equal(pending.status, 202);
    assert.equal((await pending.json()).status, "PENDING");
    assert.ok(reads.length > 0 && reads.every(key => key.startsWith(`looks/alice/${look1}/`)));
    const key = media.lookSheetKey("alice", look1, "jpg");
    stored.add(key);
    const found = await read(look1);
    assert.equal(found.status, 200);
    assert.match(found.headers.get("cache-control"), /no-store/);
    const mixed = await read(look1.replace("abcd", "AbCd"));
    assert.equal(mixed.status, 200);
    assert.deepEqual(await mixed.json(), await found.clone().json());
    const canonicalSheetUrl = media.imageUrl(key, origin);
    assert.deepEqual(await found.json(), {
      lookId: look1, status: "COMPLETED", remainingBalance: 28, rebateAmount: 2,
      canonicalSheetUrl, sheetImageUrl: canonicalSheetUrl + "?signature=fresh",
    });
    assert.deepEqual(await credits.getCreditLedger("alice"), ledger);
    assert.equal(await credits.getCreditBalance("alice"), 28);
  });

  const basePack = {
    userId: "alice",
    gridSize: "3x3",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    captionMode: "en",
    userPrompt: "orange cat",
    slotsConfig: [{ index: 0, pose: "wave", caption: "Hi" }],
    referenceImages: [],
    creditsCost: 10,
    holdNote: "Generate 3x3 sticker pack (chibi-handdrawn)",
  };

  const beforeQuotes = await credits.getCreditLedger("alice", 50);
  for (const [rebateLookId, expectedCreditCost, creditsCost, rebateAmount] of [
    [lookFailed, 8, 10, 0],
    [lookFailed.toUpperCase(), 8, 10, 0],
    [look1.toUpperCase(), 10, 8, 2],
    [look1, 10, 8, 2],
    [look1, 1, 8, 2],
    [look1, Number.MAX_SAFE_INTEGER, 8, 2],
  ]) {
    const changed = await credits.holdCreditsAndCreatePackWithRebate({
      ...basePack, packId: pack1, rebateLookId, expectedCreditCost,
    });
    assert.deepEqual(changed, { priceChanged: true, creditsCost, rebateAmount });
  }
  const capped = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack, packId: pack1, rebateLookId: look1, creditsCost: 2, expectedCreditCost: 8,
  });
  assert.deepEqual(capped, { priceChanged: true, creditsCost: 1, rebateAmount: 2 });
  assert.deepEqual((await pg.query("select id from sticker_packs")).rows, []);
  assert.deepEqual(await credits.getCreditLedger("alice", 50), beforeQuotes);
  assert.equal(await credits.getCreditBalance("alice"), 28);

  // 1. Refunded lookFailed must NOT grant a rebate (full 10 credits charged: 28 -> 18)
  const resFailedLook = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack,
    packId: pack1,
    rebateLookId: lookFailed,
  });
  assert.deepEqual(resFailedLook, { balance: 18, creditsCost: 10, rebateApplied: 0 });

  // 2. Valid paid look1 grants 2-credit rebate (only 8 credits charged: 18 -> 10)
  const resRebated = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack,
    packId: pack2,
    rebateLookId: look1.toUpperCase(),
  });
  assert.deepEqual(resRebated, { balance: 10, creditsCost: 8, rebateApplied: 2 });

  assert.equal((await credits.getLookCreditReceipt("alice", look1)).rebateAmount, 0);
  assert.equal((await credits.getLookCreditReceipt("alice", look1.toUpperCase())).rebateAmount, 0);

  // 3. If pack2 fails, 8 credits are refunded (10 -> 18) AND look1 rebate becomes eligible again!
  const failed = await credits.failPackAndRefundCredits({
    packId: pack2,
    userId: "alice",
    creditsCost: 8,
    errorMessage: "Provider timeout",
    refundNote: `Auto refund for failed pack ${pack2}`,
  });
  assert.deepEqual(failed, { refunded: true, balance: 18 });

  assert.equal((await credits.getLookCreditReceipt("alice", look1)).rebateAmount, 2);
  assert.equal((await credits.getLookCreditReceipt("alice", look1.toUpperCase())).rebateAmount, 2);

  // 4. Retry pack3 with look1 gets the 2-credit rebate again (18 -> 10)
  const resRetry = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack,
    packId: pack3,
    rebateLookId: look1,
    expectedCreditCost: 8,
  });
  assert.deepEqual(resRetry, { balance: 10, creditsCost: 8, rebateApplied: 2 });

  // Mark pack3 COMPLETED
  await pg.exec(`update sticker_packs set status = 'COMPLETED' where id = '${pack3}';`);

  // 5. Subsequent pack using already-redeemed look1 receives 0 rebate (full 10 credits: 10 -> 0)
  const pack4 = "22222222-3333-4444-8555-666666666665";
  const spent = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack, packId: pack4, rebateLookId: look1, expectedCreditCost: 8,
  });
  assert.deepEqual(spent, { priceChanged: true, creditsCost: 10, rebateAmount: 0 });
  assert.equal(await credits.getCreditBalance("alice"), 10);
  const resSecondUse = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack,
    packId: pack4,
    rebateLookId: look1,
  });
  assert.deepEqual(resSecondUse, { balance: 0, creditsCost: 10, rebateApplied: 0 });
  const insufficient = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack, packId: packBob, rebateLookId: look1, expectedCreditCost: 10,
  });
  assert.equal(insufficient, null);

  function simulateStaleQuote(t) {
    // PostgreSQL can see a newer wallet row after waiting for its lock but
    // still have the first statement's older snapshot of the ledger.
    const connection = db.getDb();
    t.mock.method(db, "getDb", () => connection);
    t.mock.method(connection, "execute", async () => ({
      rows: [{ balance: null, net_cost: 8, rebate_amount: 2, wallet_ready: true }],
    }), { times: 1 });
  }

  await t.test("a contested discount takes precedence over insufficient balance", async (t) => {
    simulateStaleQuote(t);
    const quote = await credits.holdCreditsAndCreatePackWithRebate({
      ...basePack, packId: packBob, rebateLookId: look1, expectedCreditCost: 8,
    });
    assert.deepEqual(quote, { priceChanged: true, creditsCost: 10, rebateAmount: 0 });
    assert.equal(await credits.getCreditBalance("alice"), 0);
  });

  // 6. Ledger sum strictly equals final wallet balance!
  const ledger = await credits.getCreditLedger("alice", 50);
  assert.equal(ledger.reduce((sum, r) => sum + r.delta, 0), 0);

  // 7. Bob cannot claim Alice's look1 rebate (full 10 credits charged: 30 -> 20)
  const resBob = await credits.holdCreditsAndCreatePackWithRebate({
    ...basePack,
    userId: "bob",
    packId: packBob,
    rebateLookId: look1,
  });
  assert.deepEqual(resBob, { balance: 20, creditsCost: 10, rebateApplied: 0 });

  await t.test("an unchanged discount does not retry the debit after a top-up", async (t) => {
    const look = crypto.randomUUID();
    await credits.holdCredits("bob", 2, `look:${look}`);
    simulateStaleQuote(t);
    const result = await credits.holdCreditsAndCreatePackWithRebate({
      ...basePack, userId: "bob", packId: crypto.randomUUID(), rebateLookId: look, expectedCreditCost: 8,
    });
    assert.equal(result, null);
    assert.equal(await credits.getCreditBalance("bob"), 18);
  });
});

function lookRouteFixture() {
  const origin = "https://sticker.example";
  const refUrl = `${origin}/media/refs/user-a/1234.jpg`;
  const state = {
    balance: 20,
    price: 2,
    missingImages: false,
    holdChecks: 0,
    holds: [],
    refunds: [],
    refundAttempts: [],
    shouldFailRefund: false,
    uploads: [],
    shouldFailProvider: false,
    lastGenerateReq: null,
    enhanceCalls: [],
  };

  const route = loadTs("src/app/api/characters/explore/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    zod: require("zod"),
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/studio-request": studioRequest,
    "@/config/pricing": { getLookExploreCreditCost: () => state.price },
    "@/config/styles": styles,
    "@/lib/credits": {
      hasCreditHold: async (userId, refId) => {
        state.holdChecks++;
        return state.holds.some((row) => row.userId === userId && row.refId === refId);
      },
      holdCredits: async (userId, cost, refId, note) => {
        if (state.balance < cost || state.holds.some((row) => row.refId === refId)) return null;
        state.balance -= cost;
        state.holds.push({ userId, cost, refId, note });
        return state.balance;
      },
      addCredits: async (userId, amount, type, refId, note) => {
        state.refundAttempts.push(refId);
        if (state.shouldFailRefund) throw new Error("fixture refund unavailable");
        state.balance += amount;
        state.refunds.push({ userId, amount, type, refId, note });
        return state.balance;
      },
    },
    "@/lib/pack-request-id": packRequestId,
    "@/lib/r2": {
      isR2Configured: () => true,
      isOwnedReferenceUrl: (url, uid) => media.ownedReference(url, uid, origin),
      isOwnedLookSheetUrl: (url, uid) => media.ownedLookSheet(url, uid, origin),
      referenceExists: async () => true,
      getReferenceImage: async () => {
        if (state.missingImages) throw new Error("removed reference");
        return new Blob(["ref"], { type: "image/jpeg" });
      },
      getLookSheetImage: async () => {
        if (state.missingImages) throw new Error("removed sheet");
        return new Blob(["sheet"], { type: "image/webp" });
      },
      uploadBufferToR2: async ({ key, body, contentType }) => {
        state.uploads.push({ key, size: body.byteLength, contentType });
        return `${origin}/media/${key}`;
      },
      getObjectReadUrl: async (url) => `${url}?signature=signed`,
    },
    "@/lib/storage/media": media,
    "@/lib/prompt/enhancer": {
      enhanceSubjectDescription: async (s, _signal, options) => {
        state.enhanceCalls.push({ text: s, referenceRoles: options?.referenceRoles ?? [] });
        return s;
      },
    },
    "@/lib/prompt/look-builder": lookBuilder,
    "@/lib/ai/factory": {
      getImageProvider: () => ({
        name: "mock",
        nativeTransparentBackground: true,
        generateLook: async (req) => {
          state.lastGenerateReq = req;
          if (state.shouldFailProvider) throw new Error("Simulated AI error");
          return {
            imageBytes: new Uint8Array([1, 2, 3, 4]),
            mimeType: "image/webp",
          };
        },
      }),
    },
  });

  const makeReq = (body) =>
    new Request(`${origin}/api/characters/explore`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return { route, makeReq, refUrl, state };
}

test("look generation checks the displayed author before a preview or refinement", async () => {
  const { route, makeReq, state } = lookRouteFixture();
  const submit = data => route.POST(makeReq({
    mode: "style_grid_2x2", styleId: "chibi-handdrawn", userPrompt: "cat",
    expectedUserId: "user-b", ...data,
  }));
  for (const data of [{}, { mode: "single_refine", baseLookUrl: "https://sticker.example/media/refs/user-b/cat.jpg" }]) {
    const changed = await submit(data);
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).code, "ACCOUNT_CHANGED");
  }
  assert.equal((await submit({ expectedUserId: null })).status, 400);
  assert.equal(state.holds.length, 0);
  assert.equal(state.enhanceCalls.length, 0);
  assert.equal(state.lastGenerateReq, null);
  assert.equal((await submit({ expectedUserId: "user-a" })).status, 201);
  assert.equal(state.holds.length, 1);
  assert.equal(state.holds[0].userId, "user-a");
});

test("accepted looks remain recoverable after repricing or removal of the original image", async () => {
  const { route, makeReq, refUrl, state } = lookRouteFixture();
  const post = (data) => route.POST(makeReq(data));
  const preview = {
    mode: "variant_grid_2x2", styleId: "3d-blindbox", clientRequestId: crypto.randomUUID(),
    references: [{ url: refUrl, role: "pet", mimeType: "image/jpeg" }], expectedCreditCost: 2,
  };
  const accepted = await post(preview);
  assert.equal(accepted.status, 201);
  const refine = {
    mode: "single_refine", styleId: preview.styleId, clientRequestId: crypto.randomUUID(),
    baseLookUrl: (await accepted.json()).canonicalSheetUrl, expectedCreditCost: 2,
  };
  assert.equal((await post(refine)).status, 201);
  assert.equal(state.holdChecks, 0, "no extra ledger reads on the successful path");

  for (const [data, price, missing] of [[preview, 3, false], [preview, 2, true], [refine, 2, true]]) {
    state.price = price;
    state.missingImages = missing;
    const retry = await post({ ...data, clientRequestId: data.clientRequestId.toUpperCase() });
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).code, "DUPLICATE_REQUEST");
    const fresh = await post({ ...data, clientRequestId: crypto.randomUUID() });
    assert.equal(fresh.status, missing ? 400 : 409);
    assert.equal((await fresh.json()).code, missing ? "REFERENCE_MISSING" : "CREDIT_COST_CHANGED");
  }
  assert.deepEqual([state.holds.length, state.uploads.length, state.balance], [2, 2, 16]);
});

test("POST /api/characters/explore validates input, charges 2 cr, uploads look sheet, and auto-refunds on failure", async () => {
  const { route, makeReq, refUrl, state } = lookRouteFixture();
  // 1. Reject empty subject + no refs
  const emptyRes = await route.POST(makeReq({ mode: "style_grid_2x2", styleId: "chibi-handdrawn" }));
  assert.equal(emptyRes.status, 400);

  // 2. Reject single_refine without baseLookUrl
  const noBaseRes = await route.POST(
    makeReq({ mode: "single_refine", styleId: "chibi-handdrawn", userPrompt: "cat" })
  );
  assert.equal(noBaseRes.status, 400);

  for (const expectedCreditCost of [1, 3, 0, 2.5, "2"]) {
    const response = await route.POST(makeReq({
      mode: "variant_grid_2x2", styleId: "3d-blindbox", userPrompt: "cat", expectedCreditCost,
    }));
    if (expectedCreditCost === 1 || expectedCreditCost === 3) {
      assert.equal(response.status, 409);
      const changed = await response.json();
      assert.equal(changed.code, "CREDIT_COST_CHANGED");
      assert.equal(changed.creditCost, 2);
    } else {
      assert.equal(response.status, 400);
    }
  }
  assert.equal(state.holds.length, 0);
  assert.equal(state.enhanceCalls.length, 0);
  assert.equal(state.lastGenerateReq, null);

  // 3. Happy path 2x2 style compare
  const okRes = await route.POST(
    makeReq({
      mode: "style_grid_2x2",
      expectedCreditCost: 2,
      styleId: "chibi-handdrawn",
      candidateStyleIds: ["chibi-handdrawn", "3d-blindbox", "watercolor-cute", "doodle-meme"],
      userPrompt: "Orange cat wearing glasses",
      references: [{ url: refUrl, role: "pet", mimeType: "image/jpeg" }],
    })
  );
  assert.equal(okRes.status, 201);
  const okJson = await okRes.json();
  assert.equal(okJson.creditsCost, 2);
  assert.equal(okJson.rebateEligible, true);
  assert.equal(okJson.rebateAmount, 2);
  assert.equal(okJson.remainingBalance, 18);
  assert.match(okJson.sheetImageUrl, /\/media\/looks\/user-a\/[0-9a-f-]+\/sheet\.webp\?signature=signed$/);
  assert.equal(state.lastGenerateReq.resolution, "1K");
  assert.equal(state.lastGenerateReq.aspectRatio, "1:1");
  assert.equal(state.lastGenerateReq.background, "transparent");
  assert.match(state.lastGenerateReq.prompt, /True transparent background \(RGBA alpha=0\)/);
  assert.match(state.lastGenerateReq.prompt, /FUSION RULE \(PHOTO PRIMARY \+ DESCRIPTION SECONDARY\)/);
  assert.deepEqual(state.enhanceCalls[0], {
    text: "Orange cat wearing glasses",
    referenceRoles: ["pet"],
  });
  assert.equal(state.uploads.length, 1);

  // 4. Provider failure auto-refunds credits cleanly
  state.shouldFailProvider = true;
  const failRes = await route.POST(
    makeReq({
      mode: "variant_grid_2x2",
      styleId: "3d-blindbox",
      userPrompt: "Orange cat",
    })
  );
  assert.equal(failRes.status, 502);
  const failJson = await failRes.json();
  assert.equal(failJson.remainingBalance, 18);
  assert.equal(failJson.refundPending, undefined);
  assert.equal(state.refunds.length, 1);
  assert.equal(state.refunds[0].amount, 2);

  state.shouldFailRefund = true;
  const unconfirmed = await route.POST(
    makeReq({ mode: "variant_grid_2x2", styleId: "3d-blindbox", userPrompt: "Orange cat" })
  );
  const pending = await unconfirmed.json();
  assert.equal(unconfirmed.status, 502);
  assert.equal(pending.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(pending.creditsCost, 2);
  assert.equal(pending.refundPending, true);
  assert.equal(Object.hasOwn(pending, "remainingBalance"), false);
  assert.match(pending.error, /confirm.*refund/i);
  assert.doesNotMatch(pending.error, /simulated|fixture/i);
  assert.equal(state.holds.length, 3);
  assert.deepEqual(state.refundAttempts.slice(1), Array(2).fill(state.holds.at(-1).refId));
  assert.equal(state.refunds.length, 1);
  assert.equal(state.balance, 16);

  state.balance = 2;
  state.shouldFailProvider = false;
  const last = {
    mode: "variant_grid_2x2", styleId: "3d-blindbox", userPrompt: "Cat", clientRequestId: crypto.randomUUID(),
  };
  assert.equal((await route.POST(makeReq(last))).status, 201);
  const replay = await route.POST(makeReq(last));
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).code, "DUPLICATE_REQUEST");
  const fresh = await route.POST(makeReq({ ...last, clientRequestId: crypto.randomUUID() }));
  assert.equal(fresh.status, 402);
  assert.equal((await fresh.json()).code, "INSUFFICIENT_CREDITS");
  assert.equal(state.holds.length, 4);
  assert.equal(state.balance, 0);
});

test("studio draft persists lockedAnchor & rebateLookId safely with per-user isolation", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };

  writeStudioDraft(
    {
      ownerUserId: "user-a",
      userPrompt: "Tabby cat",
      styleId: "3d-blindbox",
      themeId: "daily-essentials",
      gridSize: "3x3",
      captionMode: "en",
      slots: [],
      lockedAnchor: {
        url: "https://sticker.example/media/refs/user-a/anchor.webp?signature=temp",
        mimeType: "image/webp",
        styleId: "3d-blindbox",
        sourceLookId: "11111111-2222-4333-8444-555555555551",
      },
      rebateLookId: "11111111-2222-4333-8444-555555555551",
      rebateAmount: 2,
      workflowStep: 3,
    },
    storage
  );

  const read = readStudioDraft("user-a", storage);
  assert.equal(read?.lockedAnchor?.url, "https://sticker.example/media/refs/user-a/anchor.webp");
  assert.equal(read?.rebateLookId, "11111111-2222-4333-8444-555555555551");
  assert.equal(read?.rebateAmount, 2);
  assert.equal(read?.workflowStep, 3);

  assert.ok(filterDraftLockedAnchorForUser(read, "user-a"));
  assert.equal(filterDraftLockedAnchorForUser(read, "user-b"), null);
});
