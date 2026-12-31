import * as captions from "../src/config/captions.mjs";
import * as fonts from "../src/config/fonts.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import * as schema from "../src/db/schema.ts";
import * as styles from "../src/config/styles.ts";
import * as themes from "../src/config/themes.ts";
import * as pricing from "../src/config/pricing.ts";
import * as packRequestId from "../src/lib/pack-request-id.ts";
import * as packErrors from "../src/lib/pack-errors.ts";
import { checkStudioMutation } from "../src/lib/studio-request.ts";
import { createCopy } from "../src/i18n/copy.ts";
import { loadMessages } from "../src/i18n/catalog.mjs";

const require = createRequire(import.meta.url);
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api");

function load(relPath, mocks) {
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

test("GET /api/packs paginates 60 packs with identical timestamps without duplicates/skips and searches oldest packs server-side", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`
    insert into "user" (id, name, email) values
      ('user-a', 'User A', 'a@example.invalid'),
      ('user-b', 'User B', 'b@example.invalid');
  `);

  const expectedIds = [];
  const oldestId = "00000000-0000-4000-8000-000000000001";

  // Insert 60 packs for user-a:
  // - Pack 1 (oldest): unique timestamp earlier than all others, distinctive prompt + guochao-ink + cute-pet
  // - Packs 2..31: 30 packs sharing the EXACT same timestamp (2026-11-20 12:00:00.123456) to verify (created_at, id) tie-breaking
  // - Packs 32..60: newer timestamps, including some FAILED packs
  await pg.query(
    `insert into sticker_packs (id, user_id, status, grid_size, style_id, theme_id, caption_mode, user_prompt, slots_config, reference_keys, master_image_key, credits_cost, created_at)
     values ($1, 'user-a', 'COMPLETED', '3x3', 'guochao-ink', 'cute-pet', 'zh', 'earliest-golden-shiba-100%_match', '[]'::jsonb, '[]'::jsonb, $2, 10, '2026-11-01 08:00:00.000000')`,
    [oldestId, `https://sticker.example/media/packs/user-a/${oldestId}/master.png`]
  );
  expectedIds.push(oldestId);

  for (let i = 2; i <= 60; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const isTiedCluster = i <= 31;
    const ts = isTiedCluster
      ? "2026-11-20 12:00:00.123456"
      : `2026-11-25 12:${String(i - 32).padStart(2, "0")}:00.${String(i * 1234).padStart(6, "0")}`;
    const status = i % 10 === 0 ? "FAILED" : "COMPLETED";
    await pg.query(
      `insert into sticker_packs (id, user_id, status, grid_size, style_id, theme_id, caption_mode, user_prompt, slots_config, reference_keys, master_image_key, credits_cost, created_at)
       values ($1, 'user-a', $2, '3x3', 'chibi-handdrawn', 'daily-essentials', 'zh', $3, '[]'::jsonb, '[]'::jsonb, $4, 10, $5::timestamp)`,
      [
        id,
        status,
        `pack prompt #${i}`,
        status === "COMPLETED" ? `https://sticker.example/media/packs/user-a/${id}/master.png` : null,
        ts,
      ]
    );
    expectedIds.push(id);
  }

  // Insert another user's pack with matching keyword to verify strict isolation.
  await pg.query(
    `insert into sticker_packs (id, user_id, status, grid_size, style_id, theme_id, caption_mode, user_prompt, slots_config, reference_keys, credits_cost, created_at)
     values ('99999999-9999-4999-8999-999999999999', 'user-b', 'COMPLETED', '3x3', 'guochao-ink', 'cute-pet', 'zh', 'earliest-golden-shiba-100%_match', '[]'::jsonb, '[]'::jsonb, 10, '2026-12-01 00:00:00')`
  );

  const db = { ...schema, getDb: () => drizzle(pg, { schema }) };
  const packsList = load("src/lib/packs-list.ts", {
    "@/config/styles": styles,
    "@/config/themes": themes,
    "@/lib/pack-request-id": packRequestId,
  });

  const packsRoute = load("src/app/api/packs/route.ts", {
    "@/i18n/copy": { createCopy },
    "@/i18n/catalog.mjs": { loadMessages },
    "@/config/captions.mjs": captions,
    "@/config/fonts": fonts,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/studio-request": { checkStudioMutation },
    "@/db": db,
    "@/config/pricing": pricing,
    "@/config/styles": styles,
    "@/config/themes": themes,
    "@/lib/credits": {
      failPackAndRefundCredits: async () => assert.fail("not used"),
      getCreditBalance: async () => 100,
      holdCreditsAndCreatePack: async () => assert.fail("not used"),
    },
    "@/lib/pack-errors": packErrors,
    "@/lib/pack-request-id": packRequestId,
    "@/lib/packs-list": packsList,
    "@/lib/r2": {
      deleteR2Object: async () => assert.fail("not used"),
      getObjectReadUrl: async (url) => `${url}?signature=ok`,
      getPackThumbReadUrl: async (url) => url.replace(/\/master\.[^/?#]+$/, "/thumb.webp?signature=thumb-ok"),
      getReferenceImage: async () => assert.fail("not used"),
      isOwnedReferenceUrl: () => true,
      isR2Configured: () => true,
      referenceExists: async () => true,
      uploadBufferToR2: async () => assert.fail("not used"),
    },
    "@/lib/prompt/enhancer": { enhanceSubjectDescription: async (v) => v },
    "@/lib/prompt/builder": { buildStickerGridPrompt: () => "" },
    "@/lib/ai/factory": { getImageProvider: () => ({ generateGrid: async () => assert.fail("not used") }) },
  });

  // 1. Walk all 60 packs via cursor pagination (limit=15 -> 4 full pages, 0 duplicates, 0 skips).
  const collected = [];
  let cursor = null;
  let pages = 0;
  do {
    const qs = new URLSearchParams({ limit: "15" });
    if (cursor) qs.set("cursor", cursor);
    const res = await packsRoute.GET(new Request(`https://sticker.example/api/packs?${qs}`));
    assert.equal(res.status, 200);
    const body = await res.json();
    if (!cursor) {
      assert.equal(body.totalCount, 60);
      assert.equal(body.filteredCount, 60);
    } else {
      assert.equal(body.totalCount, undefined);
      assert.equal(body.filteredCount, undefined);
    }
    for (const pack of body.packs) {
      if (pack.masterImageUrl) {
        assert.equal(
          pack.thumbImageUrl,
          `https://sticker.example/media/packs/user-a/${pack.id}/thumb.webp?signature=thumb-ok`
        );
      } else {
        assert.equal(pack.thumbImageUrl, null);
      }
    }
    collected.push(...body.packs.map((p) => p.id));
    cursor = body.nextCursor;
    pages++;
  } while (cursor);

  assert.equal(pages, 4);
  assert.equal(collected.length, 60);
  assert.equal(new Set(collected).size, 60, "Cursor pagination must never duplicate rows");
  assert.equal(collected[collected.length - 1], oldestId, "Oldest pack must appear last");

  // 2. Server-side search finds the 60th-oldest pack by prompt (with literal % escaped), Chinese style name, and English theme name.
  for (const query of ["100%_match", "国潮水墨", "Cute Pet"]) {
    const res = await packsRoute.GET(
      new Request(`https://sticker.example/api/packs?q=${encodeURIComponent(query)}`)
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.totalCount, 60);
    assert.equal(body.filteredCount, 1);
    assert.deepEqual(body.packs.map((p) => p.id), [oldestId]);
  }

  // Localized labels find the oldest row too, while the other user's matching row stays private.
  for (const locale of ["ja", "es", "ar", "zh-TW"]) {
    const copy = createCopy(await loadMessages(locale));
    for (const name of [styles.getStylePresetById("guochao-ink").nameEn, themes.getThemePackById("cute-pet").nameEn]) {
      const localizedName = copy(name);
      assert.notEqual(localizedName, name, `${locale}: fixture must exercise a translated label`);
      const query = new URLSearchParams({ q: localizedName, locale });
      const response = await packsRoute.GET(new Request(`https://sticker.example/api/packs?${query}`));
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.totalCount, 60);
      assert.equal(body.filteredCount, 1);
      assert.deepEqual(body.packs.map(pack => pack.id), [oldestId]);
    }
    assert.ok(packsList.findMatchingPresetIds(copy("Custom"), copy).themeIds.includes(themes.CUSTOM_THEME_ID));
  }
  for (const locale of ["../../package", "__proto__", "unsupported"]) {
    const query = new URLSearchParams({ q: "Cute Pet", locale });
    const response = await packsRoute.GET(new Request(`https://sticker.example/api/packs?${query}`));
    assert.equal(response.status, 200, "unknown locales safely use English without importing arbitrary paths");
    assert.deepEqual((await response.json()).packs.map(pack => pack.id), [oldestId]);
  }

  // 3. Status filtering returns accurate counts across all 60 packs (6 FAILED packs: #10,#20,#30,#40,#50,#60).
  const otherRes = await packsRoute.GET(new Request("https://sticker.example/api/packs?status=OTHER"));
  const otherBody = await otherRes.json();
  assert.equal(otherBody.totalCount, 60);
  assert.equal(otherBody.filteredCount, 6);
  assert.equal(otherBody.packs.length, 6);
  assert.ok(otherBody.packs.every((p) => p.status === "FAILED"));

  // 4. Malformed cursor is rejected cleanly with 400.
  const badCursor = await packsRoute.GET(new Request("https://sticker.example/api/packs?cursor=not-valid"));
  assert.equal(badCursor.status, 400);
});

