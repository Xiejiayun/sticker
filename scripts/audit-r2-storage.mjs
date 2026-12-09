// Strictly READ-ONLY R2 + Neon PostgreSQL storage inventory & reconciliation audit script.
// Never mutates R2 objects or database rows, never reads .env.local, and never prints secrets/tokens.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_ACCOUNT_ID = "9198bde6a94accd267e7ead951ed037e";
export const DEFAULT_BUCKET_NAME = "sticker";
export const R2_FREE_TIER_BYTES = 10 * 1000 ** 3; // 10 GB (Cloudflare R2 decimal GB free tier)
export const MIB = 1024 * 1024;
export const DEFAULT_TOP_N = 20;

const MEDIA_PREFIX = "/media/";

const REF_KEY_RE = /^refs\/([^/]+)\/([^/]+)$/;
const LOOK_SHEET_KEY_RE = /^looks\/([^/]+)\/([^/]+)\/sheet\.([A-Za-z0-9]+)$/i;
const PACK_MASTER_KEY_RE = /^packs\/([^/]+)\/([^/]+)\/master\.([A-Za-z0-9]+)$/i;
const PACK_THUMB_KEY_RE = /^packs\/([^/]+)\/([^/]+)\/thumb\.([A-Za-z0-9]+)$/i;
const PACK_ASSET_KEY_RE = /^packs\/([^/]+)\/([^/]+)\/assets\/(.+)$/;
const PACK_GENERIC_KEY_RE = /^packs\/([^/]+)\/([^/]+)\/(.+)$/;

export const RECONCILIATION_CATEGORIES = Object.freeze([
  "active_master",
  "failed_pack_master",
  "orphan_master",
  "active_store_asset",
  "failed_pack_asset",
  "orphan_store_asset",
  "referenced_ref",
  "orphan_ref",
  "legacy_or_other",
]);

export const MASTER_SIZE_BUCKETS = Object.freeze([
  { id: "lt_1mb", label: "<1 MB", minBytes: 0, maxBytes: 1 * MIB },
  { id: "1_to_3mb", label: "1–3 MB", minBytes: 1 * MIB, maxBytes: 3 * MIB },
  {
    id: "3_to_8mb",
    label: "3–8 MB (typical 2K PNG)",
    minBytes: 3 * MIB,
    maxBytes: 8 * MIB,
  },
  { id: "8_to_15mb", label: "8–15 MB", minBytes: 8 * MIB, maxBytes: 15 * MIB },
  {
    id: "gt_15mb",
    label: ">15 MB (likely 4K PNG)",
    minBytes: 15 * MIB,
    maxBytes: Infinity,
  },
]);

export function usageText() {
  return [
    "StickerJam R2 + Neon Storage Audit (Strictly READ-ONLY)",
    "",
    "Usage:",
    "  node scripts/audit-r2-storage.mjs [options]",
    "",
    "R2 Listing Backends (auto-detected from process environment; never reads .env.local):",
    "  1. Cloudflare REST API (recommended — minimal read-only API token):",
    "       CLOUDFLARE_API_TOKEN=<token with Workers R2 Storage:Read>",
    `       CLOUDFLARE_ACCOUNT_ID=<id>        (default: ${DEFAULT_ACCOUNT_ID})`,
    `       R2_BUCKET_NAME=<bucket>           (default: ${DEFAULT_BUCKET_NAME})`,
    "  2. R2 S3-compatible API (Read-Only R2 S3 credentials):",
    "       R2_ACCESS_KEY_ID=<key>",
    "       R2_SECRET_ACCESS_KEY=<secret>",
    `       CLOUDFLARE_ACCOUNT_ID=<id>        (default: ${DEFAULT_ACCOUNT_ID})`,
    `       R2_BUCKET_NAME=<bucket>           (default: ${DEFAULT_BUCKET_NAME})`,
    "  3. Offline JSON fixture:",
    "       --r2-json <path>                  (exported R2 object listing JSON)",
    "       --db-json <path>                  (optional exported sticker_packs JSON)",
    "",
    "Optional Neon PostgreSQL Reconciliation:",
    "  DATABASE_URL=postgres://...            (runs a single read-only SELECT on sticker_packs)",
    "  --skip-db                              (skip DB reconciliation even if DATABASE_URL is set)",
    "",
    "Options:",
    "  --r2-json <path>       Load R2 objects from a local JSON file",
    "  --db-json <path>       Load sticker_packs rows from a local JSON file",
    "  --skip-db              Skip database reconciliation",
    `  --top <n>              Number of largest objects to display (default: ${DEFAULT_TOP_N})`,
    "  --json                 Emit machine-readable JSON instead of tables",
    "  --include-keys         Show unredacted R2 keys (default redacts userId segments)",
    "  --bucket <name>        Override R2 bucket name",
    "  --account-id <id>      Override Cloudflare account ID",
    "  -h, --help             Show this help message",
    "",
    "Examples (PowerShell):",
    '  $env:CLOUDFLARE_API_TOKEN="..."; $env:DATABASE_URL="postgres://..."; node scripts/audit-r2-storage.mjs',
    "  node scripts/audit-r2-storage.mjs --r2-json r2-export.json --db-json packs.json --top 30",
    "  node scripts/audit-r2-storage.mjs --r2-json r2-export.json --json",
  ].join("\n");
}

