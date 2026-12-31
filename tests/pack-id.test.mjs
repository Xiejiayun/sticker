import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { ownedReference, objectKey } from "../src/lib/storage/media.ts";
import { UUID_RE } from "../src/lib/pack-request-id.ts";
import * as packErrors from "../src/lib/pack-errors.ts";

const source = fs.readFileSync(new URL("../src/app/api/packs/[id]/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const ORIGIN = "https://sticker.example";
const VALID_UUID = "11111111-2222-4333-8444-555555555555";
const SECOND_UUID = "22222222-3333-4444-8555-666666666666";
const MASTER_URL = `${ORIGIN}/media/packs/user-a/${VALID_UUID}/master.png`;
const SECOND_MASTER_URL = `${ORIGIN}/media/packs/user-a/${SECOND_UUID}/master.png`;
const SHARED_REF_URL = `${ORIGIN}/media/refs/user-a/aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`;
const EXCLUSIVE_REF_URL = `${ORIGIN}/media/refs/user-a/bbbb2222-cccc-4ddd-8eee-ffffffffffff.jpg`;

function fixture(options = {}) {
  const counts = { select: 0, delete: 0, deletedR2: [], deletedAssets: [] };
  const initialPacks = options.missing
    ? []
    : (options.packs ?? [
        {
          id: VALID_UUID,
          userId: "user-a",
          status: options.status ?? "COMPLETED",
          themeId: "daily-essentials",
          gridSize: "3x3",
          styleId: "chibi-handdrawn",
          userPrompt: "cat",
          creditsCost: 10,
          createdAt: new Date("2026-11-25T07:00:00Z"),
          masterImageUrl: MASTER_URL,
          slotsConfig: [],
          referenceImages: options.referenceImages ?? [],
        },
      ]);
  const packMap = new Map(initialPacks.map((p) => [p.id, { ...p }]));
  const bucket = new Set(options.bucketKeys ?? []);
  let failDeleteAttempts = options.failDeleteAttempts ?? 0;

  const evalWhere = (cond, row) => {
    if (!cond) return true;
    if (cond.op === "and") return cond.args.every((c) => evalWhere(c, row));
    if (cond.op === "eq") return row[cond.field] === cond.value;
    if (cond.op === "ne") return row[cond.field] !== cond.value;
    return true;
  };

  const db = {
    select: () => ({
      from: () => ({
        where: (cond) => {
          const matches = () => Array.from(packMap.values()).filter((row) => evalWhere(cond, row));
          return {
            limit: async (n) => {
              counts.select++;
              return matches().slice(0, n);
            },
            then: (resolve, reject) => {
              counts.select++;
              return Promise.resolve(matches()).then(resolve, reject);
            },
          };
        },
      }),
    }),
    delete: () => ({
      where: (cond) => ({
        returning: async () => {
          counts.delete++;
          const removed = [];
          for (const [id, row] of packMap.entries()) {
            if (evalWhere(cond, row)) {
              removed.push(row);
              packMap.delete(id);
            }
          }
          return removed;
        },
      }),
    }),
  };

  const modules = {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": {
      and: (...args) => ({ op: "and", args }),
      eq: (field, value) => ({ op: "eq", field, value }),
      ne: (field, value) => ({ op: "ne", field, value }),
    },
    "@/lib/auth": { getServerSession: async () => (options.anonymous ? null : { user: { id: "user-a" } }) },
    "@/lib/credits": { isDeletedPack: async () => false },
    "@/lib/pack-errors": packErrors,
    "@/lib/pack-request-id": { UUID_RE },
    "@/db": {
      getDb: () => db,
      stickerPacks: {
        id: "id",
        userId: "userId",
        status: "status",
        masterImageUrl: "masterImageUrl",
        referenceImages: "referenceImages",
      },
    },
    "@/lib/r2": {
      isR2Configured: () => options.r2Configured ?? true,
      isOwnedReferenceUrl: (url, userId) => ownedReference(url, userId, ORIGIN),
      getObjectReadUrl: async (url) => `${url}?signature=test-only`,
      deleteR2Object: async (url) => {
        if (failDeleteAttempts > 0) {
          failDeleteAttempts--;
          throw new Error("Simulated R2 transient failure");
        }
        counts.deletedR2.push(url);
        const key = objectKey(url, ORIGIN);
        if (key) bucket.delete(key);
      },
      deletePackStoreAssets: async (userId, packId) => {
        assert.equal(userId, "user-a");
        if (options.failAssetDeleteOnce) {
          options.failAssetDeleteOnce = false;
          throw new Error("Simulated R2 asset delete failure");
        }
        counts.deletedAssets.push(packId);
        const prefix = `packs/${userId}/${packId}/assets/`;
        for (const key of Array.from(bucket)) {
          if (key.startsWith(prefix)) bucket.delete(key);
        }
      },
    },
  };

  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])((id) => {
    assert.ok(id in modules, `Unexpected dependency: ${id}`);
    return modules[id];
  }, mod, mod.exports);

  return { counts, packMap, bucket, GET: mod.exports.GET, DELETE: mod.exports.DELETE };
}