test("GET /api/packs avoids duplicate COUNT(*) query when unfiltered", async (t) => {
  const pg = await PGlite.create();
  t.after(() => pg.close());
  const ddl = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  await pg.exec(ddl.join(";\n"));
  await pg.exec(`insert into "user" (id, name, email) values ('user-a', 'User A', 'a@example.invalid');`);
  await pg.query(
    `insert into sticker_packs (id, user_id, status, grid_size, style_id, theme_id, caption_mode, user_prompt, slots_config, reference_keys, master_image_key, credits_cost, created_at)
     values ('00000000-0000-4000-8000-000000000001', 'user-a', 'COMPLETED', '3x3', 'chibi-handdrawn', 'daily-essentials', 'zh', 'hello', '[]'::jsonb, '[]'::jsonb, null, 10, '2026-11-01 08:00:00.000000')`
  );

  const drizzleDb = drizzle(pg, { schema });
  let selectCalls = 0;
  const wrappedDb = new Proxy(drizzleDb, {
    get(target, prop, receiver) {
      if (prop === "select") {
        return (...args) => {
          selectCalls++;
          return target.select(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const packsList = load("src/lib/packs-list.ts", {
    "@/config/styles": styles,
    "@/config/themes": themes,
    "@/lib/pack-request-id": packRequestId,
  });

  const packsRoute = load("src/app/api/packs/route.ts", {
    "@/i18n/copy": { createCopy },
    "@/i18n/catalog.mjs": { loadMessages },
    "@/config/captions.mjs": captions,
    "@/config/fonts": fonts,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/studio-request": { checkStudioMutation },
    "@/db": { ...schema, getDb: () => wrappedDb },
    "@/config/pricing": pricing,
    "@/config/styles": styles,
    "@/config/themes": themes,
    "@/lib/credits": {
      failPackAndRefundCredits: async () => assert.fail("not used"),
      getCreditBalance: async () => 100,
      holdCreditsAndCreatePack: async () => assert.fail("not used"),
    },
    "@/lib/pack-errors": packErrors,
    "@/lib/pack-request-id": packRequestId,
    "@/lib/packs-list": packsList,
    "@/lib/r2": {
      deleteR2Object: async () => assert.fail("not used"),
      getObjectReadUrl: async (url) => `${url}?signature=ok`,
      getPackThumbReadUrl: async (url) => url.replace(/\/master\.[^/?#]+$/, "/thumb.webp?signature=thumb-ok"),
      getReferenceImage: async () => assert.fail("not used"),
      isOwnedReferenceUrl: () => true,
      isR2Configured: () => true,
      referenceExists: async () => true,
      uploadBufferToR2: async () => assert.fail("not used"),
    },
    "@/lib/prompt/enhancer": { enhanceSubjectDescription: async (v) => v },
    "@/lib/prompt/builder": { buildStickerGridPrompt: () => "" },
    "@/lib/ai/factory": { getImageProvider: () => ({ generateGrid: async () => assert.fail("not used") }) },
  });

  // Unfiltered request: 1 page query + 1 total count query = 2 selects (no duplicate COUNT(*)).
  selectCalls = 0;
  const unfilteredRes = await packsRoute.GET(new Request("https://sticker.example/api/packs?limit=24"));
  assert.equal(unfilteredRes.status, 200);
  const unfilteredBody = await unfilteredRes.json();
  assert.equal(unfilteredBody.totalCount, 1);
  assert.equal(unfilteredBody.filteredCount, 1);
  assert.equal(selectCalls, 2);

  // Filtered request: 1 page query + 1 total count query + 1 filtered count query = 3 selects.
  selectCalls = 0;
  const filteredRes = await packsRoute.GET(new Request("https://sticker.example/api/packs?status=COMPLETED"));
  assert.equal(filteredRes.status, 200);
  const filteredBody = await filteredRes.json();
  assert.equal(filteredBody.totalCount, 1);
  assert.equal(filteredBody.filteredCount, 1);
  assert.equal(selectCalls, 3);
});
