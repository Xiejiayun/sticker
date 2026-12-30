import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  MAX_THUMB_BYTES,
  PackMasterUnavailableError,
  detectImageMimeType,
  extensionForMime,
  imageUrl,
  mediaCacheControlForKey,
  objectKey,
  packThumbKey,
  packThumbKeyFromMasterUrl,
  signedImageUrl,
  ownedLookSheet,
  ownedReference,
  readLookSheetImage,
  readReferenceImage,
  readPackMasterImage,
  storeAssetKindForKey,
  validObjectKey,
  type StoreAssetKind,
} from "./storage/media";

interface CloudflareImagesTransformBuilder {
  transform(options: { width?: number; height?: number; fit?: "scale-down" | "contain" | "cover" | "crop" | "pad" }): CloudflareImagesTransformBuilder;
  output(options: { format: "image/webp" | "image/jpeg" | "image/png" | "image/avif"; quality?: number }): Promise<{ response(): Response }>;
}

interface CloudflareImagesBinding {
  input(stream: ReadableStream<Uint8Array>): CloudflareImagesTransformBuilder;
}

const PNG_TRANSCODE_THRESHOLD_BYTES = 512 * 1024;
const MASTER_MAX_DIMENSION = 2048;
const LOOK_SHEET_MAX_DIMENSION = 1024;
const STORE_ASSET_MAX_DIMENSION = 1536;
const THUMB_MAX_DIMENSION = 480;
const THUMB_WEBP_QUALITY = 78;

function storage() {
  const { env, ctx } = getCloudflareContext();
  const isDev = process.env.NODE_ENV === "development";
  const secret =
    env.R2_SIGNING_SECRET ||
    (isDev
      ? process.env.R2_SIGNING_SECRET || "local-dev-only-r2-signing-secret-0123456789abcdef"
      : "");
  const origin = isDev
    ? process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"
    : env.NEXT_PUBLIC_APP_URL;

  if (!env.STICKER_IMAGES || !secret || !origin) {
    throw new Error("R2 storage is not configured");
  }
  const images = (env as { IMAGES?: CloudflareImagesBinding }).IMAGES;
  return {
    bucket: env.STICKER_IMAGES,
    secret,
    origin,
    images,
    ctx,
    fallbackOrigin: isDev ? env.NEXT_PUBLIC_APP_URL : undefined,
  };
}

function bytesToReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function maybeTranscodePngToWebp(params: {
  images?: CloudflareImagesBinding;
  body: Uint8Array;
  contentType: string;
  maxDim: number;
}): Promise<{ body: Uint8Array; contentType: string; transcoded: boolean }> {
  const { images, body, contentType, maxDim } = params;
  if (!images || contentType !== "image/png" || body.byteLength <= PNG_TRANSCODE_THRESHOLD_BYTES) {
    return { body, contentType, transcoded: false };
  }
  try {
    const transformed = await images
      .input(bytesToReadableStream(body))
      .transform({ width: maxDim, fit: "scale-down" })
      .output({ format: "image/webp", quality: 88 });
    const res = transformed.response();
    if (!res.ok) {
      return { body, contentType, transcoded: false };
    }
    const nextBytes = new Uint8Array(await res.arrayBuffer());
    if (nextBytes.byteLength === 0 || nextBytes.byteLength >= body.byteLength) {
      return { body, contentType, transcoded: false };
    }
    return { body: nextBytes, contentType: "image/webp", transcoded: true };
  } catch (err) {
    console.warn("[r2] Optional IMAGES transcoding failed, keeping original PNG:", err);
    return { body, contentType, transcoded: false };
  }
}

async function checkPackMaster(bucket: R2Bucket, master: { key: string; version?: string }) {
  const current = await bucket.head(master.key);
  if (!current || (master.version !== undefined && current.version !== master.version)) {
    throw new PackMasterUnavailableError();
  }
}

async function discardUnconfirmedImage(bucket: R2Bucket, key: string, version?: string) {
  // The pack's deletion may already be complete, leaving no later sweep.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // A write-once thumbnail uses a shared key, unlike a request-specific store asset.
      if (version !== undefined && (await bucket.head(key))?.version !== version) return;
      await bucket.delete(key);
      return;
    } catch (err) {
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 150));
      else console.error("[r2] Could not remove unconfirmed pack image:", err);
    }
  }
}

