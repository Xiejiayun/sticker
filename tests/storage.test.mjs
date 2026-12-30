import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as media from "../src/lib/storage/media.ts";
import { serveMedia } from "../cloudflare/media.js";

  const {
    buildReferenceKey,
    detectImageMimeType,
    extensionForMime,
    imageUrl,
    isImmutableObjectKey,
    mediaCacheControlForKey,
    objectKey,
    ownedPackMaster,
    ownedReference,
    packThumbKey,
    packThumbKeyFromMasterUrl,
    signedImageUrl,
    validObjectKey,
    verifyImageUrl,
    MAX_REFERENCE_BYTES,
    MAX_THUMB_BYTES,
  } = media;

const origin = "https://sticker.example.com";
const secret = "test-secret-only-not-for-production-123456789";
const key = "refs/user-a/12345678-1234-1234-1234-123456789abc.png";
const url = imageUrl(key, origin);

test("stored URLs are stable, and references are restricted to their owner", () => {
  assert.equal(objectKey(url, origin), key);
  assert.equal(ownedReference(url, "user-a", origin), true);
  for (const other of [url.replace("user-a", "user-b"), url.replace("sticker.example.com", "attacker.example"), "data:image/png;base64,abc", url+"?signature=temporary", url.replace("https://", "https://user:password@")]) {
    assert.equal(ownedReference(other, "user-a", origin), false);
  }
});

test("detectImageMimeType sniffs PNG, WebP, and JPEG magic bytes accurately", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const unknown = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // GIF89a

  assert.equal(detectImageMimeType(png), "image/png");
  assert.equal(detectImageMimeType(webp), "image/webp");
  assert.equal(detectImageMimeType(jpeg), "image/jpeg");
  assert.equal(detectImageMimeType(unknown), null);
  assert.equal(detectImageMimeType(new Uint8Array([0xff, 0xd8])), null);
  assert.equal(detectImageMimeType(new Uint8Array([])), null);
});