test("unauthenticated GET and DELETE return 401 even when id is not a UUID", async () => {
  const { GET, DELETE, counts } = fixture({ anonymous: true });
  const ctx = { params: Promise.resolve({ id: "deployment-check" }) };
  assert.equal((await GET(new Request("https://sticker.example/api/packs/deployment-check"), ctx)).status, 401);
  assert.equal((await DELETE(new Request("https://sticker.example/api/packs/deployment-check", { method: "DELETE" }), ctx)).status, 401);
  assert.equal(counts.select, 0);
  assert.equal(counts.delete, 0);
});

test("authenticated GET and DELETE reject malformed UUIDs with 404 without querying DB", async () => {
  const { GET, DELETE, counts } = fixture();
  for (const badId of ["not-a-uuid", "1234", `${VALID_UUID}-extra`]) {
    const ctx = { params: Promise.resolve({ id: badId }) };
    const getRes = await GET(new Request(`https://sticker.example/api/packs/${badId}`), ctx);
    assert.equal(getRes.status, 404);
    const delRes = await DELETE(new Request(`https://sticker.example/api/packs/${badId}`, { method: "DELETE" }), ctx);
    assert.equal(delRes.status, 404);
  }
  assert.equal(counts.select, 0);
  assert.equal(counts.delete, 0);
});

test("GET omits old database diagnostics and preserves ordinary pack failures", async () => {
  const { GET, packMap } = fixture({ status: "FAILED" });
  const saved = packMap.get(VALID_UUID);
  for (const [stored, expected] of [
    ["Failed query: update sticker_packs params: local-input", "Could not confirm whether the sticker pack was saved."],
    ["Generation timed out", "Generation timed out"],
    [null, null],
  ]) {
    saved.errorMessage = stored;
    const response = await GET(new Request(`${ORIGIN}/api/packs/${VALID_UUID}`), {
      params: Promise.resolve({ id: VALID_UUID }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).pack.errorMessage, expected);
    assert.equal(saved.errorMessage, stored);
  }
});

test("authenticated GET and DELETE with valid UUID query DB and handle R2 cleanup", async () => {
  const { GET, DELETE, counts } = fixture();
  const ctx = { params: Promise.resolve({ id: VALID_UUID }) };

  const getRes = await GET(new Request(`https://sticker.example/api/packs/${VALID_UUID}`), ctx);
  assert.equal(getRes.status, 200);
  const body = await getRes.json();
  assert.equal(body.pack.id, VALID_UUID);
  assert.match(body.pack.masterImageUrl, /\?signature=test-only$/);
  assert.equal(body.packs, undefined);
  assert.equal(counts.select, 1);

  const delRes = await DELETE(new Request(`https://sticker.example/api/packs/${VALID_UUID}`, { method: "DELETE" }), ctx);
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.ok, true);
  assert.equal(delBody.storageCleaned, true);
  assert.equal(counts.delete, 1);
  assert.deepEqual(counts.deletedR2, [MASTER_URL]);
  assert.deepEqual(counts.deletedAssets, [VALID_UUID]);
});