async function putPackThumbnail(
  bucket: R2Bucket, key: string, body: Uint8Array, master: { key: string; version?: string }
): Promise<boolean> {
  const stored = await bucket.put(key, body, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "image/webp", cacheControl: mediaCacheControlForKey(key) },
  });
  if (!stored) return false;
  try {
    await checkPackMaster(bucket, master);
    return true;
  } catch (err) {
    await discardUnconfirmedImage(bucket, key, stored.version);
    throw err;
  }
}

async function maybeGeneratePackThumb(params: {
  images?: CloudflareImagesBinding;
  bucket: R2Bucket;
  master: Pick<R2Object, "key" | "version">;
  body: Uint8Array;
  contentType: string;
}): Promise<void> {
  const { images, bucket, master, body, contentType } = params;
  if (!images || contentType === "image/svg+xml" || body.byteLength === 0) {
    return;
  }
  const match = master.key.match(/^packs\/([A-Za-z0-9_-]+)\/([a-f0-9-]+)\/master\.(png|webp|jpg)$/);
  if (!match) return;
  try {
    const transformed = await images
      .input(bytesToReadableStream(body))
      .transform({ width: THUMB_MAX_DIMENSION, height: THUMB_MAX_DIMENSION, fit: "scale-down" })
      .output({ format: "image/webp", quality: THUMB_WEBP_QUALITY });
    const res = transformed.response();
    if (!res.ok) return;
    const thumbBytes = new Uint8Array(await res.arrayBuffer());
    if (
      thumbBytes.byteLength === 0 ||
      thumbBytes.byteLength > MAX_THUMB_BYTES ||
      detectImageMimeType(thumbBytes) !== "image/webp"
    ) {
      return;
    }
    const thumbKey = packThumbKey(match[1], match[2]);
    await putPackThumbnail(bucket, thumbKey, thumbBytes, master);
  } catch (err) {
    console.warn("[r2] Optional IMAGES thumbnail generation failed:", err);
  }
}

export function getDevMediaStorage() {
  if (process.env.NODE_ENV !== "development") return null;
  try {
    return storage();
  } catch {
    return null;
  }
}

export function isR2Configured(): boolean {
  // Local Next development may not have a Worker context; uploads then return 503.
  try { storage(); return true; } catch { return false; }
}

export function buildObjectUrl(key: string): string {
  return imageUrl(key, storage().origin);
}

export function isOwnedReferenceUrl(url: string, userId: string): boolean {
  return ownedReference(url, userId, storage().origin);
}

export function isOwnedLookSheetUrl(url: string, userId: string): boolean {
  return ownedLookSheet(url, userId, storage().origin);
}

export async function referenceExists(urlOrKey: string): Promise<boolean> {
  const { bucket, origin } = storage();
  const key = validObjectKey(urlOrKey) ? urlOrKey : objectKey(urlOrKey, origin);
  return Boolean(key && await bucket.head(key));
}

export async function getReferenceImage(url: string, userId: string): Promise<Blob> {
  const { bucket, origin } = storage();
  return readReferenceImage(bucket, url, userId, origin);
}

export async function getLookSheetImage(url: string, userId: string): Promise<Blob> {
  const { bucket, origin } = storage();
  return readLookSheetImage(bucket, url, userId, origin);
}

export async function getPackMasterImage(url: string, userId: string) {
  const { bucket, origin } = storage();
  return readPackMasterImage(bucket, url, userId, origin);
}

// Include the object version even for legacy names that can be overwritten.
function storeAssetReadUrl(url: string, version: string, secret: string, expiresIn?: number) {
  const read = new URL(url);
  read.searchParams.set("v", version);
  return signedImageUrl({ url: read.href, secret, method: "GET", expiresIn });
}