export function parseArgs(argv = []) {
  const opts = {
    help: false,
    json: false,
    skipDb: false,
    includeKeys: false,
    top: DEFAULT_TOP_N,
    r2Json: null,
    dbJson: null,
    bucket: null,
    accountId: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--skip-db") {
      opts.skipDb = true;
    } else if (arg === "--include-keys") {
      opts.includeKeys = true;
    } else if (arg === "--r2-json" || arg.startsWith("--r2-json=")) {
      const value = arg.includes("=") ? arg.slice("--r2-json=".length) : argv[++i];
      if (!value) throw new Error("--r2-json requires a file path");
      opts.r2Json = value;
    } else if (arg === "--db-json" || arg.startsWith("--db-json=")) {
      const value = arg.includes("=") ? arg.slice("--db-json=".length) : argv[++i];
      if (!value) throw new Error("--db-json requires a file path");
      opts.dbJson = value;
    } else if (arg === "--bucket" || arg.startsWith("--bucket=")) {
      const value = arg.includes("=") ? arg.slice("--bucket=".length) : argv[++i];
      if (!value) throw new Error("--bucket requires a bucket name");
      opts.bucket = value;
    } else if (arg === "--account-id" || arg.startsWith("--account-id=")) {
      const value = arg.includes("=") ? arg.slice("--account-id=".length) : argv[++i];
      if (!value) throw new Error("--account-id requires an account ID");
      opts.accountId = value;
    } else if (arg === "--top" || arg.startsWith("--top=")) {
      const raw = arg.includes("=") ? arg.slice("--top=".length) : argv[++i];
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || raw === "" || raw === undefined) {
        throw new Error(`Invalid --top value: ${raw}`);
      }
      opts.top = parsed;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

/**
 * Extracts an R2 object key from a stored DB value (full /media/ URL, relative /media/ path,
 * or raw R2 object key). Returns null for null/empty values or inline data: URIs.
 */
export function extractR2KeyFromUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^data:/i.test(trimmed)) return null;

  // Relative /media/<key> path
  if (trimmed.startsWith(MEDIA_PREFIX)) {
    const clean = trimmed.split(/[?#]/, 1)[0].slice(MEDIA_PREFIX.length);
    return decodeKeySafely(clean);
  }

  // Full http(s)://.../media/<key> URL (any origin, including legacy localhost or prod domain)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.pathname.startsWith(MEDIA_PREFIX)) {
        const clean = parsed.pathname.slice(MEDIA_PREFIX.length);
        return decodeKeySafely(clean);
      }
      return null;
    } catch {
      return null;
    }
  }

  // Raw R2 object key (e.g., legacy rows storing packs/... or refs/... directly)
  if (
    !trimmed.includes("://") &&
    !trimmed.startsWith("/") &&
    !trimmed.includes(" ")
  ) {
    return decodeKeySafely(trimmed.split(/[?#]/, 1)[0]);
  }

  return null;
}

function decodeKeySafely(rawKey) {
  if (!rawKey) return null;
  const normalized = rawKey.replace(/^\/+/, "");
  if (!normalized) return null;
  try {
    return decodeURIComponent(normalized);
  } catch {
    return normalized;
  }
}

export function isDataUri(value) {
  return typeof value === "string" && /^data:/i.test(value.trim());
}

/**
 * Normalizes a sticker_packs.reference_keys value into an array of raw URL/key strings
 * plus a count of inline data: URIs.
 * Handles JSONB array of `{url, role, mimeType}`, array of raw strings, JSON-encoded string,
 * single string, or null/undefined.
 */
export function parseReferenceField(rawRefs) {
  const keys = [];
  let dataUriCount = 0;
  let unparseableCount = 0;

  if (rawRefs === null || rawRefs === undefined) {
    return { keys, dataUriCount, unparseableCount };
  }

  let items = rawRefs;
  if (typeof items === "string") {
    const trimmed = items.trim();
    if (!trimmed) return { keys, dataUriCount, unparseableCount };
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        items = JSON.parse(trimmed);
      } catch {
        items = [trimmed];
      }
    } else {
      items = [trimmed];
    }
  }

  if (!Array.isArray(items)) {
    items = [items];
  }

  for (const item of items) {
    let rawUrl = null;
    if (typeof item === "string") {
      rawUrl = item;
    } else if (item && typeof item === "object") {
      if (typeof item.url === "string") rawUrl = item.url;
      else if (typeof item.key === "string") rawUrl = item.key;
    }

    if (!rawUrl || !rawUrl.trim()) {
      if (item !== null && item !== undefined) unparseableCount++;
      continue;
    }
    if (isDataUri(rawUrl)) {
      dataUriCount++;
      continue;
    }
    const key = extractR2KeyFromUrl(rawUrl);
    if (key) {
      keys.push(key);
    } else {
      unparseableCount++;
    }
  }

  return { keys, dataUriCount, unparseableCount };
}

/**
 * Redacts the userId segment in `refs/{userId}/...` and `packs/{userId}/...`
 * with a deterministic short SHA-256 tag so operators can correlate ownership
 * without exposing raw user identifiers in logs or shared reports.
 */
export function anonymizeUserId(userId) {
  const digest = createHash("sha256")
    .update(String(userId))
    .digest("hex")
    .slice(0, 8);
  return `user_${digest}`;
}

export function redactR2Key(key, knownUserIds = null) {
  if (typeof key !== "string") return "";
  const parts = key.split("/");
  if ((parts[0] === "refs" || parts[0] === "packs" || parts[0] === "looks") && parts.length >= 3 && parts[1]) {
    parts[1] = anonymizeUserId(parts[1]);
  }
  if (knownUserIds && knownUserIds.size > 0) {
    for (let i = 0; i < parts.length; i++) {
      if (knownUserIds.has(parts[i])) {
        parts[i] = anonymizeUserId(parts[i]);
      }
    }
  }
  return parts.join("/");
}

export function extractFileExtension(key) {
  if (typeof key !== "string") return "(none)";
  const lastSlash = key.lastIndexOf("/");
  const base = lastSlash >= 0 ? key.slice(lastSlash + 1) : key;
  const lastDot = base.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === base.length - 1) return "(none)";
  return base.slice(lastDot).toLowerCase();
}

export function getMasterSizeBucket(sizeBytes) {
  const bytes = Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0;
  for (const bucket of MASTER_SIZE_BUCKETS) {
    if (bytes < bucket.maxBytes) {
      return bucket.id;
    }
  }
  return MASTER_SIZE_BUCKETS[MASTER_SIZE_BUCKETS.length - 1].id;
}

/**
 * Structural classification of an R2 object key independent of DB state.
 */
