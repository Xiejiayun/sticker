import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as localeUtils from "../src/i18n/locales.ts";
import publicRoutes from "../cloudflare/public-routes.json" with { type: "json" };
import * as media from "../src/lib/storage/media.ts";
import { serveMedia } from "../cloudflare/media.js";
import { UUID_RE } from "../src/lib/pack-request-id.ts";
import * as packErrors from "../src/lib/pack-errors.ts";

const require = createRequire(import.meta.url);
const ORIGIN = "https://sticker.example";
const SECRET = "test-secret-only-not-for-production-123456789";
const VALID_UUID = "aa11bb22-cc33-4333-8444-555555555555";
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, // RIFF
  0x14, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, // WEBP
  0x56, 0x50, 0x38, 0x20,
  0x08, 0x00, 0x00, 0x00,
]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

function loadTsModule(relPath, mocks) {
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

function loadWorkerWithOpenNextStub(onOpenNextFetch) {
  const staticRoutes = Object.fromEntries(
    localeUtils.supportedLocales.flatMap((locale) =>
      publicRoutes.pages.map((page) => [`/${locale}${page}`, `/__pages/${locale}${page}`])
    )
  );
  // Replace dynamic import("../.open-next/worker.js") with an injectable stub call so we can
  // verify both zero-import fast-path execution and forwarding of cookie-bearing / POST requests.
  const rawSource = fs.readFileSync(new URL("../cloudflare/worker.js", import.meta.url), "utf8");
  assert.match(rawSource, /await import\("\.\.\/\.open-next\/worker\.js"\)/);
  const patchedSource = rawSource.replace(
    'await import("../.open-next/worker.js")',
    "await __loadOpenNextWorker()"
  );
  const { outputText } = ts.transpileModule(patchedSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports", "__loadOpenNextWorker"])(
    (id) => {
      if (id === "../.open-next/static-routes.json") return staticRoutes;
      if (id === "./public-routes.json") return publicRoutes;
      if (id === "../src/i18n/locales.ts") return localeUtils;
      if (id === "./media.js") return { serveMedia };
      throw new Error(`Unexpected Worker dependency: ${id}`);
    },
    mod,
    mod.exports,
    async () => ({ default: { fetch: onOpenNextFetch } })
  );
  return mod.exports.default;
}

test("cloudflare/worker.js fast-paths cookie-less GET /api/auth/get-session and forwards cookie-bearing or POST requests", async () => {
  const forwarded = [];
  const worker = loadWorkerWithOpenNextStub(async (req) => {
    forwarded.push({ method: req.method, path: new URL(req.url).pathname, cookie: req.headers.get("cookie") });
    return Response.json({ session: { id: "s1" }, user: { id: "u1" } });
  });

  // 1. Anonymous GET with no cookie or non-session cookies hits fast-path without loading OpenNext
  for (const cookie of [null, "", "NEXT_LOCALE=zh; theme=light", "other_cookie=1"]) {
    const headers = cookie !== null ? { Cookie: cookie } : {};
    const res = await worker.fetch(new Request(`${ORIGIN}/api/auth/get-session`, { method: "GET", headers }), {}, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Sticker-Auth-Fastpath"), "1");
    assert.equal(res.headers.get("Content-Type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    assert.equal(await res.text(), "null");
  }
  assert.equal(forwarded.length, 0);

  // 2. Cookie-bearing GET (default, __Secure- prefixed, or custom prefix ending in session_token=) MUST forward to OpenNext
  for (const cookie of [
    "better-auth.session_token=abc.sig",
    "NEXT_LOCALE=en; __Secure-better-auth.session_token=abc.sig",
    "custom.SESSION_TOKEN=abc.sig",
  ]) {
    const res = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/get-session`, { method: "GET", headers: { Cookie: cookie } }),
      {},
      {}
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Sticker-Auth-Fastpath"), null);
    assert.equal((await res.json()).user.id, "u1");
  }
  assert.equal(forwarded.length, 3);

  // 3. POST /api/auth/get-session or other /api/auth/* paths MUST forward even without cookies
  const postRes = await worker.fetch(new Request(`${ORIGIN}/api/auth/get-session`, { method: "POST" }), {}, {});
  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get("X-Sticker-Auth-Fastpath"), null);

  const otherApiRes = await worker.fetch(new Request(`${ORIGIN}/api/health`, { method: "GET" }), {}, {});
  assert.equal(otherApiRes.status, 200);
  assert.equal(otherApiRes.headers.get("X-Sticker-Auth-Fastpath"), null);
  assert.equal(forwarded.length, 5);
});

test("serveMedia serves thumb.webp as immutable when present and returns 404 when missing (never substitutes master)", async () => {
  const thumbKey = media.packThumbKey("user-a", VALID_UUID);
  const masterKey = `packs/user-a/${VALID_UUID}/master.png`;
  const objects = new Map([
    [masterKey, { bytes: VALID_PNG, metadata: { contentType: "image/png" }, etag: '"master-etag"' }],
  ]);
  const env = {
    R2_SIGNING_SECRET: SECRET,
    STICKER_IMAGES: {
      async get(key) {
        const stored = objects.get(key);
        if (!stored) return null;
        return {
          size: stored.bytes.length,
          httpEtag: stored.etag,
          body: stored.bytes,
          writeHttpMetadata(headers) {
            headers.set("Content-Type", stored.metadata.contentType);
          },
        };
      },
      async head(key) {
        const stored = objects.get(key);
        if (!stored) return null;
        return {
          size: stored.bytes.length,
          httpEtag: stored.etag,
          writeHttpMetadata(headers) {
            headers.set("Content-Type", stored.metadata.contentType);
          },
        };
      },
    },
  };

  const thumbUrl = media.imageUrl(thumbKey, ORIGIN);
  const signedThumbUrl = await media.signedImageUrl({ url: thumbUrl, secret: SECRET, method: "GET" });

  // Missing thumb returns 404 (even though master exists)
  const missingRes = await serveMedia(new Request(signedThumbUrl), env);
  assert.equal(missingRes.status, 404);

  // Present thumb returns 200 with WebP bytes + immutable Cache-Control
  objects.set(thumbKey, { bytes: VALID_WEBP, metadata: { contentType: "image/webp" }, etag: '"thumb-etag"' });
  const hitRes = await serveMedia(new Request(signedThumbUrl), env);
  assert.equal(hitRes.status, 200);
  assert.equal(hitRes.headers.get("Content-Type"), "image/webp");
  assert.equal(hitRes.headers.get("Cache-Control"), "private, max-age=3600, immutable");
  assert.deepEqual(new Uint8Array(await hitRes.arrayBuffer()), VALID_WEBP);
});

function createThumbRouteFixture(options = {}) {
  const objects = new Map(options.initialObjects ?? []);
  const masterKey = `packs/user-a/${VALID_UUID}/master.png`;
  const checks = [];
  const env = {
    STICKER_IMAGES: {
      async put(key, body, opts) {
        if (opts?.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) {
          return null;
        }
        objects.set(key, { bytes: new Uint8Array(body), options: opts, version: "new-thumb" });
        return { key, version: "new-thumb" };
      },
      async head(key) {
        if (key !== masterKey) return objects.get(key) ?? null;
        checks.push(key);
        if (options.onMasterCheck) return options.onMasterCheck(objects);
        return { key, version: "original" };
      },
      async delete(key) {
        objects.delete(key);
      },
    },
    R2_SIGNING_SECRET: SECRET,
    NEXT_PUBLIC_APP_URL: ORIGIN,
  };
  const r2 = loadTsModule("src/lib/r2.ts", {
    "@opennextjs/cloudflare": { getCloudflareContext: () => ({ env }) },
    "./storage/media": media,
  });

  const rows = options.missing
    ? []
    : [
        {
          id: VALID_UUID,
          status: options.status ?? "COMPLETED",
          masterImageUrl:
            options.masterImageUrl === undefined
              ? `${ORIGIN}/media/packs/user-a/${VALID_UUID}/master.png`
              : options.masterImageUrl,
        },
      ];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
  };

  const route = loadTsModule("src/app/api/packs/[id]/thumb/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": { and: (...a) => a, eq: (...a) => a },
    "@/lib/auth": {
      getServerSession: async () => (options.anonymous ? null : { user: { id: "user-a" } }),
    },
    "@/db": {
      getDb: () => db,
      stickerPacks: { id: "id", userId: "userId", status: "status", masterImageUrl: "masterImageUrl" },
    },
    "@/lib/r2": options.r2Unconfigured ? { ...r2, isR2Configured: () => false } : r2,
    "@/lib/storage/media": media,
    "@/lib/pack-request-id": { UUID_RE },
  });

  return { POST: route.POST, objects, r2, checks };
}

test("POST /api/packs/[id]/thumb validates auth, origin, ownership, WebP magic bytes, 256 KiB cap, and write-once R2 put", async () => {
  const ctx = { params: Promise.resolve({ id: VALID_UUID }) };
  const makeReq = (body, headers = {}) =>
    new Request(`${ORIGIN}/api/packs/${VALID_UUID}/thumb`, {
      method: "POST",
      headers: { "content-type": "image/webp", origin: ORIGIN, ...headers },
      body,
    });

  // 1. Anonymous rejected with 401
  const anon = createThumbRouteFixture({ anonymous: true });
  assert.equal((await anon.POST(makeReq(VALID_WEBP), ctx)).status, 401);

  // 2. Cross-origin rejected with 403
  const ok = createThumbRouteFixture();
  assert.equal((await ok.POST(makeReq(VALID_WEBP, { origin: "https://evil.invalid" }), ctx)).status, 403);

  // 3. Wrong Content-Type rejected with 415
  assert.equal((await ok.POST(makeReq(VALID_WEBP, { "content-type": "image/png" }), ctx)).status, 415);

  // 4. Invalid UUID or unowned pack returns 404
  assert.equal((await ok.POST(makeReq(VALID_WEBP), { params: Promise.resolve({ id: "not-a-uuid" }) })).status, 404);
  const missing = createThumbRouteFixture({ missing: true });
  assert.equal((await missing.POST(makeReq(VALID_WEBP), ctx)).status, 404);

  // 5. Non-completed pack returns 409
  const processing = createThumbRouteFixture({ status: "PROCESSING" });
  assert.equal((await processing.POST(makeReq(VALID_WEBP), ctx)).status, 409);

  // 6. R2 unconfigured returns 503
  const noR2 = createThumbRouteFixture({ r2Unconfigured: true });
  assert.equal((await noR2.POST(makeReq(VALID_WEBP), ctx)).status, 503);

  // 7. Oversized (> 256 KiB) rejected with 413 without writing
  const oversized = new Uint8Array(media.MAX_THUMB_BYTES + 1);
  oversized.set(VALID_WEBP, 0);
  assert.equal((await ok.POST(makeReq(oversized), ctx)).status, 413);
  assert.equal(ok.objects.size, 0);

  // 8. Spoofed non-WebP bytes (PNG magic bytes with image/webp header) rejected with 400
  assert.equal((await ok.POST(makeReq(VALID_PNG), ctx)).status, 400);
  assert.equal(ok.objects.size, 0);

  // 9. Empty payload rejected with 400
  assert.equal((await ok.POST(makeReq(new Uint8Array(0)), ctx)).status, 400);

  // 10. Valid WebP writes write-once with immutable Cache-Control -> 201 { ok: true, created: true }
  const first = await ok.POST(makeReq(VALID_WEBP), ctx);
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { ok: true, created: true });
  const thumbKey = media.packThumbKey("user-a", VALID_UUID);
  assert.equal(ok.objects.has(thumbKey), true);
  assert.equal(ok.objects.get(thumbKey).options.onlyIf.etagDoesNotMatch, "*");
  assert.equal(ok.objects.get(thumbKey).options.httpMetadata.contentType, "image/webp");
  assert.equal(ok.objects.get(thumbKey).options.httpMetadata.cacheControl, "private, max-age=3600, immutable");
  assert.deepEqual(ok.objects.get(thumbKey).bytes, VALID_WEBP);

  // 11. Second upload with different valid WebP bytes is idempotent no-op -> 200 { ok: true, created: false }
  const otherWebp = new Uint8Array(VALID_WEBP);
  otherWebp[otherWebp.length - 1] = 0x7f;
  const second = await ok.POST(makeReq(otherWebp), ctx);
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true, created: false });
  assert.deepEqual(ok.objects.get(thumbKey).bytes, VALID_WEBP, "Existing thumb must never be overwritten");
  assert.equal(ok.checks.length, 1, "Only a newly created thumbnail needs a master check");
});

test("thumbnail uploads reuse the stored pack key across UUID casing", async () => {
  const fixture = createThumbRouteFixture();
  const upload = (id) => fixture.POST(new Request(`${ORIGIN}/api/packs/${id}/thumb`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "image/webp" },
    body: VALID_WEBP,
  }), { params: Promise.resolve({ id }) });
  assert.equal((await upload(VALID_UUID.toUpperCase())).status, 201);
  assert.equal((await upload(VALID_UUID)).status, 200);
  assert.deepEqual([...fixture.objects.keys()], [media.packThumbKey("user-a", VALID_UUID)]);
  assert.equal(fixture.checks.length, 1);
});

test("thumbnail uploads roll back their own write if the master disappeared during upload", async () => {
  const key = media.packThumbKey("user-a", VALID_UUID);
  for (const mode of ["deleted", "unavailable", "recreated"]) {
    const fixture = createThumbRouteFixture({
      onMasterCheck(objects) {
        assert.equal(objects.get(key).version, "new-thumb");
        if (mode === "unavailable") throw new Error("Fixture HEAD failure");
        if (mode === "recreated") objects.set(key, { version: "other" });
        return null;
      },
    });
    const result = await fixture.POST(new Request(`${ORIGIN}/api/packs/${VALID_UUID}/thumb`, {
      method: "POST", headers: { "content-type": "image/webp", origin: ORIGIN }, body: VALID_WEBP,
    }), { params: Promise.resolve({ id: VALID_UUID }) });
    assert.equal(result.status, mode === "unavailable" ? 503 : 409);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(fixture.objects.get(key)?.version, mode === "recreated" ? "other" : undefined);
  }
});

test("a delayed background thumbnail does not outlive the master version that produced it", async () => {
  const master = `packs/user-a/${VALID_UUID}/master.png`;
  const thumb = media.packThumbKey("user-a", VALID_UUID);
  for (const mode of ["deleted", "replaced", "unchanged"]) {
    const objects = new Map();
    const tasks = [];
    const ready = Promise.withResolvers();
    const env = {
      R2_SIGNING_SECRET: SECRET, NEXT_PUBLIC_APP_URL: ORIGIN,
      STICKER_IMAGES: {
        async put(key, bytes) {
          const object = { key, version: "initial", bytes };
          objects.set(key, object);
          return object;
        },
        async head(key) { return objects.get(key) ?? null; },
        async delete(key) { objects.delete(key); },
      },
      IMAGES: { input: () => ({
        transform() { return this; },
        async output() {
          await ready.promise;
          return { response: () => new Response(VALID_WEBP) };
        },
      }) },
    };
    const r2 = loadTsModule("src/lib/r2.ts", {
      "@opennextjs/cloudflare": { getCloudflareContext: () => ({ env, ctx: { waitUntil: p => tasks.push(p) } }) },
      "./storage/media": media,
    });
    await r2.uploadBufferToR2({ key: master, body: VALID_PNG, contentType: "image/png" });
    assert.equal(tasks.length, 1);
    if (mode === "deleted") objects.delete(master);
    if (mode === "replaced") objects.set(master, { key: master, version: "changed" });
    ready.resolve();
    await Promise.all(tasks);
    assert.equal(objects.has(thumb), mode === "unchanged");
    assert.equal(objects.has(master), mode !== "deleted");
  }
});

test("DELETE /api/packs/[id] also deletes packs/{userId}/{packId}/thumb.webp cleanly", async () => {
  const deletedThumbs = [];
  const deletedMasters = [];
  const deletedAssets = [];
  const packId = VALID_UUID;
  const masterUrl = `${ORIGIN}/media/packs/user-a/${packId}/master.png`;

  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            { id: packId, status: "COMPLETED", masterImageUrl: masterUrl, referenceImages: [] },
          ],
        }),
      }),
    }),
    delete: () => ({
      where: () => ({
        returning: async () => [{ id: packId }],
      }),
    }),
  };

  const route = loadTsModule("src/app/api/packs/[id]/route.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "drizzle-orm": { and: (...a) => a, eq: (...a) => a, ne: (...a) => a, sql: (...a) => a },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "user-a" } }) },
    "@/lib/credits": { failPackAndRefundCredits: async () => ({ refunded: false, balance: 0 }) },
    "@/lib/pack-errors": packErrors,
    "@/lib/studio-request": { runWithWaitUntil: async (fn) => fn() },
    "@/lib/pack-request-id": { UUID_RE },
    "@/db": {
      getDb: () => db,
      stickerPacks: { id: "id", userId: "userId", status: "status", masterImageUrl: "masterImageUrl", referenceImages: "referenceImages" },
    },
    "@/lib/r2": {
      isR2Configured: () => true,
      isOwnedReferenceUrl: () => false,
      getObjectReadUrl: async (url) => `${url}?signature=ok`,
      deleteR2Object: async (url) => deletedMasters.push(url),
      deletePackStoreAssets: async (userId, id) => deletedAssets.push(`${userId}/${id}`),
      deletePackThumb: async (userId, id) => deletedThumbs.push(media.packThumbKey(userId, id)),
    },
  });

  const requestedId = packId.toUpperCase();
  const res = await route.DELETE(
    new Request(`${ORIGIN}/api/packs/${requestedId}`, { method: "DELETE" }),
    { params: Promise.resolve({ id: requestedId }) }
  );
  assert.equal(res.status, 200);
  assert.deepEqual(deletedMasters, [masterUrl]);
  assert.deepEqual(deletedAssets, [`user-a/${packId}`]);
  assert.deepEqual(deletedThumbs, [`packs/user-a/${packId}/thumb.webp`]);
});

test("r2.ts getPackThumbReadUrl derives signed thumb.webp URL without any R2 head/list ops and deletePackThumb deletes thumb key", async () => {
  let headCalls = 0;
  let listCalls = 0;
  const deletedKeys = [];
  const env = {
    STICKER_IMAGES: {
      async head() { headCalls++; return null; },
      async list() { listCalls++; return { objects: [], truncated: false }; },
      async delete(key) { deletedKeys.push(key); },
    },
    R2_SIGNING_SECRET: SECRET,
    NEXT_PUBLIC_APP_URL: ORIGIN,
  };
  const r2 = loadTsModule("src/lib/r2.ts", {
    "@opennextjs/cloudflare": { getCloudflareContext: () => ({ env }) },
    "./storage/media": media,
  });

  const masterUrl = `${ORIGIN}/media/packs/user-a/${VALID_UUID}/master.png`;
  const signedThumb = await r2.getPackThumbReadUrl(masterUrl);
  assert.ok(signedThumb);
  const parsed = new URL(signedThumb);
  assert.equal(parsed.pathname, `/media/packs/user-a/${VALID_UUID}/thumb.webp`);
  assert.equal(await media.verifyImageUrl(parsed, "GET", SECRET), true);
  assert.equal(headCalls, 0);
  assert.equal(listCalls, 0);

  // Non-master URL returns null safely
  assert.equal(await r2.getPackThumbReadUrl(`${ORIGIN}/media/refs/user-a/1234.png`), null);

  await r2.deletePackThumb("user-a", VALID_UUID);
  assert.deepEqual(deletedKeys, [`packs/user-a/${VALID_UUID}/thumb.webp`]);
});
