import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import {
  DRAFT_STORAGE_KEY,
  PENDING_GENERATION_STORAGE_KEY,
  PENDING_GENERATION_TTL_MS,
  clearPendingGeneration,
  filterDraftReferencesForUser,
  readPendingGeneration,
  readStudioDraft,
  savePendingGeneration,
  sanitizeDraftReferences,
  studioDraftKey,
  writeRemixDraft,
  writeStudioDraft,
} from "../src/lib/studio-draft.ts";
import {
  createCreditsSnapshotUpdater,
  createReceiptBalanceUpdater,
  fetchCreditsBalanceSummary,
  getCachedCreditsBalance,
  getCachedIsAdmin,
  getCachedStudioCosts,
  getWalletSessionIssue,
  invalidateCreditsCache,
  refreshUnconfirmedBalance,
  resetCreditsStore,
  setCachedBalance,
  subscribeCreditsBalance,
} from "../src/lib/credits-client.ts";
import { checkStudioMutation } from "../src/lib/studio-request.ts";
import { buildCustomActionPose, buildDefaultSlots, restoreDraftSlots } from "../src/config/themes.ts";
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
    removeItem: (k) => store.delete(k),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
  };
}

test("partial draft slots recover from their theme, library source or custom action", () => {
  const defaults = buildDefaultSlots("daily-essentials", "4x4", "ja", 1);
  const library = buildDefaultSlots("family-check-in", "4x4", "ja", 2)[11];
  const input = [
    null, false, [], { caption: "", pose: 42, customPose: {} },
    { index: 1, customPose: "Wave", caption: "手書き" },
    { sourceThemeId: "family-check-in", sourceSlotIndex: 11, sourceVariantIndex: 2 },
    { sourceThemeId: "unknown", sourceSlotIndex: 9, sourceVariantIndex: -1, poseZh: 14, caption: "Keep me" },
    { sourceThemeId: "daily-essentials", sourceSlotIndex: 42, pose: "Legacy pose", caption: null },
  ];
  const slots = restoreDraftSlots("daily-essentials", "ja", 1, input);
  assert.equal(slots.length, 16);
  assert.deepEqual(slots.map(slot => slot.index), defaults.map(slot => slot.index));
  assert.deepEqual(slots.slice(0, 3), defaults.slice(0, 3));
  assert.equal(slots[3].caption, "");
  assert.equal(slots[3].pose, defaults[3].pose);
  assert.equal(slots[3].customPose, undefined);
  assert.equal(slots[4].caption, "手書き");
  assert.equal(slots[4].pose, buildCustomActionPose("Wave", 1).pose);
  assert.equal(slots[5].sourceThemeId, "family-check-in");
  assert.equal(slots[5].sourceSlotIndex, 11);
  assert.equal(slots[5].pose, library.pose);
  assert.equal(slots[5].caption, library.caption);
  assert.equal(slots[6].sourceThemeId, undefined);
  assert.equal(slots[6].poseZh, defaults[6].poseZh);
  assert.equal(slots[6].caption, "Keep me");
  assert.equal(slots[7].sourceSlotIndex, undefined);
  assert.equal(slots[7].pose, "Legacy pose");
  assert.equal(slots[7].caption, defaults[7].caption);
  assert.deepEqual(slots.slice(8), defaults.slice(8));
});

test("restoring a custom draft preserves wordless edits and library poses in their original cells", () => {
  const library = buildDefaultSlots("family-check-in", "4x4", "zh")[11];
  const input = [
    { pose: "", poseZh: "", customPose: "", caption: "Hidden words" },
    { ...library, sourceThemeId: "family-check-in", sourceSlotIndex: 11, caption: "" },
    { pose: "wave", customPose: "Wave", caption: "👋" },
  ];
  const slots = restoreDraftSlots("custom", "none", 0, input);
  assert.equal(slots[0].caption, "Hidden words");
  assert.equal(slots[0].customPose, "");
  assert.equal(slots[1].index, 1);
  assert.equal(slots[1].customPose, undefined);
  assert.equal(slots[1].pose, library.pose);
  assert.equal(slots[1].caption, "");
  assert.equal(slots[2].customPose, "Wave");
  assert.equal(slots[2].caption, "👋");
  assert.deepEqual(slots.slice(3), buildDefaultSlots("custom", "4x4", "none").slice(3));
});

test("unread Studio drafts are distinct from an empty tab and can be retried", () => {
  for (const owner of [null, "user-a"]) {
    const storage = memoryStorage();
    assert.equal(readStudioDraft(owner, storage), null);
    const draft = { ownerUserId: owner, userPrompt: "Saved owl" };
    storage.setItem(studioDraftKey(owner), JSON.stringify(draft));
    const blocked = { getItem() { throw new DOMException("Unavailable", "SecurityError"); } };
    assert.equal(readStudioDraft(owner, blocked), undefined);
    assert.deepEqual(readStudioDraft(owner, storage), draft);
  }
});