export function inspectKeyStructure(key) {
  if (typeof key !== "string" || !key) {
    return {
      objectClass: "other",
      prefix: "(empty)",
      userId: null,
      packId: null,
      assetName: null,
      extension: "(none)",
    };
  }

  const extension = extractFileExtension(key);

  const masterMatch = PACK_MASTER_KEY_RE.exec(key);
  if (masterMatch) {
    return {
      objectClass: "pack_master",
      prefix: "packs/.../master.*",
      userId: masterMatch[1],
      packId: masterMatch[2],
      assetName: null,
      extension,
    };
  }

  const thumbMatch = PACK_THUMB_KEY_RE.exec(key);
  if (thumbMatch) {
    return {
      objectClass: "pack_thumb",
      prefix: "packs/.../thumb.*",
      userId: thumbMatch[1],
      packId: thumbMatch[2],
      assetName: `thumb.${thumbMatch[3]}`,
      extension,
    };
  }

  const assetMatch = PACK_ASSET_KEY_RE.exec(key);
  if (assetMatch) {
    return {
      objectClass: "pack_store_asset",
      prefix: "packs/.../assets/*",
      userId: assetMatch[1],
      packId: assetMatch[2],
      assetName: assetMatch[3],
      extension,
    };
  }

  const lookMatch = LOOK_SHEET_KEY_RE.exec(key);
  if (lookMatch) {
    return {
      objectClass: "look_sheet",
      prefix: "looks/.../sheet.*",
      userId: lookMatch[1],
      packId: null,
      assetName: lookMatch[2],
      extension,
    };
  }

  const refMatch = REF_KEY_RE.exec(key);
  if (refMatch) {
    return {
      objectClass: "reference",
      prefix: "refs/*",
      userId: refMatch[1],
      packId: null,
      assetName: null,
      extension,
    };
  }

  const genericPackMatch = PACK_GENERIC_KEY_RE.exec(key);
  if (genericPackMatch) {
    return {
      objectClass: "pack_legacy_or_other",
      prefix: "packs/.../(other)",
      userId: genericPackMatch[1],
      packId: genericPackMatch[2],
      assetName: genericPackMatch[3],
      extension,
    };
  }

  const topSegment = key.includes("/") ? `${key.slice(0, key.indexOf("/"))}/*` : "(root)";
  return {
    objectClass: "other",
    prefix: topSegment,
    userId: null,
    packId: null,
    assetName: null,
    extension,
  };
}

/**
 * Normalizes a pack row from Neon PostgreSQL or an offline JSON fixture
 * (supports both snake_case SQL columns and camelCase Drizzle/export fields).
 */
export function normalizePackRow(row) {
  const id = row.id ?? row.pack_id ?? row.packId ?? null;
  const userId = row.user_id ?? row.userId ?? null;
  const status = String(row.status ?? "UNKNOWN").toUpperCase();
  const gridSize = row.grid_size ?? row.gridSize ?? null;
  const masterRaw = row.master_image_key ?? row.masterImageUrl ?? row.master_image_url ?? null;
  const refsRaw = row.reference_keys ?? row.referenceImages ?? row.reference_images ?? null;
  const createdAt = row.created_at ?? row.createdAt ?? null;

  return {
    id: id !== null && id !== undefined ? String(id) : null,
    userId: userId !== null && userId !== undefined ? String(userId) : null,
    status,
    gridSize: gridSize !== null && gridSize !== undefined ? String(gridSize) : null,
    masterRaw,
    masterKey: extractR2KeyFromUrl(masterRaw),
    masterIsDataUri: isDataUri(masterRaw),
    refs: parseReferenceField(refsRaw),
    createdAt: createdAt ? String(createdAt) : null,
  };
}

/**
 * Builds lookup indexes from normalized pack rows for O(1) reconciliation.
 */
export function buildDbIndex(packRows) {
  const packsById = new Map();
  const masterKeyToPacks = new Map();
  const referencedRefKeys = new Map();
  const knownUserIds = new Set();
  const packStatusCounts = Object.create(null);
  const gridSizeCounts = Object.create(null);

  let inlineMasterDataUriCount = 0;
  let inlineRefDataUriCount = 0;
  let unparseableRefEntries = 0;
  let unparseableMasterEntries = 0;

  for (const rawRow of packRows) {
    const pack = normalizePackRow(rawRow);
    if (pack.id) {
      packsById.set(pack.id, pack);
    }
    if (pack.userId) {
      knownUserIds.add(pack.userId);
    }

    packStatusCounts[pack.status] = (packStatusCounts[pack.status] ?? 0) + 1;
    if (pack.gridSize) {
      gridSizeCounts[pack.gridSize] = (gridSizeCounts[pack.gridSize] ?? 0) + 1;
    }

    if (pack.masterIsDataUri) {
      inlineMasterDataUriCount++;
    } else if (pack.masterKey) {
      const list = masterKeyToPacks.get(pack.masterKey) ?? [];
      list.push(pack);
      masterKeyToPacks.set(pack.masterKey, list);
    } else if (typeof pack.masterRaw === "string" && pack.masterRaw.trim()) {
      unparseableMasterEntries++;
    }

    inlineRefDataUriCount += pack.refs.dataUriCount;
    unparseableRefEntries += pack.refs.unparseableCount;

    for (const refKey of pack.refs.keys) {
      const list = referencedRefKeys.get(refKey) ?? [];
      list.push(pack);
      referencedRefKeys.set(refKey, list);
    }
  }

  return {
    totalPacks: packRows.length,
    packsById,
    masterKeyToPacks,
    referencedRefKeys,
    knownUserIds,
    packStatusCounts,
    gridSizeCounts,
    inlineMasterDataUriCount,
    inlineRefDataUriCount,
    unparseableMasterEntries,
    unparseableRefEntries,
  };
}

/**
 * Classifies a single R2 object into its structural class and (when dbIndex is provided)
 * one of the 9 reconciliation categories.
 */