test("DELETE preserves DB record on R2 cleanup failure and succeeds cleanly on retry", async () => {
  const masterKey = `packs/user-a/${VALID_UUID}/master.png`;
  const bannerKey = `packs/user-a/${VALID_UUID}/assets/banner.png`;
  const { DELETE, counts, packMap, bucket } = fixture({
    failDeleteAttempts: 1,
    bucketKeys: [masterKey, bannerKey],
  });
  const ctx = { params: Promise.resolve({ id: VALID_UUID }) };

  // First attempt fails R2 delete -> DB record MUST remain so user can retry.
  const first = await DELETE(new Request(`${ORIGIN}/api/packs/${VALID_UUID}`, { method: "DELETE" }), ctx);
  assert.equal(first.status, 502);
  assert.equal((await first.json()).retryable, true);
  assert.equal(counts.delete, 0);
  assert.equal(packMap.has(VALID_UUID), true);
  assert.equal(bucket.has(masterKey), true);
  assert.equal(bucket.has(bannerKey), true);
  assert.deepEqual(counts.deletedAssets, []);

  // Retry succeeds -> both R2 objects and DB record are removed.
  const retry = await DELETE(new Request(`${ORIGIN}/api/packs/${VALID_UUID}`, { method: "DELETE" }), ctx);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).storageCleaned, true);
  assert.equal(counts.delete, 1);
  assert.equal(packMap.has(VALID_UUID), false);
  assert.equal(bucket.has(masterKey), false);
  assert.equal(bucket.has(bannerKey), false);
});

test("DELETE removes exclusive references while preserving shared references used by other packs", async () => {
  const sharedKey = objectKey(SHARED_REF_URL, ORIGIN);
  const exclusiveKey = objectKey(EXCLUSIVE_REF_URL, ORIGIN);
  const masterAKey = objectKey(MASTER_URL, ORIGIN);
  const masterBKey = objectKey(SECOND_MASTER_URL, ORIGIN);
  const { DELETE, bucket, packMap } = fixture({
    packs: [
      {
        id: VALID_UUID,
        userId: "user-a",
        status: "COMPLETED",
        masterImageUrl: MASTER_URL,
        referenceImages: [
          { url: SHARED_REF_URL, role: "character", mimeType: "image/jpeg" },
          { url: EXCLUSIVE_REF_URL, role: "prop", mimeType: "image/jpeg" },
        ],
      },
      {
        id: SECOND_UUID,
        userId: "user-a",
        status: "COMPLETED",
        masterImageUrl: SECOND_MASTER_URL,
        referenceImages: [
          { url: SHARED_REF_URL, role: "character", mimeType: "image/jpeg" },
        ],
      },
    ],
    bucketKeys: [masterAKey, masterBKey, sharedKey, exclusiveKey],
  });

  // Delete pack A: exclusive ref & master A are deleted, shared ref is preserved for pack B.
  const resA = await DELETE(new Request(`${ORIGIN}/api/packs/${VALID_UUID}`, { method: "DELETE" }), {
    params: Promise.resolve({ id: VALID_UUID }),
  });
  assert.equal(resA.status, 200);
  const bodyA = await resA.json();
  assert.equal(bodyA.retainedSharedReferences, 1);
  assert.equal(packMap.has(VALID_UUID), false);
  assert.equal(packMap.has(SECOND_UUID), true);
  assert.equal(bucket.has(masterAKey), false);
  assert.equal(bucket.has(exclusiveKey), false);
  assert.equal(bucket.has(sharedKey), true);
  assert.equal(bucket.has(masterBKey), true);

  // Now delete pack B: shared ref has no remaining owners, so it is finally cleaned up too.
  const resB = await DELETE(new Request(`${ORIGIN}/api/packs/${SECOND_UUID}`, { method: "DELETE" }), {
    params: Promise.resolve({ id: SECOND_UUID }),
  });
  assert.equal(resB.status, 200);
  const bodyB = await resB.json();
  assert.equal(bodyB.retainedSharedReferences, 0);
  assert.equal(bucket.size, 0);
});

test("DELETE rejects in-flight PROCESSING pack with 409 without mutating storage or DB", async () => {
  const { DELETE, counts, packMap } = fixture({ status: "PROCESSING" });
  const res = await DELETE(new Request(`${ORIGIN}/api/packs/${VALID_UUID}`, { method: "DELETE" }), {
    params: Promise.resolve({ id: VALID_UUID }),
  });
  assert.equal(res.status, 409);
  assert.equal(counts.delete, 0);
  assert.equal(counts.deletedR2.length, 0);
  assert.equal(packMap.has(VALID_UUID), true);
});