test("pack recovery preserves other owners and ignores late results for a superseded request", () => {
  const storage = memoryStorage();
  const first = { userId: "a", clientRequestId: "request-a", packId: "pack-a", gridSize: "3x3", createdAt: 100 };
  const second = { ...first, userId: "b", clientRequestId: "request-b", packId: "pack-b", createdAt: 200 };
  const read = (userId, now = 300) => readPendingGeneration(userId, undefined, storage, now);
  storage.setItem(PENDING_GENERATION_STORAGE_KEY, JSON.stringify(first));
  assert.equal(read("b"), null);
  savePendingGeneration(second, storage);
  assert.deepEqual(read("a"), first);
  assert.deepEqual(read("b"), second);
  clearPendingGeneration("b", first.packId, storage);
  assert.deepEqual(read("a"), first);
  assert.deepEqual(read("b"), second);

  const next = { ...first, clientRequestId: "new-a", packId: "next-pack-a", createdAt: 300 };
  savePendingGeneration(next, storage);
  assert.equal(storage.getItem(PENDING_GENERATION_STORAGE_KEY), null);
  clearPendingGeneration("a", first.packId, storage);
  assert.deepEqual(read("a"), next);
  assert.equal(read("b", PENDING_GENERATION_TTL_MS + 250), null);
  assert.deepEqual(read("a", PENDING_GENERATION_TTL_MS + 250), next);
  clearPendingGeneration("a", next.packId, storage);
  assert.equal(read("a"), null);

  storage.setItem(PENDING_GENERATION_STORAGE_KEY, JSON.stringify(first));
  clearPendingGeneration("a", first.packId, storage);
  assert.equal(read("a"), null);
});

test("page-only pack retries respect the author, draft, request and expiry when storage is denied", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous);
    else delete globalThis.sessionStorage;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete globalThis.window;
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() { throw new DOMException("Blocked", "SecurityError"); },
  });
  const pending = {
    userId: "blocked", clientRequestId: "retry", packId: "unconfirmed",
    gridSize: "3x3", payloadFingerprint: "cat", createdAt: 100,
  };
  assert.equal(savePendingGeneration(pending), false);
  const read = (userId, fingerprint, now = 200) => readPendingGeneration(userId, fingerprint, undefined, now);
  assert.equal(read("other", "cat"), null);
  assert.equal(read("blocked", "dog"), null);
  clearPendingGeneration("blocked", "old");
  assert.deepEqual(read("blocked", "cat"), pending);
  assert.equal(read("blocked", "cat", PENDING_GENERATION_TTL_MS + 101), null);
  assert.equal(read("blocked", "cat"), null);
});

test("studio-draft keeps custom planning inputs with the current project only", () => {
  const storage = memoryStorage();
  const draft = {
    ownerUserId: "user-a", themeId: "custom", userPrompt: "cat", slots: [],
    customIdea: "出门旅行", customTone: "funny", bulkPasteText: "Wave | Hi\nGo | 走吧", showBulkPaste: true,
  };
  assert.equal(writeStudioDraft({ ...draft, planningTheme: true, planNotice: { type: "error" } }, storage), true);
  const saved = readStudioDraft("user-a", storage);
  for (const field of ["customIdea", "customTone", "bulkPasteText", "showBulkPaste"]) {
    assert.equal(saved[field], draft[field]);
  }
  assert.equal(saved.planningTheme, undefined);
  assert.equal(saved.planNotice, undefined);
  assert.equal(readStudioDraft("user-b", storage), null);
  assert.equal(writeRemixDraft({ ownerUserId: "user-a", themeId: "custom", userPrompt: "owl", slots: [] }, storage), true);
  const remix = readStudioDraft("user-a", storage);
  assert.equal(remix.customIdea, undefined);
  assert.equal(remix.customTone, undefined);
  assert.equal(remix.bulkPasteText, undefined);
  assert.equal(remix.showBulkPaste, undefined);
});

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
      captionFontId: "brush-calligraphy",
      slots: [],
      references: [
        { url: `${REF_A1}?signature=ephemeral`, mimeType: "image/jpeg", role: "character" },
        { url: REF_A2, mimeType: "image/jpeg", role: "prop" },
      ],
    },
    storage
  );

  const raw = storage.getItem(studioDraftKey("user-a"));
  assert.ok(raw && !raw.includes("signature="), "Signed URLs must never be persisted in draft storage");

  const draft = readStudioDraft("user-a", storage);
  assert.equal(draft?.captionFontId, "brush-calligraphy");
  assert.equal(draft?.ownerUserId, "user-a");
  assert.equal(readStudioDraft("user-b", storage), null);
  assert.equal(readStudioDraft(null, storage), null);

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

