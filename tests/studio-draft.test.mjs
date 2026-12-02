import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import {
  DRAFT_STORAGE_KEY,
  filterDraftReferencesForUser,
  isDraftOwnedByDifferentUser,
  readStudioDraft,
  writeStudioDraft,
} from "../src/lib/studio-draft.ts";
import { checkStudioMutation } from "../src/lib/studio-request.ts";
import { ownedReference } from "../src/lib/storage/media.ts";

const require = createRequire(import.meta.url);
const ORIGIN = "https://sticker.example";
const REF_A1 = `${ORIGIN}/media/refs/user-a/11111111-2222-4333-8444-555555555555.jpg`;
const REF_A2 = `${ORIGIN}/media/refs/user-a/22222222-3333-4444-8555-666666666666.jpg`;
const REF_B1 = `${ORIGIN}/media/refs/user-b/33333333-4444-4555-8666-777777777777.jpg`;

function memoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
  };
}

test("studio-draft stores stable reference URLs without signatures/image bytes and isolates accounts", () => {
  const storage = memoryStorage();
  writeStudioDraft(
    {
      ownerUserId: "user-a",
      userPrompt: "cute tabby",
      styleId: "chibi-handdrawn",
      themeId: "daily-essentials",
      gridSize: "3x3",
      captionMode: "zh",
      slots: [],
      references: [
        { url: `${REF_A1}?signature=ephemeral`, mimeType: "image/jpeg", role: "character" },
        { url: REF_A2, mimeType: "image/jpeg", role: "prop" },
      ],
    },
    storage
  );

  const raw = storage.getItem(DRAFT_STORAGE_KEY);
  assert.ok(raw && !raw.includes("signature="), "Signed URLs must never be persisted in draft storage");

  const draft = readStudioDraft(storage);
  assert.equal(isDraftOwnedByDifferentUser(draft, "user-a"), false);
  assert.equal(isDraftOwnedByDifferentUser(draft, "user-b"), true);
  assert.equal(isDraftOwnedByDifferentUser(draft, null), false);

  // Same user recovers both stable URLs and roles.
  const refsA = filterDraftReferencesForUser(draft, "user-a");
  assert.deepEqual(refsA, [
    { url: REF_A1, mimeType: "image/jpeg", role: "character" },
    { url: REF_A2, mimeType: "image/jpeg", role: "prop" },
  ]);

  // Another user or guest NEVER recovers user-a's references.
  assert.deepEqual(filterDraftReferencesForUser(draft, "user-b"), []);
  assert.deepEqual(filterDraftReferencesForUser(draft, null), []);
});

test("POST /api/uploads/preview signs only existing references owned by the current session user", async () => {
  const source = fs.readFileSync(
    new URL("../src/app/api/uploads/preview/route.ts", import.meta.url),
    "utf8"
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  let currentUser = { id: "user-a" };
  const existingSet = new Set([REF_A1, REF_B1]); // REF_A2 missing

  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(
    (id) => {
      const mocks = {
        "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
        zod: require("zod"),
        "@/lib/auth": { getServerSession: async () => (currentUser ? { user: currentUser } : null) },
        "@/lib/studio-request": { checkStudioMutation },
        "@/lib/r2": {
          isR2Configured: () => true,
          isOwnedReferenceUrl: (url, userId) => ownedReference(url, userId, ORIGIN),
          referenceExists: async (url) => existingSet.has(url),
          getObjectReadUrl: async (url) => `${url}?signature=fresh-preview`,
        },
      };
      assert.ok(id in mocks, `Unexpected dependency: ${id}`);
      return mocks[id];
    },
    mod,
    mod.exports
  );

  // 1. Unauthenticated rejected with 401.
  currentUser = null;
  const unauth = await mod.exports.POST(
    new Request(`${ORIGIN}/api/uploads/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls: [REF_A1] }),
    })
  );
  assert.equal(unauth.status, 401);

  // 2. Signed-in user-a requests owned existing, owned missing, and user-b's URL -> only owned existing is signed.
  currentUser = { id: "user-a" };
  const ok = await mod.exports.POST(
    new Request(`${ORIGIN}/api/uploads/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls: [REF_A1, REF_A2, REF_B1] }),
    })
  );
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.deepEqual(data.items, [{ url: REF_A1, previewUrl: `${REF_A1}?signature=fresh-preview` }]);
});