test("buildReferenceKey, extensionForMime, validObjectKey and ownedPackMaster support SHA-256 refs and JPEG/WebP/PNG/SVG packs", () => {
  const sha = "a".repeat(64);
  const shaKey = buildReferenceKey("user-a", "image/webp", sha);
  assert.equal(shaKey, `refs/user-a/${sha}.webp`);
  assert.equal(validObjectKey(shaKey), true);
  assert.equal(ownedReference(imageUrl(shaKey, origin), "user-a", origin), true);

  // Invalid sha256 falls back to UUID
  const uuidKey = buildReferenceKey("user-a", "image/jpeg", "not-a-sha256");
  assert.match(uuidKey, /^refs\/user-a\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(validObjectKey(uuidKey), true);

  assert.equal(extensionForMime("image/jpeg"), "jpg");
  assert.equal(extensionForMime("image/webp"), "webp");
  assert.equal(extensionForMime("image/png"), "png");
  assert.equal(extensionForMime("image/svg+xml"), "svg");

  for (const ext of ["png", "webp", "jpg", "svg"]) {
    const masterKey = `packs/user-a/11111111-2222-4333-8444-555555555555/master.${ext}`;
    assert.equal(validObjectKey(masterKey), true, masterKey);
    assert.equal(ownedPackMaster(imageUrl(masterKey, origin), "user-a", origin), true, masterKey);
    assert.equal(mediaCacheControlForKey(masterKey), "private, max-age=3600, immutable");

    for (const kind of ["cover", "reward_guide", "reward_thanks"]) {
      const assetKey = `packs/user-a/11111111-2222-4333-8444-555555555555/assets/${kind}.${ext}`;
      assert.equal(validObjectKey(assetKey), true, assetKey);
      assert.equal(ownedPackMaster(imageUrl(assetKey, origin), "user-a", origin), false);
      assert.equal(mediaCacheControlForKey(assetKey), "private, max-age=60");
    }
  }
  assert.equal(mediaCacheControlForKey(shaKey), "private, max-age=3600, immutable");
  assert.equal(validObjectKey("packs/user-a/11111111-2222-4333-8444-555555555555/master.gif"), false);
  assert.equal(validObjectKey("packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover.gif"), false);

  // Immutable gallery thumbnail key validation & derivation
  const thumbKey = packThumbKey("user-a", "11111111-2222-4333-8444-555555555555");
  assert.equal(thumbKey, "packs/user-a/11111111-2222-4333-8444-555555555555/thumb.webp");
  assert.equal(validObjectKey(thumbKey), true);
  assert.equal(isImmutableObjectKey(thumbKey), true);
  assert.equal(mediaCacheControlForKey(thumbKey), "private, max-age=3600, immutable");
  assert.equal(ownedPackMaster(imageUrl(thumbKey, origin), "user-a", origin), false);
  assert.equal(validObjectKey("packs/user-a/11111111-2222-4333-8444-555555555555/thumb.png"), false);
  assert.equal(
    packThumbKeyFromMasterUrl(`${origin}/media/packs/user-a/11111111-2222-4333-8444-555555555555/master.png`),
    thumbKey
  );
  assert.equal(
    packThumbKeyFromMasterUrl(`${origin}/media/packs/user-a/11111111-2222-4333-8444-555555555555/master.webp`),
    thumbKey
  );
  assert.equal(packThumbKeyFromMasterUrl(`${origin}/media/refs/user-a/1234.png`), null);
  assert.equal(packThumbKeyFromMasterUrl(`${origin}/media/packs/user-a/11111111-2222-4333-8444-555555555555/master.png?sig=1`), null);
  assert.equal(MAX_THUMB_BYTES, 256 * 1024);
});

test("image permissions expire and bind the path, method, size and MIME type", async () => {
  const signed = await signedImageUrl({ url, secret, method: "PUT", size: 3, contentType: "image/png", expiresIn: 600, now: 1_000_000 });
  assert.equal(await verifyImageUrl(new URL(signed), "PUT", secret, 1_000_000), true);
  assert.equal(await verifyImageUrl(new URL(signed), "GET", secret, 1_000_000), false);
  assert.equal(await verifyImageUrl(new URL(signed), "PUT", secret, 1_601_000), false);
  assert.equal(await verifyImageUrl(new URL(signed), "PUT", "different-test-key-with-32-characters", 1_000_000), false);
  for (const [field, value] of [["size","4"],["type","image/svg+xml"],["expires","2000"],["signature","invalid"]]) {
    const changed = new URL(signed); changed.searchParams.set(field,value);
    assert.equal(await verifyImageUrl(changed, "PUT", secret, 1_000_000), false);
  }
  const changedPath = new URL(signed); changedPath.pathname = changedPath.pathname.replace("user-a","user-b");
  assert.equal(await verifyImageUrl(changedPath, "PUT", secret, 1_000_000), false);

  // PUT upload TTL ceiling stays strictly at 600s
  const oversizedPut = await signedImageUrl({ url, secret, method: "PUT", size: 3, contentType: "image/png", expiresIn: 601, now: 1_000_000 });
  assert.equal(await verifyImageUrl(new URL(oversizedPut), "PUT", secret, 1_000_000), false);
});

test("GET signedImageUrl quantizes default TTL to 1-hour clock buckets and verifies within 7200s ceiling", async () => {
  // Two timestamps in the same clock hour yield the exact same URL & signature
  const exactHourMs = Math.floor(1_700_000_000 / 3600) * 3600 * 1000;
  const early = await signedImageUrl({ url, secret, method: "GET", now: exactHourMs + 5_000 });
  const late = await signedImageUrl({ url, secret, method: "GET", now: exactHourMs + 3_595_000 });
  assert.equal(early, late);

  const expectedExpires = Math.floor(exactHourMs / 1000) + 7200;
  assert.equal(new URL(early).searchParams.get("expires"), String(expectedExpires));

  // Valid at the very start of the hour (7200s remaining) and near the end of the next hour
  assert.equal(await verifyImageUrl(new URL(early), "GET", secret, exactHourMs), true);
  assert.equal(await verifyImageUrl(new URL(early), "GET", secret, exactHourMs + 7_199_000), true);
  // Expired once expires <= nowSeconds
  assert.equal(await verifyImageUrl(new URL(early), "GET", secret, exactHourMs + 7_200_000), false);

  // Next clock hour moves to the next bucket
  const nextHour = await signedImageUrl({ url, secret, method: "GET", now: exactHourMs + 3_600_000 });
  assert.notEqual(early, nextHour);
  assert.equal(new URL(nextHour).searchParams.get("expires"), String(expectedExpires + 3600));

  // Non-default short TTL uses exact nowSeconds + expiresIn
  const shortSigned = await signedImageUrl({ url, secret, method: "GET", expiresIn: 120, now: exactHourMs + 10_000 });
  assert.equal(new URL(shortSigned).searchParams.get("expires"), String(Math.floor(exactHourMs / 1000) + 130));
  assert.equal(await verifyImageUrl(new URL(shortSigned), "GET", secret, exactHourMs + 10_000), true);
  assert.equal(await verifyImageUrl(new URL(shortSigned), "GET", secret, exactHourMs + 131_000), false);

  // Exceeding 7200s ceiling is rejected for GET
  const tooLong = await signedImageUrl({ url, secret, method: "GET", expiresIn: 7201, now: exactHourMs });
  assert.equal(await verifyImageUrl(new URL(tooLong), "GET", secret, exactHourMs), false);
});

function etagMatchesHeader(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const normalized = etag.replace(/^W\//, "");
  return ifNoneMatch.split(",").some((part) => {
    const trimmed = part.trim();
    return trimmed === "*" || trimmed.replace(/^W\//, "") === normalized;
  });
}

function fixture() {
  const objects = new Map();
  const env = { R2_SIGNING_SECRET: secret, STICKER_IMAGES: {
    async put(key, body, options) {
      assert.equal(options.onlyIf.etagDoesNotMatch, "*");
      if (objects.has(key)) return null;
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      objects.set(key,{bytes,metadata:options.httpMetadata,etag:'"test-etag"'});
      return { key };
    },
    async get(key, options) {
      const stored = objects.get(key); if (!stored) return null;
      const onlyIf = options?.onlyIf;
      const ifNoneMatch = onlyIf instanceof Headers ? onlyIf.get("if-none-match") : onlyIf?.etagDoesNotMatch;
      const base = {
        size: stored.bytes.length,
        httpEtag: stored.etag,
        writeHttpMetadata(headers) { headers.set("Content-Type", stored.metadata.contentType); },
      };
      if (ifNoneMatch && etagMatchesHeader(ifNoneMatch, stored.etag)) {
        // Cloudflare R2 returns R2Object without .body when conditional get preconditions fail
        return base;
      }
      return { ...base, body: stored.bytes };
    },
    async head(key) {
      const stored = objects.get(key); if (!stored) return null;
      return {
        size: stored.bytes.length,
        httpEtag: stored.etag,
        writeHttpMetadata(headers) { headers.set("Content-Type", stored.metadata.contentType); },
      };
    },
  }};
  return { env, objects };
}

const PNG_SAMPLE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test("private uploads stream to R2, cannot be replayed, and reads require authorization", async () => {
  const { env, objects } = fixture();
  assert.equal((await serveMedia(new Request(url),env)).status,403);
  const uploadUrl = await signedImageUrl({url,secret,method:"PUT",size:PNG_SAMPLE.byteLength,contentType:"image/png",expiresIn:600});
  const upload = () => new Request(uploadUrl,{method:"PUT",headers:{"Content-Type":"image/png","Content-Length":String(PNG_SAMPLE.byteLength)},body:PNG_SAMPLE});
  assert.equal((await serveMedia(upload(),env)).status,201);
  assert.equal(objects.size,1);
  assert.equal(objects.get(key).metadata.cacheControl, "private, max-age=3600, immutable");
  assert.equal((await serveMedia(upload(),env)).status,409);
  assert.equal((await serveMedia(new Request(url),env)).status,403);
  const readUrl = await signedImageUrl({url,secret,method:"GET"});
  const read = await serveMedia(new Request(readUrl),env);
  assert.equal(read.status,200);
  assert.deepEqual(new Uint8Array(await read.arrayBuffer()),PNG_SAMPLE);
  assert.equal(read.headers.get("Content-Type"),"image/png");
  assert.equal(read.headers.get("Cache-Control"),"private, max-age=3600, immutable");
  assert.equal((await serveMedia(new Request(readUrl,{method:"HEAD"}),env)).status,200);
});

test("wrong upload type, wrong length, bad magic bytes, oversize and missing storage fail without writing", async () => {
  const { env, objects } = fixture();
  const uploadUrl = await signedImageUrl({url,secret,method:"PUT",size:3,contentType:"image/png",expiresIn:600});
  for (const headers of [{"Content-Type":"image/jpeg","Content-Length":"3"},{"Content-Type":"image/png","Content-Length":"2"}]) {
    assert.equal((await serveMedia(new Request(uploadUrl,{method:"PUT",headers,body:"abc"}),env)).status,400);
  }
  // Fake non-PNG bytes claiming image/png must be rejected before R2 write
  assert.equal(
    (await serveMedia(new Request(uploadUrl,{method:"PUT",headers:{"Content-Type":"image/png","Content-Length":"3"},body:"abc"}),env)).status,
    400
  );
  const large = await signedImageUrl({url,secret,method:"PUT",size:MAX_REFERENCE_BYTES+1,contentType:"image/png",expiresIn:600});
  assert.equal((await serveMedia(new Request(large,{method:"PUT",body:"abc"}),env)).status,400);
  assert.equal((await serveMedia(new Request(url),{})).status,503);
  assert.equal(objects.size,0);
});

test("GET uses single conditional R2 get for 304/200 without double-read and applies key-based Cache-Control", async () => {
  const { env, objects } = fixture();
  const uploadUrl = await signedImageUrl({ url, secret, method: "PUT", size: PNG_SAMPLE.byteLength, contentType: "image/png", expiresIn: 600 });
  const uploadRes = await serveMedia(
    new Request(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png", "Content-Length": String(PNG_SAMPLE.byteLength) },
      body: PNG_SAMPLE,
    }),
    env
  );
  assert.equal(uploadRes.status, 201);

  // Seed a mutable store asset and an immutable master image directly in fixture R2
  const masterKey = "packs/user-a/11111111-2222-4333-8444-555555555555/master.webp";
  const assetKey = "packs/user-a/11111111-2222-4333-8444-555555555555/assets/cover.webp";
  objects.set(masterKey, { bytes: new Uint8Array([4, 5, 6]), metadata: { contentType: "image/webp" }, etag: '"master-etag"' });
  objects.set(assetKey, { bytes: new Uint8Array([7, 8, 9]), metadata: { contentType: "image/webp" }, etag: '"asset-etag"' });

  let getCalls = 0;
  let headCalls = 0;
  const rawGet = env.STICKER_IMAGES.get.bind(env.STICKER_IMAGES);
  const rawHead = env.STICKER_IMAGES.head.bind(env.STICKER_IMAGES);
  env.STICKER_IMAGES.head = async (k) => { headCalls++; return rawHead(k); };
  env.STICKER_IMAGES.get = async (k, opts) => { getCalls++; return rawGet(k, opts); };

  const readUrl = await signedImageUrl({ url, secret, method: "GET" });
  const notModified = await serveMedia(new Request(readUrl, { headers: { "If-None-Match": '"test-etag"' } }), env);
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get("ETag"), '"test-etag"');
  assert.equal(notModified.headers.get("Cache-Control"), "private, max-age=3600, immutable");
  assert.equal(notModified.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(await notModified.text(), "");
  assert.equal(headCalls, 0);
  assert.equal(getCalls, 1);

  const stale = await serveMedia(new Request(readUrl, { headers: { "If-None-Match": '"other-etag"' } }), env);
  assert.equal(stale.status, 200);
  assert.deepEqual(new Uint8Array(await stale.arrayBuffer()), PNG_SAMPLE);
  assert.equal(headCalls, 0);
  assert.equal(getCalls, 2);

  // Master is immutable; store asset remains private, max-age=60
  const masterReadUrl = await signedImageUrl({ url: imageUrl(masterKey, origin), secret, method: "GET" });
  const masterRes = await serveMedia(new Request(masterReadUrl), env);
  assert.equal(masterRes.status, 200);
  assert.equal(masterRes.headers.get("Cache-Control"), "private, max-age=3600, immutable");

  const assetReadUrl = await signedImageUrl({ url: imageUrl(assetKey, origin), secret, method: "GET" });
  const assetRes = await serveMedia(new Request(assetReadUrl), env);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("Cache-Control"), "private, max-age=60");
});

function loadR2Module(env) {
  const source = fs.readFileSync(new URL("../src/lib/r2.ts", import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(
    (id) => {
      if (id === "@opennextjs/cloudflare") return { getCloudflareContext: () => ({ env }) };
      if (id === "./storage/media") return media;
      throw new Error(`Unexpected r2 dependency: ${id}`);
    },
    mod,
    mod.exports
  );
  return mod.exports;
}

test("store listings prefer the latest upload across formats, names and pages after cleanup failed", async () => {
  const packId = "11111111-2222-4333-8444-555555555555";
  const prefix = `packs/user-a/${packId}/assets/`;
  const object = (name, time) => ({ key: prefix + name, version: name, uploaded: new Date(time) });
  const requestId = "a0e51cf8-c260-43f0-9fd5-f937bac23766";
  const latest = object(`icon-${requestId}.webp`, 3000);
  const pages = [
    [object("cover.png", 2000), object("cover.webp", 1000), object("icon.webp", 1000), object("banner.jpg", 4000)],
    [latest, object("banner.png", 4000), object("icon-bad.svg", 5000)],
  ];
  const env = {
    R2_SIGNING_SECRET: secret, NEXT_PUBLIC_APP_URL: origin,
    STICKER_IMAGES: {
      async list(options) {
        assert.equal(options.prefix, prefix);
        if (!options.cursor) return { objects: pages[0], truncated: true, cursor: "page2" };
        assert.equal(options.cursor, "page2");
        return { objects: pages[1], truncated: false };
      },
    },
  };
  const r2 = loadR2Module(env);
  const list = () => r2.listPackStoreAssets("user-a", packId);
  const assets = await list();
  assert.equal(new URL(assets.cover).pathname, `/media/${prefix}cover.png`);
  assert.equal(new URL(assets.icon).pathname, `/media/${latest.key}`);
  assert.equal(await verifyImageUrl(new URL(assets.icon), "GET", secret), true);
  assert.equal(ownedPackMaster(imageUrl(latest.key, origin), "user-a", origin), false);
  for (const invalid of ["icon-bad.svg", `icon-${requestId}.gif`, `other-${requestId}.png`]) {
    assert.equal(validObjectKey(prefix + invalid), false);
  }
  pages.reverse();
  assert.equal(new URL((await list()).banner).pathname, new URL(assets.banner).pathname);
});

test("a store receipt signs only the exact request object across pages and formats", async () => {
  const packId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const prefix = `packs/user-a/${packId}/assets/icon-${requestId}.`;
  const r2 = loadR2Module({
    R2_SIGNING_SECRET: secret, NEXT_PUBLIC_APP_URL: origin,
    STICKER_IMAGES: {
      async list(options) {
        assert.equal(options.prefix, prefix);
        if (!options.cursor) return { objects: [{ key: prefix + "gif" }], truncated: true, cursor: "next" };
        return { objects: [{ key: prefix + "webp", version: "one" }], truncated: false };
      },
    },
  });
  const url = new URL(await r2.getStoreAssetReadUrl("user-a", packId, "icon", requestId));
  assert.equal(url.pathname, "/media/" + prefix + "webp");
  assert.equal(url.searchParams.get("v"), "one");
  assert.equal(await verifyImageUrl(url, "GET", secret), true);
});

test("a late store upload checks the original master after PUT and rolls back only its own object", async () => {
  const packId = "11111111-2222-4333-8444-555555555555";
  const prefix = `packs/user-a/${packId}/`;
  const masterKey = prefix + "master.png";
  const old = prefix + "assets/cover.png";
  for (const failure of ["deleted", "replaced", "unavailable"]) {
    const objects = new Set([old]);
    const events = [];
    let removals = 0;
    const r2 = loadR2Module({
      R2_SIGNING_SECRET: secret, NEXT_PUBLIC_APP_URL: origin,
      STICKER_IMAGES: {
        async get(key) {
          assert.equal(key, masterKey);
          return { key, version: "original", httpMetadata: { contentType: "image/png" }, size: 1,
            blob: async () => new Blob([new Uint8Array([1])]) };
        },
        async put(key) {
          events.push("put");
          objects.add(key);
          return { key, version: "new" };
        },
        async head(key) {
          events.push("head");
          assert.equal(key, masterKey);
          if (failure === "unavailable") throw new Error("Fixture HEAD failure");
          return failure === "deleted" ? null : { key, version: "other" };
        },
        async delete(keys) {
          removals++;
          if (failure === "deleted" && removals === 1) throw new Error("Transient cleanup failure");
          for (const key of [keys].flat()) objects.delete(key);
        },
      },
    });
    const master = await r2.getPackMasterImage(imageUrl(masterKey, origin), "user-a");
    await assert.rejects(r2.uploadPackStoreAsset({
      userId: "user-a", packId, kind: "cover", master: master.source,
      clientRequestId: crypto.randomUUID(), previousKeys: [old],
      body: new Uint8Array([2]), contentType: "image/png",
    }), failure === "unavailable" ? /Fixture HEAD failure/ : /Missing master image/);
    assert.deepEqual(events, ["put", "head"]);
    assert.equal(removals, failure === "deleted" ? 2 : 1);
    assert.deepEqual([...objects], [old]);
  }
});

test("overlapping store generations keep their own images and only replace earlier files of that kind", async () => {
  const userId = "user-a";
  const packId = "11111111-2222-4333-8444-555555555555";
  const master = { key: `packs/${userId}/${packId}/master.png`, version: "original" };
  const prefix = `packs/${userId}/${packId}/assets/`;
  const old = prefix + "cover.png";
  const icon = prefix + "icon.png";
  const objects = new Map();
  const r2 = loadR2Module({
    R2_SIGNING_SECRET: secret, NEXT_PUBLIC_APP_URL: origin,
    STICKER_IMAGES: {
      async head(key) { return key === master.key ? master : null; },
      async put(key, bytes) {
        objects.set(key, bytes[0]);
        return { key, version: String(bytes[0]) };
      },
      async list({ prefix }) {
        const keys = Array.from(objects.keys()).filter((key) => key.startsWith(prefix));
        return { objects: keys.map((key) => ({ key })), truncated: false };
      },
      async delete(keys) {
        for (const key of keys) objects.delete(key);
      },
    },
  });
  for (const format of ["image/png", "image/webp"]) {
    objects.clear();
    objects.set(old, 0);
    objects.set(icon, 9);
    const previousKeys = await r2.listPriorStoreAssetKeys(userId, packId, "cover");
    assert.deepEqual(previousKeys, [old]);
    const upload = (byte, contentType) => r2.uploadPackStoreAsset({
      userId, packId, master, kind: "cover", clientRequestId: crypto.randomUUID(), previousKeys,
      body: new Uint8Array([byte]), contentType,
    });
    // The slower provider returns after the first generation has already completed.
    const a = await upload(1, "image/png");
    const b = await upload(2, format);
    assert.notEqual(a.url, b.url);
    assert.equal(objects.get(objectKey(a.url, origin)), 1);
    assert.equal(objects.get(objectKey(b.url, origin)), 2);
    assert.equal(objects.has(old), false);
    assert.equal(objects.get(icon), 9);
    assert.equal(objects.size, 3);
    const newer = await r2.listPriorStoreAssetKeys(userId, packId, "cover");
    assert.deepEqual(newer, [objectKey(a.url, origin), objectKey(b.url, origin)]);
  }
});

test("regenerated store assets replace cached previews and exports even in the same signing hour", async (t) => {
  t.mock.method(Date, "now", () => Date.UTC(2026, 11, 30, 10, 5));
  const packId = "11111111-2222-4333-8444-555555555555";
  const master = { key: `packs/user-a/${packId}/master.png`, version: "original" };
  let stored;
  const r2 = loadR2Module({
    R2_SIGNING_SECRET: secret,
    NEXT_PUBLIC_APP_URL: origin,
    STICKER_IMAGES: {
      async head(key) { return key === master.key ? master : null; },
      async put(key, body) {
        stored = { key, version: `version-${body[0]}` };
        return stored;
      },
      async list({ prefix }) {
        assert.ok(stored.key.startsWith(prefix));
        return { objects: [stored], truncated: false };
      },
    },
  });

  for (const kind of ["cover", "icon", "banner", "reward_guide", "reward_thanks"]) {
    const clientRequestId = crypto.randomUUID();
    const upload = (byte) => r2.uploadPackStoreAsset({
      userId: "user-a", packId, master, kind, clientRequestId, previousKeys: [],
      body: new Uint8Array([byte]), contentType: "image/png",
    });
    const list = async () => (await r2.listPackStoreAssets("user-a", packId))[kind];
    const first = await upload(1);
    assert.equal(await list(), first.readUrl);
    const second = await upload(2);
    assert.equal(second.url, first.url, "the same request has a stable canonical storage key");
    assert.notEqual(second.readUrl, first.readUrl, `${kind} must invalidate the image cache`);
    assert.equal(await list(), second.readUrl);
    assert.equal(await verifyImageUrl(new URL(second.readUrl), "GET", secret), true);
  }
});

test("r2.ts sets immutable cacheControl on masters, max-age=60 on assets, handles JPEG, and safely uses optional env.IMAGES", async () => {
  const puts = [];
  const listed = [];
  const bucket = {
    async put(key, body, options) {
      puts.push({ key, body, options });
      return { key, version: "original" };
    },
    async list({ prefix }) {
      return { objects: listed.filter((o) => o.key.startsWith(prefix)), truncated: false };
    },
    async delete() {},
    async head(k) {
      return puts.some((p) => p.key === k) ? { key: k, version: "original" } : null;
    },
  };

  // 1. Without env.IMAGES: zero-cost no-op, proper cacheControl & JPEG extension
  const baseEnv = {
    STICKER_IMAGES: bucket,
    R2_SIGNING_SECRET: secret,
    NEXT_PUBLIC_APP_URL: origin,
  };
  const r2NoImages = loadR2Module(baseEnv);
  const largePng = new Uint8Array(600 * 1024);
  const masterKey = "packs/user-a/11111111-2222-4333-8444-555555555555/master.png";
  const masterUrl = await r2NoImages.uploadBufferToR2({ key: masterKey, body: largePng, contentType: "image/png" });
  assert.equal(masterUrl, `${origin}/media/${masterKey}`);
  assert.equal(puts[0].options.httpMetadata.cacheControl, "private, max-age=3600, immutable");
  assert.equal(puts[0].options.httpMetadata.contentType, "image/png");

  const jpegAsset = await r2NoImages.uploadPackStoreAsset({
    userId: "user-a",
    master: { key: masterKey, version: "original" },
    packId: "11111111-2222-4333-8444-555555555555",
    kind: "banner",
    clientRequestId: "22222222-2222-4333-8444-555555555555",
    previousKeys: [],
    body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    contentType: "image/jpeg",
  });
  assert.equal(jpegAsset.url, `${origin}/media/packs/user-a/11111111-2222-4333-8444-555555555555/assets/banner-22222222-2222-4333-8444-555555555555.jpg`);
  assert.equal(puts[1].options.httpMetadata.cacheControl, "private, max-age=60");
  assert.equal(puts[1].options.httpMetadata.contentType, "image/jpeg");

  // listPackStoreAssets lists cover/banner/icon as well as reward_guide & reward_thanks
  listed.push(
    { key: "packs/user-a/11111111-2222-4333-8444-555555555555/assets/banner.jpg" },
    { key: "packs/user-a/11111111-2222-4333-8444-555555555555/assets/reward_guide.png" },
    { key: "packs/user-a/11111111-2222-4333-8444-555555555555/assets/reward_thanks.webp" },
    { key: "packs/user-a/11111111-2222-4333-8444-555555555555/assets/ignored.png" }
  );
  const storeAssets = await r2NoImages.listPackStoreAssets("user-a", "11111111-2222-4333-8444-555555555555");
  assert.match(storeAssets.banner, /\/assets\/banner\.jpg\?/);
  assert.match(storeAssets.reward_guide, /\/assets\/reward_guide\.png\?/);
  assert.match(storeAssets.reward_thanks, /\/assets\/reward_thanks\.webp\?/);
  assert.equal("ignored" in storeAssets, false);

  // referenceExists accepts both raw key and full URL; buildObjectUrl builds full URL
  assert.equal(r2NoImages.buildObjectUrl(masterKey), masterUrl);
  assert.equal(await r2NoImages.referenceExists(masterKey), true);
  assert.equal(await r2NoImages.referenceExists(masterUrl), true);

  // 2. With env.IMAGES present: >512KiB PNG master transcodes to WebP (.webp key & contentType)
  //    and automatically writes write-once 480x480 thumb.webp alongside it
  const webpOut = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const transformOpts = [];
  const outputOpts = [];
  const r2WithImages = loadR2Module({
    ...baseEnv,
    IMAGES: {
      input() {
        return {
          transform(opts) {
            transformOpts.push(opts);
            assert.equal(opts.fit, "scale-down");
            return this;
          },
          async output(opts) {
            outputOpts.push(opts);
            assert.equal(opts.format, "image/webp");
            return { response: () => new Response(webpOut, { status: 200 }) };
          },
        };
      },
    },
  });

  const transcodedUrl = await r2WithImages.uploadBufferToR2({ key: masterKey, body: largePng, contentType: "image/png" });
  assert.equal(transformOpts.length, 2);
  assert.equal(transformOpts[0].width, 2048);
  assert.equal(outputOpts[0].quality, 88);
  assert.equal(transformOpts[1].width, 480);
  assert.equal(transformOpts[1].height, 480);
  assert.equal(outputOpts[1].quality, 78);
  assert.equal(transcodedUrl, `${origin}/media/packs/user-a/11111111-2222-4333-8444-555555555555/master.webp`);
  assert.equal(puts[2].key, "packs/user-a/11111111-2222-4333-8444-555555555555/master.webp");
  assert.equal(puts[2].options.httpMetadata.contentType, "image/webp");
  assert.equal(puts[2].options.httpMetadata.cacheControl, "private, max-age=3600, immutable");
  assert.deepEqual(puts[2].body, webpOut);
  assert.equal(puts[3].key, "packs/user-a/11111111-2222-4333-8444-555555555555/thumb.webp");
  assert.equal(puts[3].options.onlyIf.etagDoesNotMatch, "*");
  assert.equal(puts[3].options.httpMetadata.contentType, "image/webp");
  assert.equal(puts[3].options.httpMetadata.cacheControl, "private, max-age=3600, immutable");
  assert.deepEqual(puts[3].body, webpOut);

  // 3. When env.IMAGES throws, falls back cleanly to original PNG bytes without failing upload
  const r2FailingImages = loadR2Module({
    ...baseEnv,
    IMAGES: {
      input() {
        return {
          transform() { return this; },
          async output() { throw new Error("IMAGES binding error"); },
        };
      },
    },
  });
  const fallbackUrl = await r2FailingImages.uploadBufferToR2({ key: masterKey, body: largePng, contentType: "image/png" });
  assert.equal(fallbackUrl, `${origin}/media/${masterKey}`);
  assert.equal(puts[4].key, masterKey);
  assert.equal(puts[4].options.httpMetadata.contentType, "image/png");
  assert.equal(puts[4].body.byteLength, largePng.byteLength);
});