test("studio-draft keeps only owned paid look metadata, without signed URLs or candidates", () => {
  const storage = memoryStorage();
  const lookId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const canonicalSheetUrl = `${ORIGIN}/media/looks/user-a/${lookId}/sheet.webp`;
  const look = {
    lookId, canonicalSheetUrl, mode: "style_grid_2x2", styleId: "cute", rebateAmount: 0,
    candidateStyleIds: ["cute", "flat", "pixel", "anime"], selectedCellIndex: 2,
  };
  const draft = {
    ownerUserId: "user-a", activeLookId: lookId, userPrompt: "bird", slots: [],
    lookHistory: [
      null,
      { ...look, canonicalSheetUrl: canonicalSheetUrl.replace("user-a", "user-b") },
      { ...look, lookId: "wrong-id" },
      { ...look, mode: "invalid" },
      { ...look, candidateStyleIds: [null] },
      { ...look, canonicalSheetUrl: canonicalSheetUrl + "?signature=temporary",
        initialUrl: "private", candidates: [{ previewUrl: "blob:private", blob: "bytes" }] },
      { ...look, selectedCellIndex: 3 },
    ],
  };
  assert.equal(writeStudioDraft(draft, storage), true);
  const raw = storage.getItem(studioDraftKey("user-a"));
  assert.doesNotMatch(raw, /private|signature|candidates|bytes|user-b/);
  assert.equal(readStudioDraft("user-a", storage).activeLookId, lookId);
  assert.deepEqual(readStudioDraft("user-a", storage).lookHistory, [look]);
  assert.equal(readStudioDraft("user-b", storage), null);
  assert.equal(readStudioDraft(null, storage), null);

  storage.setItem(studioDraftKey("user-a"), JSON.stringify(draft));
  assert.deepEqual(readStudioDraft("user-a", storage).lookHistory, [look]);
  assert.equal(writeStudioDraft({ ...draft, ownerUserId: null }, storage), true);
  assert.equal(readStudioDraft("user-b", storage).lookHistory, undefined);
});

test("look history, edits, pending receipts and rebates share the stored UUID spelling", () => {
  const storage = memoryStorage();
  const author = "Artist";
  const lookId = "aabbccdd-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const pendingId = "aabbccdd-bbbb-4ccc-8ddd-ffffffffffff";
  const sheet = `${ORIGIN}/media/looks/${author}/${lookId}/sheet.webp`;
  const look = {
    lookId: lookId.toUpperCase(), canonicalSheetUrl: sheet, mode: "single_refine",
    styleId: "cute", candidateStyleIds: ["cute"], selectedCellIndex: 0, rebateAmount: 2,
  };
  const draft = {
    ownerUserId: author, userPrompt: "cat", slots: [], activeLookId: lookId.toUpperCase(),
    lookHistory: [
      look, { ...look, lookId, canonicalSheetUrl: null },
      { ...look, lookId: pendingId.toUpperCase(), canonicalSheetUrl: null },
    ],
    rebateLookId: lookId.toUpperCase(), rebateAmount: 2,
    lookRefinements: [{ lookId, cellIndex: 0, submittedLookId: pendingId.toUpperCase(), tweakInstruction: "Keep" }],
  };
  function check(saved) {
    assert.deepEqual(saved.lookHistory.map(item => item.lookId), [lookId, pendingId]);
    assert.equal(saved.lookHistory[0].canonicalSheetUrl, sheet);
    assert.equal(saved.activeLookId, lookId);
    assert.equal(saved.rebateLookId, lookId);
    assert.equal(saved.lookRefinements[0].submittedLookId, pendingId);
    assert.equal(saved.lookRefinements[0].tweakInstruction, "Keep");
  }
  storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  check(readStudioDraft(author, storage));
  assert.equal(writeStudioDraft(draft, storage), true);
  check(JSON.parse(storage.getItem(studioDraftKey(author))));
  assert.equal(readStudioDraft(author.toLowerCase(), storage), null);
});