export function classifyR2Object(obj, dbIndex = null) {
  const key = String(obj.key ?? obj.Key ?? "");
  const size = Number(obj.size ?? obj.Size ?? 0);
  const normalizedSize = Number.isFinite(size) && size >= 0 ? size : 0;
  const contentType =
    obj.contentType ??
    obj.httpMetadata?.contentType ??
    obj.http_metadata?.contentType ??
    null;
  const uploaded =
    obj.uploaded ??
    obj.lastModified ??
    obj.LastModified ??
    null;

  const structure = inspectKeyStructure(key);

  if (!dbIndex) {
    return {
      key,
      size: normalizedSize,
      contentType,
      uploaded: uploaded ? String(uploaded) : null,
      ...structure,
      reconciliationCategory: null,
      packStatus: null,
    };
  }

  let reconciliationCategory = "legacy_or_other";
  let packStatus = null;

  if (structure.objectClass === "pack_master") {
    const packById = structure.packId ? dbIndex.packsById.get(structure.packId) : null;
    const packsByMasterKey = dbIndex.masterKeyToPacks.get(key) ?? [];

    // A pack master matches only if its packId exists in sticker_packs AND
    // either the pack's master_image_key points to this exact key, OR another row
    // explicitly references this exact master key.
    if (packById && packById.masterKey === key) {
      packStatus = packById.status;
      reconciliationCategory =
        packById.status === "FAILED" ? "failed_pack_master" : "active_master";
    } else if (packsByMasterKey.length > 0) {
      const hasNonFailed = packsByMasterKey.some((p) => p.status !== "FAILED");
      packStatus = hasNonFailed
        ? packsByMasterKey.find((p) => p.status !== "FAILED").status
        : "FAILED";
      reconciliationCategory = hasNonFailed ? "active_master" : "failed_pack_master";
    } else {
      // Either packId is missing from sticker_packs, OR pack exists with a different/null master_image_key
      // (e.g., master uploaded before a retry/failure or overwritten with a different extension).
      if (
        packById &&
        packById.status === "FAILED" &&
        !packById.masterKey &&
        (!packById.userId || packById.userId === structure.userId)
      ) {
        packStatus = "FAILED";
        reconciliationCategory = "failed_pack_master";
      } else {
        packStatus = packById ? packById.status : null;
        reconciliationCategory = "orphan_master";
      }
    }
  } else if (structure.objectClass === "pack_store_asset" || structure.objectClass === "pack_thumb") {
    const pack = structure.packId ? dbIndex.packsById.get(structure.packId) : null;
    if (!pack || (pack.userId && pack.userId !== structure.userId)) {
      reconciliationCategory = "orphan_store_asset";
    } else if (pack.status === "FAILED") {
      packStatus = "FAILED";
      reconciliationCategory = "failed_pack_asset";
    } else {
      packStatus = pack.status;
      reconciliationCategory = "active_store_asset";
    }
  } else if (structure.objectClass === "reference" || structure.objectClass === "look_sheet") {
    const citingPacks = dbIndex.referencedRefKeys.get(key);
    if (citingPacks && citingPacks.length > 0) {
      reconciliationCategory = "referenced_ref";
      packStatus = citingPacks.some((p) => p.status !== "FAILED") ? "ACTIVE" : "FAILED";
    } else {
      reconciliationCategory = "orphan_ref";
    }
  } else {
    // Anything outside the 3 canonical patterns (including legacy animated multi-sheet keys,
    // packs/{uid}/{pid}/something-else, or unknown prefixes).
    // If a DB row explicitly points its master_image_key or reference_keys to an unusual key,
    // keep it in legacy_or_other so operators notice the non-standard key pattern, while
    // broken-link detection still recognizes it exists in R2.
    reconciliationCategory = "legacy_or_other";
  }

  return {
    key,
    size: normalizedSize,
    contentType,
    uploaded: uploaded ? String(uploaded) : null,
    ...structure,
    reconciliationCategory,
    packStatus,
  };
}

function addAggregate(map, key, size) {
  let entry = map.get(key);
  if (!entry) {
    entry = { key, count: 0, bytes: 0 };
    map.set(key, entry);
  }
  entry.count += 1;
  entry.bytes += size;
}

