export const MEDIA_PREFIX = "/media/";
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const MAX_MASTER_BYTES = 25 * 1024 * 1024;
export const MAX_THUMB_BYTES = 256 * 1024;
export const REFERENCE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MASTER_TYPES = ["image/png", "image/webp", "image/jpeg", "image/svg+xml"];
export const DEFAULT_READ_URL_TTL_SECONDS = 3600;
export const MAX_READ_URL_TTL_SECONDS = 7200;
export const MAX_UPLOAD_URL_TTL_SECONDS = 600;

export type StoreAssetKind = "cover" | "banner" | "icon" | "reward_guide" | "reward_thanks";
export type DetectedImageMimeType = "image/png" | "image/webp" | "image/jpeg";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const REF_ID_RE = "(?:[0-9a-f]{64}|[a-f0-9-]+)";
const PACK_USER_ID_RE = /^[A-Za-z0-9_-]+$/;
const PACK_ID_RE = /^[a-f0-9-]+$/;
const PACK_MASTER_KEY_RE = /^packs\/([A-Za-z0-9_-]+)\/([a-f0-9-]+)\/master\.(png|webp|jpg|svg)$/;
const LOOK_SHEET_KEY_RE = /^looks\/([A-Za-z0-9_-]+)\/([a-f0-9-]+)\/sheet\.(png|webp|jpg|svg)$/;
// Accept existing names and request-specific objects during a rolling upgrade.
const STORE_ASSET_KEY_RE = /^packs\/[A-Za-z0-9_-]+\/[a-f0-9-]+\/assets\/(cover|banner|icon|reward_guide|reward_thanks)(?:-[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})?\.(?:png|webp|jpg|svg)$/;
const IMMUTABLE_KEY_RE = new RegExp(
  `^(refs\\/[A-Za-z0-9_-]+\\/${REF_ID_RE}\\.(jpg|png|webp)|looks\\/[A-Za-z0-9_-]+\\/[a-f0-9-]+\\/sheet\\.(png|webp|jpg|svg)|packs\\/[A-Za-z0-9_-]+\\/[a-f0-9-]+\\/(master\\.(png|webp|jpg|svg)|thumb\\.webp))$`
);

export function detectImageMimeType(bytes: Uint8Array): DetectedImageMimeType | null {
  if (bytes.byteLength >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return "image/png";
    }
  }
  if (bytes.byteLength >= 12) {
    // WebP: RIFF....WEBP
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
  }
  if (bytes.byteLength >= 3) {
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return "image/jpeg";
    }
  }
  return null;
}

export function extensionForMime(contentType: string): "png" | "webp" | "jpg" | "svg" {
  const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/svg+xml") return "svg";
  return "png";
}

export function buildReferenceKey(userId: string, contentType: string, sha256?: string): string {
  const ext = extensionForMime(contentType);
  const id = sha256 && SHA256_HEX_RE.test(sha256) ? sha256 : crypto.randomUUID();
  return `refs/${userId}/${id}.${ext}`;
}

export function packThumbKey(userId: string, packId: string): string {
  if (!PACK_USER_ID_RE.test(userId) || !PACK_ID_RE.test(packId)) {
    throw new Error("Invalid pack thumbnail key components");
  }
  return `packs/${userId}/${packId}/thumb.webp`;
}

export function packThumbKeyFromMasterUrl(masterUrl: string): string | null {
  try {
    const parsed = new URL(masterUrl);
    if (
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      !parsed.pathname.startsWith(MEDIA_PREFIX)
    ) {
      return null;
    }
    const key = parsed.pathname.slice(MEDIA_PREFIX.length);
    const match = key.match(PACK_MASTER_KEY_RE);
    if (!match) return null;
    return `packs/${match[1]}/${match[2]}/thumb.webp`;
  } catch {
    return null;
  }
}

export function isImmutableObjectKey(key: string): boolean {
  return IMMUTABLE_KEY_RE.test(key);
}

export function mediaCacheControlForKey(key: string): string {
  return isImmutableObjectKey(key) ? "private, max-age=3600, immutable" : "private, max-age=60";
}

export function storeAssetKindForKey(key: string): StoreAssetKind | null {
  const match = STORE_ASSET_KEY_RE.exec(key);
  return match ? match[1] as StoreAssetKind : null;
}

export function validObjectKey(key: string): boolean {
  return isImmutableObjectKey(key) || STORE_ASSET_KEY_RE.test(key);
}

export function imageUrl(key: string, origin: string): string {
  if (!validObjectKey(key)) throw new Error("Invalid image object key");
  return new URL(MEDIA_PREFIX + key, new URL(origin).origin).href;
}

export function objectKey(url: string, origin: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== new URL(origin).origin || parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.pathname.startsWith(MEDIA_PREFIX)) return null;
    const key = parsed.pathname.slice(MEDIA_PREFIX.length);
    return validObjectKey(key) ? key : null;
  } catch { return null; }
}

export function ownedReference(url: string, userId: string, origin: string): boolean {
  return objectKey(url, origin)?.startsWith(`refs/${userId}/`) ?? false;
}

export function ownedPackMaster(url: string, userId: string, origin: string): boolean {
  const key = objectKey(url, origin);
  return Boolean(key && key.startsWith(`packs/${userId}/`) && /\/master\.(png|webp|jpg|svg)$/.test(key));
}

export function ownedLookSheet(url: string, userId: string, origin: string): boolean {
  const key = objectKey(url, origin);
  if (!key) return false;
  const match = key.match(LOOK_SHEET_KEY_RE);
  return Boolean(match && match[1] === userId);
}