test("unfinished look edits belong to an owned candidate in the current project", () => {
  const storage = memoryStorage();
  const lookId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const pendingId = "11111111-2222-4333-8444-555555555555";
  const look = {
    lookId, mode: "style_grid_2x2", styleId: "cute", candidateStyleIds: ["cute", "flat", "pixel", "bold"],
    canonicalSheetUrl: `${ORIGIN}/media/looks/user-a/${lookId}/sheet.webp`, selectedCellIndex: 2, rebateAmount: 2,
  };
  const pending = { ...look, lookId: pendingId, mode: "single_refine", canonicalSheetUrl: null };
  const edit = {
    lookId, cellIndex: 2, expanded: true, quickTweaks: ["bigger-eyes"], tweakInstruction: "Keep the scarf",
    submittedLookId: pendingId,
  };
  const draft = {
    ownerUserId: "user-a", userPrompt: "cat", slots: [], lookHistory: [look, pending],
    lookRefinements: [
      null, { ...edit, lookId: pendingId }, { ...edit, cellIndex: 4 }, { ...edit, lookId: "not-in-history" },
      { ...edit, quickTweaks: ["bigger-eyes", null, "bigger-eyes"], previewUrl: "blob:private" },
    ],
  };
  assert.equal(writeStudioDraft(draft, storage), true);
  assert.deepEqual(readStudioDraft("user-a", storage).lookRefinements, [edit]);
  assert.equal(storage.getItem(studioDraftKey("user-a")).includes("blob:private"), false);
  assert.equal(readStudioDraft("user-b", storage), null);
  storage.setItem(studioDraftKey("user-a"), JSON.stringify(draft));
  assert.deepEqual(readStudioDraft("user-a", storage).lookRefinements, [edit]);
  const refined = { ...pending, canonicalSheetUrl: look.canonicalSheetUrl.replace(lookId, pendingId) };
  const laterEdit = { ...edit, lookId: pendingId, cellIndex: 0 };
  assert.equal(writeStudioDraft({
    ...draft, lookHistory: [look, refined], lookRefinements: [laterEdit, { ...laterEdit, cellIndex: 1 }],
  }, storage), true);
  const edits = readStudioDraft("user-a", storage).lookRefinements;
  assert.equal(edits.length, 1);
  const [restored] = edits;
  assert.equal(restored.submittedLookId, undefined, "opening a past result must not erase its new edit");
  assert.equal(restored.tweakInstruction, edit.tweakInstruction);
  assert.equal(writeRemixDraft({ ownerUserId: "user-a", userPrompt: "dog", slots: [] }, storage), true);
  assert.equal(readStudioDraft("user-a", storage).lookRefinements, undefined);
  assert.equal(readStudioDraft("user-a", storage).lookHistory.length, 2);
});

test("Remix retains only the same author's paid history, pending receipts and unspent discount", () => {
  const storage = memoryStorage();
  const lookId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const pendingId = "aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff";
  const look = {
    lookId, mode: "single_refine", styleId: "cute", candidateStyleIds: ["cute"],
    canonicalSheetUrl: `${ORIGIN}/media/looks/user-a/${lookId}/sheet.webp`, selectedCellIndex: 0, rebateAmount: 2,
  };
  const pending = { ...look, lookId: pendingId, canonicalSheetUrl: null, rebateAmount: 0 };
  const original = {
    ownerUserId: "user-a", userPrompt: "cat", slots: [], references: [{ url: REF_A1, role: "pet" }],
    activeLookId: pendingId, lookHistory: [look, pending], rebateLookId: lookId, rebateAmount: 2,
  };
  const remix = { ownerUserId: "user-a", userPrompt: "dog", slots: [], lockedAnchor: { url: REF_A2, styleId: "flat" } };
  storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(original));
  assert.equal(writeRemixDraft(remix, storage), true);
  const saved = readStudioDraft("user-a", storage);
  assert.deepEqual(saved.lookHistory, [look, pending]);
  assert.equal(saved.activeLookId, pendingId);
  assert.equal(saved.rebateLookId, lookId);
  assert.equal(saved.rebateAmount, 2);
  assert.equal(saved.userPrompt, "dog");
  assert.equal(saved.references, undefined);
  assert.equal(saved.lockedAnchor.url, REF_A2);

  assert.equal(writeStudioDraft({ ...saved, rebateLookId: undefined, rebateAmount: undefined,
    lookHistory: [{ ...look, rebateAmount: 0 }, pending] }, storage), true);
  assert.equal(writeRemixDraft(remix, storage), true);
  const spent = readStudioDraft("user-a", storage);
  assert.equal(spent.lookHistory[0].rebateAmount, 0);
  assert.equal(spent.rebateLookId, undefined);
  assert.equal(spent.rebateAmount, undefined);

  storage.setItem(studioDraftKey("user-b"), JSON.stringify(original));
  assert.equal(writeRemixDraft({ ownerUserId: "user-b", userPrompt: "another pack", slots: [] }, storage), true);
  const other = readStudioDraft("user-b", storage);
  assert.equal(other.lookHistory, undefined);
  assert.equal(other.activeLookId, undefined);
  assert.equal(other.rebateLookId, undefined);
  assert.deepEqual(readStudioDraft("user-a", storage), spent);
});

test("an existing tab keeps its legacy draft until its owner successfully saves a scoped copy", () => {
  const storage = memoryStorage();
  const original = { ownerUserId: "user-a", userPrompt: "cat", slots: [], references: [
    { url: REF_A1, mimeType: "image/jpeg", role: "pet" },
  ] };
  storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(original));
  assert.equal(readStudioDraft(null, storage), null);
  assert.equal(readStudioDraft("user-b", storage), null);
  assert.equal(writeStudioDraft({ ownerUserId: "user-b", userPrompt: "dog", slots: [] }, storage), true);
  assert.deepEqual(readStudioDraft("user-a", storage), original);
  assert.equal(writeStudioDraft(original, { ...storage, setItem() { throw new Error("full"); } }), false);
  assert.equal(storage.getItem(DRAFT_STORAGE_KEY), JSON.stringify(original));
  assert.equal(writeStudioDraft(original, storage), true);
  assert.equal(storage.getItem(DRAFT_STORAGE_KEY), null);
  assert.deepEqual(readStudioDraft("user-a", storage).references, original.references);
  assert.equal(readStudioDraft("user-b", storage).userPrompt, "dog");
  assert.equal(readStudioDraft(null, storage), null);
});