function finalizeAggregates(map, totalBytes, { preserveOrder = null } = {}) {
  const items = preserveOrder
    ? preserveOrder.map((k) => map.get(k) ?? { key: k, count: 0, bytes: 0 })
    : Array.from(map.values()).sort((a, b) => b.bytes - a.bytes || b.count - a.count || a.key.localeCompare(b.key));

  return items.map((item) => ({
    key: item.key,
    count: item.count,
    bytes: item.bytes,
    mib: round(item.bytes / MIB, 2),
    pctBytes: totalBytes > 0 ? round((item.bytes / totalBytes) * 100, 2) : 0,
  }));
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Pure inventory analysis & reconciliation engine.
 */
export function analyzeR2Inventory({
  objects = [],
  packs = null,
  topN = DEFAULT_TOP_N,
  includeKeys = false,
  meta = {},
} = {}) {
  const hasDb = Array.isArray(packs);
  const dbIndex = hasDb ? buildDbIndex(packs) : null;

  const byObjectClass = new Map();
  const byPrefix = new Map();
  const byReconciliation = new Map();
  const byExtension = new Map();
  const byContentType = new Map();
  const masterSizeBuckets = new Map();
  const userStats = new Map();

  for (const cat of RECONCILIATION_CATEGORIES) {
    byReconciliation.set(cat, { key: cat, count: 0, bytes: 0 });
  }
  for (const bucket of MASTER_SIZE_BUCKETS) {
    masterSizeBuckets.set(bucket.id, {
      key: bucket.id,
      label: bucket.label,
      count: 0,
      bytes: 0,
    });
  }

  let totalBytes = 0;
  let masterBytes = 0;
  let masterCount = 0;
  const r2KeySet = new Set();
  const classified = [];

  for (const rawObj of objects) {
    const item = classifyR2Object(rawObj, dbIndex);
    classified.push(item);
    r2KeySet.add(item.key);
    totalBytes += item.size;

    addAggregate(byObjectClass, item.objectClass, item.size);
    addAggregate(byPrefix, item.prefix, item.size);
    addAggregate(byExtension, item.extension, item.size);
    if (item.contentType) {
      addAggregate(byContentType, item.contentType, item.size);
    }

    if (hasDb && item.reconciliationCategory) {
      addAggregate(byReconciliation, item.reconciliationCategory, item.size);
    }

    if (item.objectClass === "pack_master") {
      masterCount += 1;
      masterBytes += item.size;
      const bucketId = getMasterSizeBucket(item.size);
      const bucketEntry = masterSizeBuckets.get(bucketId);
      bucketEntry.count += 1;
      bucketEntry.bytes += item.size;
    }

    if (item.userId) {
      const userLabel = includeKeys ? item.userId : anonymizeUserId(item.userId);
      addAggregate(userStats, userLabel, item.size);
    }
  }

  // Detect broken DB links (DB-referenced keys missing in R2)
  const missingMasterKeys = [];
  const missingRefKeys = [];
  const knownUserIds = dbIndex?.knownUserIds ?? null;

  if (dbIndex) {
    for (const [masterKey, linkedPacks] of dbIndex.masterKeyToPacks.entries()) {
      if (!r2KeySet.has(masterKey)) {
        missingMasterKeys.push({
          key: includeKeys ? masterKey : redactR2Key(masterKey, knownUserIds),
          packCount: linkedPacks.length,
          statuses: Array.from(new Set(linkedPacks.map((p) => p.status))),
        });
      }
    }
    for (const [refKey, linkedPacks] of dbIndex.referencedRefKeys.entries()) {
      if (!r2KeySet.has(refKey)) {
        missingRefKeys.push({
          key: includeKeys ? refKey : redactR2Key(refKey, knownUserIds),
          packCount: linkedPacks.length,
          statuses: Array.from(new Set(linkedPacks.map((p) => p.status))),
        });
      }
    }
  }

  // Capacity & projection calculations
  const totalMiB = round(totalBytes / MIB, 2);
  const freeTierPct = round((totalBytes / R2_FREE_TIER_BYTES) * 100, 3);

  const completedPacks = dbIndex ? (dbIndex.packStatusCounts.COMPLETED ?? 0) : 0;
  const activeMastersCount = dbIndex
    ? (byReconciliation.get("active_master")?.count ?? 0)
    : masterCount;
  const packDenominator = hasDb
    ? (completedPacks > 0 ? completedPacks : activeMastersCount)
    : masterCount;

  const avgBytesPerPackAllObjects =
    packDenominator > 0 ? Math.round(totalBytes / packDenominator) : null;
  const avgMasterBytes =
    masterCount > 0 ? Math.round(masterBytes / masterCount) : null;

  const projectedPackCapacityAtTotalAvg =
    avgBytesPerPackAllObjects && avgBytesPerPackAllObjects > 0
      ? Math.floor(R2_FREE_TIER_BYTES / avgBytesPerPackAllObjects)
      : null;

  const activeBytes = hasDb
    ? (byReconciliation.get("active_master")?.bytes ?? 0) +
      (byReconciliation.get("active_store_asset")?.bytes ?? 0) +
      (byReconciliation.get("referenced_ref")?.bytes ?? 0)
    : null;
  const avgActiveBytesPerPack =
    hasDb && packDenominator > 0 && activeBytes !== null
      ? Math.round(activeBytes / packDenominator)
      : null;
  const projectedPackCapacityAtActiveAvg =
    avgActiveBytesPerPack && avgActiveBytesPerPack > 0
      ? Math.floor(R2_FREE_TIER_BYTES / avgActiveBytesPerPack)
      : null;

  const reclaimableCategories = [
    "failed_pack_master",
    "orphan_master",
    "failed_pack_asset",
    "orphan_store_asset",
    "orphan_ref",
    "legacy_or_other",
  ];
  const reclaimableBytes = hasDb
    ? reclaimableCategories.reduce(
        (sum, cat) => sum + (byReconciliation.get(cat)?.bytes ?? 0),
        0
      )
    : null;
  const reclaimableCount = hasDb
    ? reclaimableCategories.reduce(
        (sum, cat) => sum + (byReconciliation.get(cat)?.count ?? 0),
        0
      )
    : null;

  const topLargest = classified
    .slice()
    .sort((a, b) => b.size - a.size || a.key.localeCompare(b.key))
    .slice(0, topN)
    .map((item) => ({
      key: includeKeys ? item.key : redactR2Key(item.key, knownUserIds),
      bytes: item.size,
      mib: round(item.size / MIB, 2),
      objectClass: item.objectClass,
      reconciliationCategory: item.reconciliationCategory,
      extension: item.extension,
      contentType: item.contentType,
      uploaded: item.uploaded,
    }));

  const masterSizeBucketSummary = MASTER_SIZE_BUCKETS.map((bucket) => {
    const entry = masterSizeBuckets.get(bucket.id);
    return {
      id: bucket.id,
      label: bucket.label,
      count: entry.count,
      bytes: entry.bytes,
      mib: round(entry.bytes / MIB, 2),
      pctMasters: masterCount > 0 ? round((entry.count / masterCount) * 100, 2) : 0,
      pctMasterBytes: masterBytes > 0 ? round((entry.bytes / masterBytes) * 100, 2) : 0,
    };
  });

  return {
    meta: {
      readOnly: true,
      keysRedacted: !includeKeys,
      dbReconciled: hasDb,
      ...meta,
    },
    summary: {
      totalObjects: objects.length,
      totalBytes,
      totalMiB,
      freeTierBytes: R2_FREE_TIER_BYTES,
      freeTierPct,
      masterCount,
      masterBytes,
      masterMiB: round(masterBytes / MIB, 2),
      avgMasterMiB: avgMasterBytes !== null ? round(avgMasterBytes / MIB, 2) : null,
      packDenominator,
      avgMiBPerPackAllObjects:
        avgBytesPerPackAllObjects !== null ? round(avgBytesPerPackAllObjects / MIB, 2) : null,
      projectedPackCapacityAtTotalAvg,
      avgActiveMiBPerPack:
        avgActiveBytesPerPack !== null ? round(avgActiveBytesPerPack / MIB, 2) : null,
      projectedPackCapacityAtActiveAvg,
      reclaimableCount,
      reclaimableBytes,
      reclaimableMiB: reclaimableBytes !== null ? round(reclaimableBytes / MIB, 2) : null,
      reclaimablePctBytes:
        reclaimableBytes !== null
          ? (totalBytes > 0 ? round((reclaimableBytes / totalBytes) * 100, 2) : 0)
          : null,
      uniqueUsersInR2: userStats.size,
    },
    byObjectClass: finalizeAggregates(byObjectClass, totalBytes),
    byPrefix: finalizeAggregates(byPrefix, totalBytes),
    byReconciliation: hasDb
      ? finalizeAggregates(byReconciliation, totalBytes, {
          preserveOrder: RECONCILIATION_CATEGORIES,
        })
      : null,
    byExtension: finalizeAggregates(byExtension, totalBytes),
    byContentType:
      byContentType.size > 0 ? finalizeAggregates(byContentType, totalBytes) : [],
    masterSizeBuckets: masterSizeBucketSummary,
    db: dbIndex
      ? {
          totalPacks: dbIndex.totalPacks,
          packStatusCounts: dbIndex.packStatusCounts,
          gridSizeCounts: dbIndex.gridSizeCounts,
          inlineDataUris: {
            masters: dbIndex.inlineMasterDataUriCount,
            references: dbIndex.inlineRefDataUriCount,
          },
          unparseableEntries: {
            masters: dbIndex.unparseableMasterEntries,
            references: dbIndex.unparseableRefEntries,
          },
          brokenLinks: {
            missingMasterCount: missingMasterKeys.length,
            missingRefCount: missingRefKeys.length,
            missingMasters: missingMasterKeys,
            missingRefs: missingRefKeys,
          },
        }
      : null,
    topLargest,
  };
}

// ============================================================================
// Read-Only R2 Listing Backends
// ============================================================================

/**
 * Backend A: Cloudflare REST API paginated object listing (GET only).
 * Handles both `Array.isArray(data.result)` and `Array.isArray(data.result?.objects)` defensively.
 */
export async function listR2ViaCloudflareApi({
  apiToken,
  accountId = DEFAULT_ACCOUNT_ID,
  bucketName = DEFAULT_BUCKET_NAME,
  perPage = 1000,
  fetchImpl = globalThis.fetch,
}) {
  if (!apiToken) {
    throw new Error("CLOUDFLARE_API_TOKEN is required for Cloudflare REST API backend");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Global fetch implementation is unavailable");
  }

  const objects = [];
  let cursor = null;
  let pages = 0;
  const seenCursors = new Set();

  while (true) {
    pages += 1;
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucketName)}/objects`
    );
    url.searchParams.set("per_page", String(perPage));
    if (cursor) {
      url.searchParams.set("cursor", cursor);
    }

    const res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errBody = await res.json();
        const firstErr = errBody?.errors?.[0];
        if (firstErr?.message) {
          detail += ` (${firstErr.code ?? "cf_error"}: ${firstErr.message})`;
        }
      } catch {
        // Never print raw response text that could echo headers/sensitive data
      }
      throw new Error(`Cloudflare R2 REST API list failed: ${detail}`);
    }

    const data = await res.json();
    if (data && data.success === false) {
      const firstErr = data.errors?.[0];
      throw new Error(
        `Cloudflare R2 REST API returned success=false${
          firstErr?.message ? ` (${firstErr.code ?? "cf_error"}: ${firstErr.message})` : ""
        }`
      );
    }

    const pageItems = Array.isArray(data?.result)
      ? data.result
      : Array.isArray(data?.result?.objects)
        ? data.result.objects
        : [];

    for (const raw of pageItems) {
      if (!raw || typeof raw !== "object") continue;
      const itemKey = raw.key ?? raw.Key ?? "";
      if (!itemKey) continue;
      objects.push({
        key: itemKey,
        size: Number(raw.size ?? raw.Size ?? 0),
        uploaded: raw.uploaded ?? raw.last_modified ?? raw.LastModified ?? null,
        contentType:
          raw.http_metadata?.contentType ??
          raw.httpMetadata?.contentType ??
          raw.contentType ??
          null,
      });
    }

    const rawTruncated =
      data?.result_info?.is_truncated ??
      data?.result_info?.truncated ??
      data?.result?.is_truncated ??
      data?.result?.truncated ??
      false;
    const isTruncated = rawTruncated === true || rawTruncated === "true";
    const rawCursor =
      (typeof data?.result_info?.cursor === "string" && data.result_info.cursor.length > 0
        ? data.result_info.cursor
        : null) ??
      (typeof data?.result?.cursor === "string" && data.result.cursor.length > 0
        ? data.result.cursor
        : null);
    const nextCursor = rawCursor;

    if (!isTruncated || !nextCursor) {
      break;
    }
    if (seenCursors.has(nextCursor)) {
      throw new Error("Cloudflare R2 REST API pagination loop detected (repeated cursor)");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return { objects, pages };
}

/**
 * Backend B: R2 S3-compatible API using @aws-sdk/client-s3 ListObjectsV2Command (read-only).
 */
export async function listR2ViaS3({
  accessKeyId,
  secretAccessKey,
  accountId = DEFAULT_ACCOUNT_ID,
  bucketName = DEFAULT_BUCKET_NAME,
  client = null,
  s3Module = null,
}) {
  if (!client && (!accessKeyId || !secretAccessKey)) {
    throw new Error("R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required for S3 backend");
  }

  const { S3Client, ListObjectsV2Command } =
    s3Module ?? (await import("@aws-sdk/client-s3"));

  const s3 =
    client ??
    new S3Client({
      region: "auto",
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });

  const objects = [];
  let continuationToken = undefined;
  let pages = 0;
  const seenTokens = new Set();

  while (true) {
    pages += 1;
    const response = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucketName,
        MaxKeys: 1000,
        ContinuationToken: continuationToken,
      })
    );

    const contents = Array.isArray(response?.Contents) ? response.Contents : [];
    for (const raw of contents) {
      if (!raw || !raw.Key) continue;
      objects.push({
        key: raw.Key,
        size: Number(raw.Size ?? 0),
        uploaded:
          raw.LastModified instanceof Date
            ? raw.LastModified.toISOString()
            : raw.LastModified ?? null,
        contentType: null,
      });
    }

    if (!response?.IsTruncated || !response?.NextContinuationToken) {
      break;
    }
    if (seenTokens.has(response.NextContinuationToken)) {
      throw new Error("R2 S3 ListObjectsV2 pagination loop detected (repeated token)");
    }
    seenTokens.add(response.NextContinuationToken);
    continuationToken = response.NextContinuationToken;
  }

  return { objects, pages };
}

/**
 * Backend C: Offline JSON fixture loader for R2 objects.
 * Accepts: array of objects, `{ objects: [...] }`, `{ result: [...] }`, `{ result: { objects: [...] } }`,
 * or `{ Contents: [...] }`.
 */
export function parseR2JsonPayload(payload) {
  let list = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else if (Array.isArray(payload?.objects)) {
    list = payload.objects;
  } else if (Array.isArray(payload?.result)) {
    list = payload.result;
  } else if (Array.isArray(payload?.result?.objects)) {
    list = payload.result.objects;
  } else if (Array.isArray(payload?.Contents)) {
    list = payload.Contents;
  }

  if (!list) {
    throw new Error(
      "Invalid R2 JSON fixture: expected an array or an object with objects/result/Contents array"
    );
  }

  return list.map((raw) => ({
    key: String(raw?.key ?? raw?.Key ?? ""),
    size: Number(raw?.size ?? raw?.Size ?? 0),
    uploaded:
      raw?.uploaded ?? raw?.last_modified ?? raw?.lastModified ?? raw?.LastModified ?? null,
    contentType:
      raw?.contentType ??
      raw?.httpMetadata?.contentType ??
      raw?.http_metadata?.contentType ??
      null,
  }));
}

/**
 * Offline JSON fixture loader for sticker_packs rows.
 * Accepts: array of rows, `{ rows: [...] }`, `{ packs: [...] }`, or backup format `{ rows: [{ record: {...} }] }`.
 */
export function parseDbJsonPayload(payload) {
  let list = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else if (Array.isArray(payload?.rows)) {
    list = payload.rows;
  } else if (Array.isArray(payload?.packs)) {
    list = payload.packs;
  }

  if (!list) {
    throw new Error(
      "Invalid DB JSON fixture: expected an array or an object with rows/packs array"
    );
  }

  return list.map((entry) =>
    entry && typeof entry === "object" && entry.record && typeof entry.record === "object"
      ? entry.record
      : entry
  );
}

/**
 * Strictly read-only single SELECT on Neon PostgreSQL `sticker_packs`.
 */
export async function fetchStickerPacksFromNeon(databaseUrl, { neonFactory = null } = {}) {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to query Neon");
  }
  const createNeon = neonFactory ?? (await import("@neondatabase/serverless")).neon;
  const sql = createNeon(databaseUrl);
  const rows = await sql.query(
    `SELECT id, user_id, status, grid_size, master_image_key, reference_keys, created_at
     FROM sticker_packs
     ORDER BY created_at DESC`
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * Auto-detects R2 backend from CLI options and process environment variables.
 * Never reads .env.local or prints credential values.
 */
export function detectR2Backend(opts, env = process.env) {
  const accountId =
    opts.accountId || env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT_ID;
  const bucketName = opts.bucket || env.R2_BUCKET_NAME || DEFAULT_BUCKET_NAME;

  if (opts.r2Json) {
    return { type: "json-fixture", path: opts.r2Json, accountId, bucketName };
  }
  if (env.CLOUDFLARE_API_TOKEN) {
    return { type: "cloudflare-rest", accountId, bucketName };
  }
  if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
    return { type: "r2-s3", accountId, bucketName };
  }
  return { type: "none", accountId, bucketName };
}

// ============================================================================
// Human-Readable Table Formatting
// ============================================================================

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "n/a";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${round(bytes / 1024, 1)} KiB`;
  if (bytes < 1024 * MIB) return `${round(bytes / MIB, 2)} MiB`;
  return `${round(bytes / (1024 * MIB), 3)} GiB`;
}