export function lookSheetKey(
  userId: string,
  lookId: string,
  ext: "png" | "webp" | "jpg" | "svg"
): string {
  if (!PACK_USER_ID_RE.test(userId) || !PACK_ID_RE.test(lookId)) {
    throw new Error("Invalid look sheet key components");
  }
  return `looks/${userId}/${lookId}/sheet.${ext}`;
}

export async function readReferenceImage(
  bucket: Pick<R2Bucket, "get">, url: string, userId: string, origin: string
): Promise<Blob> {
  const key = objectKey(url, origin);
  if (!key || !ownedReference(url, userId, origin)) throw new Error("Reference image does not belong to this user");
  // Same-zone fetch() can bypass this Worker and reach a nonexistent origin.
  // Read the private object through its binding, never through the public URL.
  const object = await bucket.get(key);
  if (!object) throw new Error("Reference image is no longer available");
  const contentType = object.httpMetadata?.contentType ?? "";
  if (object.size <= 0 || object.size > MAX_REFERENCE_BYTES || !REFERENCE_TYPES.includes(contentType)) {
    await object.body.cancel();
    throw new Error("Reference image has an unsupported type or size");
  }
  return (await object.blob()).slice(0, object.size, contentType);
}

export class PackMasterUnavailableError extends Error {
  constructor() {
    super("Missing master image");
  }
}

export async function readPackMasterImage(
  bucket: Pick<R2Bucket, "get">, url: string, userId: string, origin: string
) {
  const key = objectKey(url, origin);
  if (!key || !ownedPackMaster(url, userId, origin)) throw new Error("Pack master image does not belong to this user");
  const object = await bucket.get(key);
  if (!object) throw new PackMasterUnavailableError();
  const contentType = object.httpMetadata?.contentType ?? "";
  if (object.size <= 0 || object.size > MAX_MASTER_BYTES || !MASTER_TYPES.includes(contentType)) {
    await object.body.cancel();
    throw new Error("Pack master image has an unsupported type or size");
  }
  return {
    image: (await object.blob()).slice(0, object.size, contentType),
    source: { key, version: object.version },
  };
}

export async function readLookSheetImage(
  bucket: Pick<R2Bucket, "get">, url: string, userId: string, origin: string
): Promise<Blob> {
  const key = objectKey(url, origin);
  if (!key || !ownedLookSheet(url, userId, origin)) throw new Error("Look image does not belong to this user");
  const object = await bucket.get(key);
  if (!object) throw new Error("Look image is no longer available");
  const contentType = object.httpMetadata?.contentType ?? "";
  if (object.size <= 0 || object.size > MAX_MASTER_BYTES || !MASTER_TYPES.includes(contentType)) {
    await object.body.cancel();
    throw new Error("Look image has an unsupported type or size");
  }
  return (await object.blob()).slice(0, object.size, contentType);
}

function message(url: URL, method: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify([
    "sticker-r2-v1", method, url.pathname, url.searchParams.get("expires"),
    method === "PUT" ? url.searchParams.get("type") : "",
    method === "PUT" ? url.searchParams.get("size") : "",
  ]));
}

let cachedSecret = "";
let cachedSigningKey: Promise<CryptoKey> | null = null;

async function signingKey(secret: string) {
  if (secret.length < 32) throw new Error("R2 signing secret is missing or too short");
  if (cachedSigningKey && cachedSecret === secret) return cachedSigningKey;
  cachedSecret = secret;
  cachedSigningKey = crypto.subtle
    .importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
    .catch((err) => {
      if (cachedSecret === secret) cachedSigningKey = null;
      throw err;
    });
  return cachedSigningKey;
}

export async function signedImageUrl(params: {
  url: string; secret: string; method: "GET" | "PUT"; expiresIn?: number;
  contentType?: string; size?: number; now?: number;
}): Promise<string> {
  const url = new URL(params.url);
  const nowSeconds = Math.floor((params.now ?? Date.now()) / 1000);
  const ttlSeconds = params.expiresIn ?? DEFAULT_READ_URL_TTL_SECONDS;
  // Quantize default-TTL GET URLs to 1-hour clock buckets so every response emitted
  // within the same clock hour produces an identical, browser-cacheable signed URL
  // (valid for 1h-2h instead of busting cache every second).
  const expires =
    params.method === "GET" && ttlSeconds === DEFAULT_READ_URL_TTL_SECONDS
      ? (Math.floor(nowSeconds / 3600) + 2) * 3600
      : nowSeconds + ttlSeconds;
  url.searchParams.set("expires", String(expires));
  if (params.method === "PUT") {
    url.searchParams.set("type", params.contentType ?? "");
    url.searchParams.set("size", String(params.size));
  }
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(params.secret), message(url, params.method)));
  url.searchParams.set("signature", Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join(""));
  return url.href;
}

export async function verifyImageUrl(url: URL, method: string, secret: string, now = Date.now()): Promise<boolean> {
  const expires = Number(url.searchParams.get("expires"));
  const seconds = Math.floor(now / 1000);
  const maxTtlSeconds = method === "PUT" ? MAX_UPLOAD_URL_TTL_SECONDS : MAX_READ_URL_TTL_SECONDS;
  const signature = url.searchParams.get("signature") ?? "";
  if (!Number.isSafeInteger(expires) || expires <= seconds || expires > seconds + maxTtlSeconds || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16));
  return crypto.subtle.verify("HMAC", await signingKey(secret), bytes, message(url, method));
}