test("a first Remix keeps both current and legacy guest drafts until they are actually adopted", () => {
  for (const guestKey of [studioDraftKey(null), DRAFT_STORAGE_KEY]) {
    const storage = memoryStorage();
    const guest = { userPrompt: "guest owl", slots: [{ index: 0, caption: "Stay up late" }] };
    const remix = { ownerUserId: "user-a", userPrompt: "kitten", slots: [] };
    storage.setItem(guestKey, JSON.stringify(guest));
    assert.equal(writeRemixDraft(remix, { ...storage, setItem() { throw new Error("full"); } }), false);
    assert.equal(storage.getItem(guestKey), JSON.stringify(guest));
    assert.equal(writeRemixDraft(remix, storage), true);
    assert.equal(writeStudioDraft(remix, storage), true);
    assert.equal(readStudioDraft("user-a", storage).userPrompt, "kitten");
    assert.deepEqual(readStudioDraft(null, storage), guest);
    assert.equal(writeStudioDraft({ ...readStudioDraft("user-b", storage), ownerUserId: "user-b" }, storage), true);
    assert.equal(readStudioDraft(null, storage), null);
    assert.deepEqual(readStudioDraft("user-b", storage).slots, guest.slots);
  }
});

test("a guest draft survives a returning author's visit and is adopted only once on first sign-in", () => {
  const storage = memoryStorage();
  const author = { ownerUserId: "user-a", userPrompt: "cat", slots: [] };
  writeStudioDraft(author, storage);
  writeStudioDraft({ userPrompt: "guest owl", slots: [] }, storage);
  assert.equal(readStudioDraft("user-a", storage).userPrompt, "cat");
  writeStudioDraft(author, storage);
  assert.equal(readStudioDraft(null, storage).userPrompt, "guest owl");
  const guest = readStudioDraft("user-b", storage);
  assert.equal(guest.userPrompt, "guest owl");
  writeStudioDraft({ ...guest, ownerUserId: "user-b" }, storage);
  assert.equal(readStudioDraft(null, storage), null);
  assert.equal(readStudioDraft("user-c", storage), null);
  assert.equal(readStudioDraft("user-b", storage).userPrompt, "guest owl");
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
  let storageUnavailable = false;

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
          referenceExists: async (url) => {
            if (storageUnavailable && url === REF_A2) throw new Error("Temporary storage failure");
            return existingSet.has(url);
          },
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

  storageUnavailable = true;
  const unavailable = await mod.exports.POST(
    new Request(`${ORIGIN}/api/uploads/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls: [REF_A1, REF_A2] }),
    })
  );
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).items, undefined);
});

test("studio-draft ignores unsaved local blob/empty references while preserving persisted SHA-256 and UUID WebP refs", () => {
  const storage = memoryStorage();
  const shaRef = `${ORIGIN}/media/refs/user-a/${"a".repeat(64)}.webp`;
  const cleaned = sanitizeDraftReferences([
    { url: "", mimeType: "image/webp", role: "character" },
    { url: "blob:https://sticker.example/local-only", mimeType: "image/webp", role: "pet" },
    { url: `${shaRef}?expires=9999&signature=sig`, mimeType: "image/webp", role: "character" },
    { url: REF_A1, mimeType: "image/jpeg", role: "outfit" },
  ]);
  assert.deepEqual(cleaned, [
    { url: shaRef, mimeType: "image/webp", role: "character" },
    { url: REF_A1, mimeType: "image/jpeg", role: "outfit" },
  ]);

  writeStudioDraft(
    {
      ownerUserId: "user-a",
      userPrompt: "lazy ref test",
      styleId: "chibi-handdrawn",
      themeId: "daily-essentials",
      gridSize: "3x3",
      captionMode: "en",
      slots: [],
      references: [
        { url: "", mimeType: "image/webp", role: "character" },
        { url: "blob:https://sticker.example/abc", mimeType: "image/webp", role: "prop" },
        { url: shaRef, mimeType: "image/webp", role: "character" },
      ],
    },
    storage
  );

  const restored = filterDraftReferencesForUser(readStudioDraft("user-a", storage), "user-a");
  assert.deepEqual(restored, [{ url: shaRef, mimeType: "image/webp", role: "character" }]);
});

test("invalid credit summaries cannot publish a balance, prices or admin visibility", async t => {
  const originalFetch = globalThis.fetch;
  const userId = "owner";
  resetCreditsStore(userId);
  const seen = [];
  const unsubscribe = subscribeCreditsBalance(value => seen.push(value));
  t.after(() => {
    unsubscribe();
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });
  const read = (balance, cost, isAdmin) => {
    globalThis.fetch = async () => Response.json({
      balance, isAdmin, gridCosts: { "3x3": cost, "4x4": 21 }, lookExploreCost: 3,
    });
    return fetchCreditsBalanceSummary({ userId, force: true });
  };
  assert.equal(await read(-1, 55, true), null);
  assert.equal(getCachedCreditsBalance(userId), null);
  assert.equal(getCachedStudioCosts(userId), null);
  assert.equal(getCachedIsAdmin(userId), false);
  assert.equal(await read(45, 13, false), 45);
  const costs = getCachedStudioCosts(userId);
  for (const invalid of [-1, 2.5, Number.MAX_SAFE_INTEGER + 1, "8", null, undefined]) {
    assert.equal(await read(invalid, 99, true), null);
    assert.equal(getCachedCreditsBalance(userId), 45);
    assert.equal(getCachedStudioCosts(userId), costs);
    assert.equal(getCachedIsAdmin(userId), false);
  }
  assert.equal(await read(0, 14, true), 0);
  assert.equal(getCachedStudioCosts(userId).cost3x3, 14);
  assert.equal(getCachedIsAdmin(userId), true);
  assert.deepEqual(seen, [45, 0]);
});

test("invalid receipts and direct writes cannot invalidate a pending wallet read", async t => {
  const originalFetch = globalThis.fetch;
  const pending = Promise.withResolvers();
  let reads = 0;
  globalThis.fetch = () => {
    reads++;
    return pending.promise;
  };
  const userId = "owner";
  resetCreditsStore(userId);
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });
  setCachedBalance(45, userId);
  const earlier = createReceiptBalanceUpdater(userId);
  const active = fetchCreditsBalanceSummary({ userId, force: true });
  const current = createReceiptBalanceUpdater(userId);
  for (const invalid of [2.5, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    earlier(invalid);
    current(invalid);
    setCachedBalance(invalid, userId);
    assert.equal(getCachedCreditsBalance(userId), 45);
  }
  assert.equal(reads, 1);
  pending.resolve(Response.json({ balance: 60 }));
  assert.equal(await active, 60);
  assert.equal(getCachedCreditsBalance(userId), 60);
  createReceiptBalanceUpdater(userId)(0);
  assert.equal(getCachedCreditsBalance(userId), 0);
  setCachedBalance(null, userId);
  assert.equal(getCachedCreditsBalance(userId), null);
});

test("a late transaction balance cannot replace a newer wallet snapshot, even after returning", async (t) => {
  const originalFetch = globalThis.fetch;
  const queries = [];
  globalThis.fetch = () => {
    const response = Promise.withResolvers();
    queries.push(response);
    return response.promise;
  };
  resetCreditsStore("owner");
  const seen = [];
  const unsubscribe = subscribeCreditsBalance(value => seen.push(value));
  t.after(() => {
    unsubscribe();
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });
  const earlier = createReceiptBalanceUpdater("owner");
  const later = createReceiptBalanceUpdater("owner");
  later(72);
  assert.equal(queries.length, 0);
  earlier(32);
  assert.deepEqual(seen, [72]);
  assert.equal(queries.length, 1);
  const refreshed = fetchCreditsBalanceSummary({ userId:"owner", ttlMs:0 });
  queries[0].resolve(Response.json({ balance:75 }));
  assert.equal(await refreshed, 75);
  assert.deepEqual(seen, [72, 75]);

  const switched = createReceiptBalanceUpdater("owner");
  const returning = createReceiptBalanceUpdater("owner");
  resetCreditsStore("other");
  switched(31);
  assert.equal(queries.length, 1);
  resetCreditsStore("owner");
  setCachedBalance(80, "owner");
  returning(30);
  assert.equal(queries.length, 2);
  const offline = fetchCreditsBalanceSummary({ userId:"owner", ttlMs:0 });
  queries[1].resolve(Response.json({}, { status:503 }));
  assert.equal(await offline, null);
  assert.equal(getCachedCreditsBalance("owner"), 80);
  assert.deepEqual(seen, [72, 75, null, null, 80]);
});

test("the wallet waits for the session after a read identifies another account", t => {
  const owner = "owner", other = "other";
  resetCreditsStore(owner);
  t.after(() => resetCreditsStore());
  const initial = { userId: owner, balance: 42, gridCosts: { "3x3": 11, "4x4": 15 }, lookExploreCost: 3, isAdmin: true };
  const changed = { ...initial, userId: other, balance: 75, isAdmin: false };
  assert.equal(createCreditsSnapshotUpdater(owner)(initial), 42);
  const late = createCreditsSnapshotUpdater(owner);
  assert.equal(createCreditsSnapshotUpdater(owner)(changed), null);
  assert.equal(getWalletSessionIssue(owner), "changed");
  assert.equal(getCachedIsAdmin(owner), false);
  assert.equal(getCachedStudioCosts(owner), null);
  setCachedBalance(90, owner);
  setCachedBalance(91, other);
  assert.equal(getCachedCreditsBalance(owner), null);
  assert.equal(getCachedCreditsBalance(other), null);

  resetCreditsStore(other);
  assert.equal(getWalletSessionIssue(owner), null);
  assert.equal(createCreditsSnapshotUpdater(other)(changed), 75);
  assert.equal(late(initial), null);
  assert.equal(getCachedCreditsBalance(other), 75);
  assert.equal(getCachedIsAdmin(other), false);
  assert.equal(getWalletSessionIssue(other), null);
});

test("overlapping wallet reads compare SQL times and cannot undo a write or account change", t => {
  const userId = "owner";
  resetCreditsStore(userId);
  t.after(() => resetCreditsStore());
  const snapshot = (balance, readAtMicros) => ({
    balance, readAtMicros, isAdmin: true, gridCosts: { "3x3": 7, "4x4": 14 }, lookExploreCost: 2,
  });
  const first = createCreditsSnapshotUpdater(userId);
  const second = createCreditsSnapshotUpdater(userId);
  assert.equal(second(snapshot(70, 200)), 70);
  assert.equal(first(snapshot(63, 300)), 63, "the earlier request read the wallet after the debit");
  const outdated = createCreditsSnapshotUpdater(userId);
  const valid = createCreditsSnapshotUpdater(userId);
  assert.equal(valid(snapshot(0, 400)), 0);
  assert.equal(outdated(snapshot(63, 300)), null);
  assert.equal(getCachedCreditsBalance(userId), 0);

  // A legacy response without a timestamp can still publish when reads do not overlap.
  for (const stamp of [undefined, "600", 510.5, null, 500]) {
    const delayed = createCreditsSnapshotUpdater(userId);
    assert.equal(createCreditsSnapshotUpdater(userId)(snapshot(11, 500)), 11);
    assert.equal(delayed(snapshot(90, stamp)), null);
  }
  assert.equal(createCreditsSnapshotUpdater(userId)(snapshot(14)), 14);
  const beforeDebit = createCreditsSnapshotUpdater(userId);
  setCachedBalance(7, userId);
  assert.equal(beforeDebit(snapshot(100, 1000)), null);
  assert.equal(getCachedCreditsBalance(userId), 7);

  const beforeExit = createCreditsSnapshotUpdater(userId);
  resetCreditsStore("other");
  resetCreditsStore(userId);
  assert.equal(beforeExit(snapshot(55, 2000)), null);
  assert.equal(getCachedCreditsBalance(userId), null);
  assert.equal(getCachedStudioCosts(userId), null);
  assert.equal(getCachedIsAdmin(userId), false);
});

test("only the latest credit summary may publish balances, prices and admin visibility", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = () => {
    const response = Promise.withResolvers();
    requests.push(response);
    return response.promise;
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });
  const summary = (balance, cost, isAdmin) => Response.json({
    balance, isAdmin, lookExploreCost: 2, gridCosts: { "3x3": cost, "4x4": 20 },
  });
  resetCreditsStore("user-a");
  const first = fetchCreditsBalanceSummary({ userId: "user-a" });
  const second = fetchCreditsBalanceSummary({ userId: "user-a", force: true });
  assert.equal(requests.length, 2);
  requests[1].resolve(summary(88, 11, false));
  assert.equal(await second, 88);
  requests[0].resolve(summary(123, 10, true));
  assert.equal(await first, null);
  assert.equal(getCachedCreditsBalance("user-a"), 88);
  assert.equal(getCachedStudioCosts("user-a")?.cost3x3, 11);
  assert.equal(getCachedIsAdmin("user-a"), false);

  const previous = fetchCreditsBalanceSummary({ userId: "user-a", force: true });
  resetCreditsStore("user-b");
  const current = fetchCreditsBalanceSummary({ userId: "user-b" });
  setCachedBalance(32, "user-a");
  refreshUnconfirmedBalance("user-a");
  assert.equal(getCachedCreditsBalance("user-b"), null);
  assert.equal(requests.length, 4);
  requests[2].resolve(summary(44, 9, true));
  assert.equal(await previous, null);
  requests[3].resolve(summary(82, 14, false));
  assert.equal(await current, 82);
  assert.equal(await fetchCreditsBalanceSummary({ userId: "user-a", force: true }), null);
  setCachedBalance(31, "user-a");
  assert.equal(getCachedCreditsBalance("user-b"), 82);
  assert.equal(getCachedCreditsBalance(null), null);
  assert.equal(getCachedStudioCosts("user-b")?.cost3x3, 14);
  assert.equal(getCachedIsAdmin("user-b"), false);

  resetCreditsStore();
  setCachedBalance(19, "user-b");
  refreshUnconfirmedBalance("user-b");
  assert.equal(await fetchCreditsBalanceSummary({ userId: "user-b", force: true }), null);
  assert.equal(getCachedCreditsBalance("user-b"), null);
  assert.equal(requests.length, 4);
});

test("only a current 401 can clear the wallet, unlike a transient failure or a late 401", async t => {
  const originalFetch = globalThis.fetch;
  const delayed = Promise.withResolvers();
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });
  resetCreditsStore("buyer");
  const refresh = () => fetchCreditsBalanceSummary({ userId: "buyer", force: true });
  globalThis.fetch = () => delayed.promise;
  const previous = refresh();
  globalThis.fetch = async () => Response.json({ balance: 32, isAdmin: true });
  assert.equal(await refresh(), 32);
  delayed.resolve(new Response(null, { status: 401 }));
  assert.equal(await previous, null);
  globalThis.fetch = async () => new Response(null, { status: 503 });
  assert.equal(await refresh(), null);
  assert.equal(getCachedCreditsBalance("buyer"), 32);
  assert.equal(getCachedIsAdmin("buyer"), true);

  globalThis.fetch = async () => new Response(null, { status: 401 });
  assert.equal(await refresh(), null);
  assert.equal(getWalletSessionIssue("buyer"), "signed-out");
  assert.equal(getCachedCreditsBalance("buyer"), null);
  assert.equal(getCachedIsAdmin("buyer"), false);
  assert.equal(await refresh(), null);
  resetCreditsStore("buyer");
  globalThis.fetch = async () => Response.json({ balance: 19 });
  assert.equal(await refresh(), 19);
});

test("unconfirmed refunds invalidate stale balances without disturbing a different account", async (suite) => {
  const originalFetch = globalThis.fetch;
  suite.after(() => {
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });
  const oldSummary = Promise.withResolvers();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return calls === 1 ? oldSummary.promise : Response.json({}, { status: 503 });
  };
  resetCreditsStore("user-a");
  setCachedBalance(50, "user-a");
  const stale = fetchCreditsBalanceSummary({ userId: "user-a", force: true });
  refreshUnconfirmedBalance("user-a");
  assert.equal(getCachedCreditsBalance("user-a"), null);
  assert.equal(await fetchCreditsBalanceSummary({ userId: "user-a" }), null);
  oldSummary.resolve(Response.json({ balance: 50, lookExploreCost: 7, gridCosts: { "3x3": 13, "4x4": 21 } }));
  assert.equal(await stale, null);
  assert.equal(getCachedCreditsBalance("user-a"), null);
  assert.equal(getCachedStudioCosts("user-a"), null);
  resetCreditsStore("user-b");
  setCachedBalance(90, "user-b");
  refreshUnconfirmedBalance("user-a");
  assert.equal(getCachedCreditsBalance("user-b"), 90);
  assert.equal(calls, 2);
});

test("credits-client coalesces in-flight summary fetches, caches within TTL, and broadcasts updates", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetCreditsStore();
  });

  resetCreditsStore("user-a");
  let calls = 0;
  let requestedUrls = [];
  let resolveFetch = null;
  globalThis.fetch = async (input) => {
    calls++;
    requestedUrls.push(String(input));
    const balance = await new Promise((resolve) => {
      resolveFetch = resolve;
    });
    return Response.json({ balance, ledger: [], lookExploreCost: 7, gridCosts: { "3x3": 13, "4x4": 21 } });
  };

  const seen = [];
  const unsubscribe = subscribeCreditsBalance((val) => seen.push(val));

  // Two simultaneous callers share a single GET /api/credits?summary=1 request.
  const p1 = fetchCreditsBalanceSummary({ userId: "user-a" });
  const p2 = fetchCreditsBalanceSummary({ userId: "user-a" });
  assert.equal(calls, 1);
  assert.deepEqual(requestedUrls, ["/api/credits?summary=1"]);

  resolveFetch(120);
  const [b1, b2] = await Promise.all([p1, p2]);
  assert.equal(b1, 120);
  assert.equal(b2, 120);
  assert.equal(getCachedCreditsBalance("user-a"), 120);
  const costs = getCachedStudioCosts("user-a");
  assert.deepEqual(costs, { cost3x3: 13, cost4x4: 21, lookExploreCost: 7 });
  assert.equal(getCachedStudioCosts("user-b"), null);

  // Subsequent read within TTL serves cache without fetching again.
  const b3 = await fetchCreditsBalanceSummary({ userId: "user-a" });
  assert.equal(b3, 120);
  assert.equal(calls, 1);

  // Explicit balance update (e.g. after generation) notifies subscribers immediately.
  setCachedBalance(110, "user-a");
  assert.equal(getCachedCreditsBalance("user-a"), 110);
  assert.equal(getCachedStudioCosts("user-a"), costs);
  assert.deepEqual(seen, [120, 110]);

  // Invalidating or forcing triggers a fresh summary fetch.
  invalidateCreditsCache();
  globalThis.fetch = async (input) => {
    calls++;
    requestedUrls.push(String(input));
    return Response.json({ balance: 95, ledger: [], lookExploreCost: 0, gridCosts: { "3x3": 1.5, "4x4": 21 } });
  };
  const b4 = await fetchCreditsBalanceSummary({ userId: "user-a" });
  assert.equal(b4, 95);
  assert.equal(getCachedStudioCosts("user-a"), null);
  assert.equal(calls, 2);

  // Switching users resets prior user's cached balance.
  assert.equal(getCachedCreditsBalance("user-b"), null);
  unsubscribe();
});