function renderTable(headers, rows, rightAlignCols = new Set()) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? "").length))
  );
  const formatRow = (cols) =>
    cols
      .map((val, i) => {
        const s = String(val ?? "");
        return rightAlignCols.has(i) ? s.padStart(widths[i]) : s.padEnd(widths[i]);
      })
      .join("  ");

  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  return [formatRow(headers), sep, ...rows.map(formatRow)].join("\n");
}

export function formatReport(report) {
  const lines = [];
  const s = report.summary;

  lines.push("========================================================================");
  lines.push(" StickerJam R2 Storage Inventory & Reconciliation Report (READ-ONLY)");
  lines.push("========================================================================");
  lines.push(
    `Backend: ${report.meta.r2Backend ?? "unknown"} | Bucket: ${report.meta.bucketName ?? DEFAULT_BUCKET_NAME} | DB Reconciled: ${report.meta.dbReconciled ? "yes" : "no"} | Keys: ${report.meta.keysRedacted ? "redacted (pass --include-keys for raw)" : "RAW"}`
  );
  lines.push("");

  lines.push("## Overview");
  lines.push(
    `  Total objects:         ${s.totalObjects.toLocaleString("en-US")}`
  );
  lines.push(
    `  Total storage:         ${formatBytes(s.totalBytes)} (${s.totalBytes.toLocaleString("en-US")} bytes / ${s.totalMiB.toFixed(2)} MiB)`
  );
  lines.push(
    `  R2 Free Tier (10 GB):  ${s.freeTierPct.toFixed(3)}% used`
  );
  lines.push(
    `  Masters found in R2:   ${s.masterCount.toLocaleString("en-US")} (${s.masterMiB.toFixed(2)} MiB${s.avgMasterMiB !== null ? `, avg ${s.avgMasterMiB.toFixed(2)} MiB/master` : ""})`
  );
  if (s.avgMiBPerPackAllObjects !== null) {
    lines.push(
      `  Avg total MiB / pack:  ${s.avgMiBPerPackAllObjects.toFixed(2)} MiB across ${s.packDenominator} pack(s) -> ~${s.projectedPackCapacityAtTotalAvg?.toLocaleString("en-US") ?? "n/a"} packs per 10 GB`
    );
  }
  if (s.avgActiveMiBPerPack !== null) {
    lines.push(
      `  Avg active MiB / pack: ${s.avgActiveMiBPerPack.toFixed(2)} MiB -> ~${s.projectedPackCapacityAtActiveAvg?.toLocaleString("en-US") ?? "n/a"} packs per 10 GB (excl. orphans/failed)`
    );
  }
  if (s.reclaimableBytes !== null) {
    lines.push(
      `  Non-active/orphan/etc: ${s.reclaimableCount.toLocaleString("en-US")} objects, ${s.reclaimableMiB.toFixed(2)} MiB (${(s.reclaimablePctBytes ?? 0).toFixed(2)}% of bucket)`
    );
  }
  lines.push(`  Distinct users in R2:  ${s.uniqueUsersInR2.toLocaleString("en-US")}`);
  lines.push("");

  if (report.byReconciliation) {
    lines.push("## Reconciliation Breakdown (R2 vs Neon sticker_packs)");
    lines.push(
      renderTable(
        ["Category", "Objects", "Size (MiB)", "% Bytes"],
        report.byReconciliation.map((r) => [
          r.key,
          r.count.toLocaleString("en-US"),
          r.mib.toFixed(2),
          `${r.pctBytes.toFixed(2)}%`,
        ]),
        new Set([1, 2, 3])
      )
    );
    lines.push("");
  }

  lines.push("## Breakdown by Object Class / Prefix");
  lines.push(
    renderTable(
      ["Prefix", "Objects", "Size (MiB)", "% Bytes"],
      report.byPrefix.map((r) => [
        r.key,
        r.count.toLocaleString("en-US"),
        r.mib.toFixed(2),
        `${r.pctBytes.toFixed(2)}%`,
      ]),
      new Set([1, 2, 3])
    )
  );
  lines.push("");

  lines.push("## Breakdown by File Extension");
  lines.push(
    renderTable(
      ["Extension", "Objects", "Size (MiB)", "% Bytes"],
      report.byExtension.map((r) => [
        r.key,
        r.count.toLocaleString("en-US"),
        r.mib.toFixed(2),
        `${r.pctBytes.toFixed(2)}%`,
      ]),
      new Set([1, 2, 3])
    )
  );
  lines.push("");

  if (report.byContentType.length > 0) {
    lines.push("## Breakdown by Content-Type (where returned by backend)");
    lines.push(
      renderTable(
        ["Content-Type", "Objects", "Size (MiB)", "% Bytes"],
        report.byContentType.map((r) => [
          r.key,
          r.count.toLocaleString("en-US"),
          r.mib.toFixed(2),
          `${r.pctBytes.toFixed(2)}%`,
        ]),
        new Set([1, 2, 3])
      )
    );
    lines.push("");
  }

  lines.push("## Master Image Size Buckets");
  lines.push(
    renderTable(
      ["Bucket", "Masters", "Size (MiB)", "% Masters", "% Master Bytes"],
      report.masterSizeBuckets.map((b) => [
        b.label,
        b.count.toLocaleString("en-US"),
        b.mib.toFixed(2),
        `${b.pctMasters.toFixed(2)}%`,
        `${b.pctMasterBytes.toFixed(2)}%`,
      ]),
      new Set([1, 2, 3, 4])
    )
  );
  lines.push("");

  if (report.db) {
    lines.push("## Database Summary (sticker_packs)");
    const statusEntries = Object.entries(report.db.packStatusCounts).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    lines.push(`  Total packs in DB:     ${report.db.totalPacks.toLocaleString("en-US")}`);
    lines.push(
      `  By status:             ${
        statusEntries.length > 0
          ? statusEntries.map(([k, v]) => `${k}=${v}`).join(", ")
          : "(none)"
      }`
    );
    const gridEntries = Object.entries(report.db.gridSizeCounts).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    if (gridEntries.length > 0) {
      lines.push(
        `  By grid_size:          ${gridEntries.map(([k, v]) => `${k}=${v}`).join(", ")}`
      );
    }
    lines.push(
      `  Legacy data: URIs:     masters=${report.db.inlineDataUris.masters}, references=${report.db.inlineDataUris.references}`
    );
    lines.push(
      `  Broken links (in DB, missing in R2): masters=${report.db.brokenLinks.missingMasterCount}, refs=${report.db.brokenLinks.missingRefCount}`
    );
    if (report.db.brokenLinks.missingMasterCount > 0) {
      const sample = report.db.brokenLinks.missingMasters.slice(0, 10);
      for (const m of sample) {
        lines.push(`    [missing master] ${m.key} (packs=${m.packCount}, statuses=${m.statuses.join("/")})`);
      }
      if (report.db.brokenLinks.missingMasterCount > sample.length) {
        lines.push(
          `    ... and ${report.db.brokenLinks.missingMasterCount - sample.length} more`
        );
      }
    }
    if (report.db.brokenLinks.missingRefCount > 0) {
      const sample = report.db.brokenLinks.missingRefs.slice(0, 10);
      for (const m of sample) {
        lines.push(`    [missing ref]    ${m.key} (packs=${m.packCount}, statuses=${m.statuses.join("/")})`);
      }
      if (report.db.brokenLinks.missingRefCount > sample.length) {
        lines.push(
          `    ... and ${report.db.brokenLinks.missingRefCount - sample.length} more`
        );
      }
    }
    lines.push("");
  }

  if (report.topLargest.length > 0) {
    lines.push(`## Top ${report.topLargest.length} Largest Objects`);
    lines.push(
      renderTable(
        ["#", "Size (MiB)", "Category / Class", "Key"],
        report.topLargest.map((item, idx) => [
          String(idx + 1),
          item.mib.toFixed(2),
          item.reconciliationCategory ?? item.objectClass,
          item.key,
        ]),
        new Set([0, 1])
      )
    );
    lines.push("");
  }

  return lines.join("\n");
}