async function* storeAssetEntries(bucket: R2Bucket, prefix: string) {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const obj of page.objects) {
      const kind = storeAssetKindForKey(obj.key);
      if (kind) yield { kind, obj };
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

// A newer asset of the same kind cannot confirm this particular charge.
export async function getStoreAssetReadUrl(
  userId: string, packId: string, kind: StoreAssetKind, clientRequestId: string
) {
  const { bucket, origin, secret } = storage();
  const prefix = `packs/${userId}/${packId}/assets/${kind}-${clientRequestId}.`;
  for await (const { obj } of storeAssetEntries(bucket, prefix)) {
    if (obj.key.startsWith(prefix)) {
      return storeAssetReadUrl(imageUrl(obj.key, origin), obj.version, secret);
    }
  }
  return null;
}

export async function listPackStoreAssets(
  userId: string,
  packId: string,
  expiresIn = 3600
): Promise<Partial<Record<StoreAssetKind, string>>> {
  const { bucket, origin, secret } = storage();
  const prefix = `packs/${userId}/${packId}/assets/`;
  // Stale formats can survive a failed cleanup. R2 lists by key, not upload time.
  const latest = new Map<StoreAssetKind, R2Object>();
  for await (const { kind, obj } of storeAssetEntries(bucket, prefix)) {
    const previous = latest.get(kind);
    if (!previous || obj.uploaded > previous.uploaded ||
      (obj.uploaded.getTime() === previous.uploaded.getTime() && obj.key > previous.key)) {
      latest.set(kind, obj);
    }
  }

  const assets: Partial<Record<StoreAssetKind, string>> = {};
  await Promise.all(Array.from(latest, async ([kind, obj]) => {
    const url = imageUrl(obj.key, origin);
    assets[kind] = await storeAssetReadUrl(url, obj.version, secret, expiresIn);
  }));
  return assets;
}

// Capture cleanup candidates before generation. A later list could include
// another tab's overlapping upload, even if that request started after this one.
export async function listPriorStoreAssetKeys(userId: string, packId: string, kind: StoreAssetKind) {
  const { bucket } = storage();
  const keys: string[] = [];
  try {
    for await (const entry of storeAssetEntries(bucket, `packs/${userId}/${packId}/assets/${kind}`)) {
      if (entry.kind === kind) keys.push(entry.obj.key);
    }
  } catch (err) {
    console.warn("[r2] Cannot list previous store assets, skipping cleanup:", err);
    return [];
  }
  return keys;
}

export async function uploadPackStoreAsset(params: {
  userId: string;
  packId: string;
  master: Pick<R2Object, "key" | "version">;
  kind: StoreAssetKind;
  clientRequestId: string;
  previousKeys: readonly string[];
  body: Uint8Array;
  contentType: string;
}): Promise<{ url: string; readUrl: string }> {
  const { bucket, origin, secret, images } = storage();
  const prepared = await maybeTranscodePngToWebp({
    images,
    body: params.body,
    contentType: params.contentType,
    maxDim: STORE_ASSET_MAX_DIMENSION,
  });
  const ext = extensionForMime(prepared.contentType);
  const prefix = `packs/${params.userId}/${params.packId}/assets/`;
  const key = `${prefix}${params.kind}-${params.clientRequestId}.${ext}`;
  const url = imageUrl(key, origin);
  const stored = await bucket.put(key, prepared.body, {
    httpMetadata: {
      contentType: prepared.contentType,
      cacheControl: mediaCacheControlForKey(key),
    },
  });
  let readUrl: string;
  try {
    readUrl = await storeAssetReadUrl(url, stored.version, secret);
    // Deletion removes the master before listing assets. Checking after PUT
    // catches late renders even when the deletion already finished its list.
    await checkPackMaster(bucket, params.master);
  } catch (err) {
    await discardUnconfirmedImage(bucket, key);
    throw err;
  }
  // Never delete a previous result until its replacement is stored and readable.
  try {
    const staleKeys = params.previousKeys.filter((k) =>
      k !== key && k.startsWith(prefix) && storeAssetKindForKey(k) === params.kind
    );
    if (staleKeys.length > 0) {
      await bucket.delete(staleKeys);
    }
  } catch (cleanupErr) {
    console.warn(`[r2] Best-effort stale store asset cleanup failed for ${key}:`, cleanupErr);
  }
  return { url, readUrl };
}

export async function deletePackStoreAssets(userId: string, packId: string): Promise<void> {
  const { bucket } = storage();
  const prefix = `packs/${userId}/${packId}/assets/`;
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((o) => o.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

export async function uploadPackThumb(params: {
  userId: string;
  packId: string;
  masterImageUrl: string;
  body: Uint8Array;
}): Promise<{ created: boolean; key: string; url: string }> {
  const { bucket, origin, fallbackOrigin } = storage();
  if (params.body.byteLength === 0 || params.body.byteLength > MAX_THUMB_BYTES) {
    throw new Error("Invalid thumbnail size");
  }
  if (detectImageMimeType(params.body) !== "image/webp") {
    throw new Error("Thumbnail must be a valid WebP image");
  }
  const key = packThumbKey(params.userId, params.packId);
  const masterKey = objectKey(params.masterImageUrl, origin) ??
    (fallbackOrigin ? objectKey(params.masterImageUrl, fallbackOrigin) : null);
  if (!masterKey || packThumbKeyFromMasterUrl(params.masterImageUrl) !== key) {
    throw new PackMasterUnavailableError();
  }
  return {
    created: await putPackThumbnail(bucket, key, params.body, { key: masterKey }),
    key,
    url: imageUrl(key, origin),
  };
}

export async function deletePackThumb(userId: string, packId: string): Promise<void> {
  const { bucket } = storage();
  await bucket.delete(packThumbKey(userId, packId));
}

export async function getPackThumbReadUrl(
  masterUrl: string,
  expiresIn = 3600
): Promise<string | null> {
  const thumbKey = packThumbKeyFromMasterUrl(masterUrl);
  if (!thumbKey) return null;
  const { origin, secret, fallbackOrigin } = storage();
  if (!objectKey(masterUrl, origin)) {
    const legacyKey =
      process.env.NODE_ENV === "development" && fallbackOrigin
        ? objectKey(masterUrl, fallbackOrigin)
        : null;
    if (!legacyKey) {
      throw new Error("Image URL does not belong to this storage service");
    }
  }
  const targetUrl = imageUrl(thumbKey, origin);
  return signedImageUrl({ url: targetUrl, secret, method: "GET", expiresIn });
}

export async function createPresignedUploadUrl(params: {
  key: string; contentType: string; fileSize: number;
}): Promise<{ uploadUrl: string; url: string }> {
  const { origin, secret } = storage();
  const url = imageUrl(params.key, origin);
  return {
    url,
    uploadUrl: await signedImageUrl({ url, secret, method: "PUT", expiresIn: 600, contentType: params.contentType, size: params.fileSize }),
  };
}

export async function uploadBufferToR2(params: {
  key: string; body: Uint8Array; contentType: string;
}): Promise<string> {
  const { bucket, origin, images, ctx } = storage();
  let targetKey = params.key;
  let body = params.body;
  let contentType = params.contentType;

  const isMaster = /\/master\.(png|webp|jpg|svg)$/.test(params.key);
  const isLookSheet = /^looks\/[A-Za-z0-9_-]+\/[a-f0-9-]+\/sheet\.(png|webp|jpg|svg)$/.test(params.key);
  if (isMaster || isLookSheet) {
    const prepared = await maybeTranscodePngToWebp({
      images,
      body,
      contentType,
      maxDim: isMaster ? MASTER_MAX_DIMENSION : LOOK_SHEET_MAX_DIMENSION,
    });
    if (prepared.transcoded) {
      body = prepared.body;
      contentType = prepared.contentType;
      targetKey = isMaster
        ? params.key.replace(/\/master\.png$/, "/master.webp")
        : params.key.replace(/\/sheet\.png$/, "/sheet.webp");
    }
  }

  const stored = await bucket.put(targetKey, body, {
    httpMetadata: {
      contentType,
      cacheControl: mediaCacheControlForKey(targetKey),
    },
  });

  if (isMaster && images && contentType !== "image/svg+xml" && body.byteLength > 0) {
    const thumbTask = maybeGeneratePackThumb({
      images,
      bucket,
      master: { key: targetKey, version: stored.version },
      body,
      contentType,
    });
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(thumbTask);
    } else {
      await thumbTask;
    }
  }
  return imageUrl(targetKey, origin);
}

export async function getObjectReadUrl(url: string, expiresIn = 3600): Promise<string> {
  const { origin, secret, fallbackOrigin } = storage();
  let targetUrl = url;
  if (!objectKey(url, origin)) {
    const legacyKey =
      process.env.NODE_ENV === "development" && fallbackOrigin
        ? objectKey(url, fallbackOrigin)
        : null;
    if (!legacyKey) throw new Error("Image URL does not belong to this storage service");
    targetUrl = imageUrl(legacyKey, origin);
  }
  return signedImageUrl({ url: targetUrl, secret, method: "GET", expiresIn });
}

export async function deleteR2Object(url: string): Promise<void> {
  const { bucket, origin, fallbackOrigin } = storage();
  const key =
    objectKey(url, origin) ??
    (process.env.NODE_ENV === "development" && fallbackOrigin
      ? objectKey(url, fallbackOrigin)
      : null);
  if (!key) throw new Error("Image URL does not belong to this storage service");
  await bucket.delete(key);
}