// ============================================================================
// CLI Orchestration
// ============================================================================

export async function runAudit({
  argv = [],
  env = process.env,
  fetchImpl = globalThis.fetch,
  s3Client = null,
  s3Module = null,
  neonFactory = null,
} = {}) {
  const opts = parseArgs(argv);
  if (opts.help) {
    return { exitCode: 0, stdout: usageText(), stderr: "" };
  }

  const backend = detectR2Backend(opts, env);
  if (backend.type === "none") {
    return {
      exitCode: 1,
      stdout: "",
      stderr: [
        "Error: No R2 credentials or --r2-json fixture provided.",
        "",
        usageText(),
      ].join("\n"),
    };
  }

  let r2Objects = [];
  let r2Pages = 0;

  if (backend.type === "json-fixture") {
    const raw = JSON.parse(await readFile(backend.path, "utf8"));
    r2Objects = parseR2JsonPayload(raw);
    r2Pages = 1;
  } else if (backend.type === "cloudflare-rest") {
    const res = await listR2ViaCloudflareApi({
      apiToken: env.CLOUDFLARE_API_TOKEN,
      accountId: backend.accountId,
      bucketName: backend.bucketName,
      fetchImpl,
    });
    r2Objects = res.objects;
    r2Pages = res.pages;
  } else if (backend.type === "r2-s3") {
    const res = await listR2ViaS3({
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      accountId: backend.accountId,
      bucketName: backend.bucketName,
      client: s3Client,
      s3Module,
    });
    r2Objects = res.objects;
    r2Pages = res.pages;
  }

  let packs = null;
  let dbSource = "skipped";
  if (!opts.skipDb) {
    if (opts.dbJson) {
      const raw = JSON.parse(await readFile(opts.dbJson, "utf8"));
      packs = parseDbJsonPayload(raw);
      dbSource = "json-fixture";
    } else if (env.DATABASE_URL) {
      packs = await fetchStickerPacksFromNeon(env.DATABASE_URL, { neonFactory });
      dbSource = "neon";
    }
  }

  const report = analyzeR2Inventory({
    objects: r2Objects,
    packs,
    topN: opts.top,
    includeKeys: opts.includeKeys,
    meta: {
      r2Backend: backend.type,
      r2Pages,
      bucketName: backend.bucketName,
      dbSource,
    },
  });

  const stdout = opts.json ? JSON.stringify(report, null, 2) : formatReport(report);
  return { exitCode: 0, stdout, stderr: "", report };
}

async function main() {
  const result = await runAudit({ argv: process.argv.slice(2), env: process.env });
  if (result.stdout) process.stdout.write(result.stdout + "\n");
  if (result.stderr) process.stderr.write(result.stderr + "\n");
  process.exitCode = result.exitCode;
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

export function sanitizeErrorMessage(message, secrets = []) {
  let out = String(message ?? "Unknown error");
  // Redact any embedded postgres/http basic-auth credentials in error strings
  out = out.replace(/((?:postgres(?:ql)?|https?):\/\/)([^/\s@]+)@/gi, "$1***@");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

if (isDirectRun) {
  main().catch((err) => {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const safeMessage = sanitizeErrorMessage(rawMessage, [
      process.env.DATABASE_URL,
      process.env.CLOUDFLARE_API_TOKEN,
      process.env.R2_ACCESS_KEY_ID,
      process.env.R2_SECRET_ACCESS_KEY,
      process.env.R2_SIGNING_SECRET,
    ]);
    process.stderr.write(`Audit failed: ${safeMessage}\n`);
    process.exitCode = 1;
  });
}
