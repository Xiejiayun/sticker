import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_BUCKET_NAME,
  MIB,
  R2_FREE_TIER_BYTES,
  RECONCILIATION_CATEGORIES,
  analyzeR2Inventory,
  anonymizeUserId,
  buildDbIndex,
  classifyR2Object,
  detectR2Backend,
  extractFileExtension,
  extractR2KeyFromUrl,
  fetchStickerPacksFromNeon,
  formatReport,
  getMasterSizeBucket,
  listR2ViaCloudflareApi,
  listR2ViaS3,
  parseArgs,
  parseDbJsonPayload,
  parseR2JsonPayload,
  parseReferenceField,
  redactR2Key,
  runAudit,
  sanitizeErrorMessage,
} from "../scripts/audit-r2-storage.mjs";

const PACK_ACTIVE = "11111111-2222-4333-8444-555555555551";
const PACK_PENDING = "11111111-2222-4333-8444-555555555552";
const PACK_FAILED = "11111111-2222-4333-8444-555555555553";
const PACK_MISSING = "11111111-2222-4333-8444-555555555554";
const PACK_BROKEN = "11111111-2222-4333-8444-555555555555";
const PACK_INLINE = "11111111-2222-4333-8444-555555555556";

test("extractR2KeyFromUrl handles full media URLs, signed URLs, relative paths, raw keys, and data URIs", () => {
  assert.equal(
    extractR2KeyFromUrl(
      `https://sticker.jeremyxie.com/media/packs/user-abc/${PACK_ACTIVE}/master.png`
    ),
    `packs/user-abc/${PACK_ACTIVE}/master.png`
  );
  assert.equal(
    extractR2KeyFromUrl(
      `http://localhost:3000/media/refs/user-abc/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg?expires=123&signature=deadbeef`
    ),
    "refs/user-abc/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg"
  );
  assert.equal(
    extractR2KeyFromUrl(`/media/packs/user-abc/${PACK_ACTIVE}/assets/cover.webp`),
    `packs/user-abc/${PACK_ACTIVE}/assets/cover.webp`
  );
  assert.equal(
    extractR2KeyFromUrl(`packs/user-abc/${PACK_ACTIVE}/master.png`),
    `packs/user-abc/${PACK_ACTIVE}/master.png`
  );
  assert.equal(extractR2KeyFromUrl("data:image/png;base64,AAAA"), null);
  assert.equal(extractR2KeyFromUrl("https://example.com/not-media/foo.png"), null);
  assert.equal(extractR2KeyFromUrl(""), null);
  assert.equal(extractR2KeyFromUrl(null), null);
});

test("parseReferenceField handles JSONB objects, legacy strings, JSON-encoded strings, data URIs, and null", () => {
  const fromJsonb = parseReferenceField([
    {
      url: "https://sticker.jeremyxie.com/media/refs/u1/ref-1.jpg",
      role: "character",
      mimeType: "image/jpeg",
    },
    {
      url: "data:image/jpeg;base64,/9j/4AAQ",
      role: "pet",
      mimeType: "image/jpeg",
    },
  ]);
  assert.deepEqual(fromJsonb.keys, ["refs/u1/ref-1.jpg"]);
  assert.equal(fromJsonb.dataUriCount, 1);
  assert.equal(fromJsonb.unparseableCount, 0);

  const fromLegacyString = parseReferenceField("refs/u1/legacy-ref.png");
  assert.deepEqual(fromLegacyString.keys, ["refs/u1/legacy-ref.png"]);
  assert.equal(fromLegacyString.dataUriCount, 0);

  const fromJsonString = parseReferenceField(
    JSON.stringify([
      { url: "https://sticker.jeremyxie.com/media/refs/u2/ref-2.webp", role: "prop" },
      "refs/u2/ref-3.jpg",
    ])
  );
  assert.deepEqual(fromJsonString.keys, ["refs/u2/ref-2.webp", "refs/u2/ref-3.jpg"]);

  const fromNull = parseReferenceField(null);
  assert.deepEqual(fromNull, { keys: [], dataUriCount: 0, unparseableCount: 0 });
});

test("classifies all 9 reconciliation categories accurately plus legacy animated/unknown keys", () => {
  const packs = [
    {
      id: PACK_ACTIVE,
      user_id: "user-alice",
      status: "COMPLETED",
      grid_size: "4x4",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/user-alice/${PACK_ACTIVE}/master.png`,
      reference_keys: [
        {
          url: "https://sticker.jeremyxie.com/media/refs/user-alice/ref-used.jpg",
          role: "character",
          mimeType: "image/jpeg",
        },
      ],
      created_at: "2026-12-01T00:00:00Z",
    },
    {
      id: PACK_PENDING,
      user_id: "user-alice",
      status: "PROCESSING",
      grid_size: "3x3",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/user-alice/${PACK_PENDING}/master.webp`,
      reference_keys: [],
      created_at: "2026-12-02T00:00:00Z",
    },
    {
      id: PACK_FAILED,
      user_id: "user-bob",
      status: "FAILED",
      grid_size: "4x4",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/user-bob/${PACK_FAILED}/master.png`,
      reference_keys: [],
      created_at: "2026-12-03T00:00:00Z",
    },
  ];

  const dbIndex = buildDbIndex(packs);

  const cases = [
    [
      `packs/user-alice/${PACK_ACTIVE}/master.png`,
      "active_master",
    ],
    [
      `packs/user-alice/${PACK_PENDING}/master.webp`,
      "active_master",
    ],
    [
      `packs/user-bob/${PACK_FAILED}/master.png`,
      "failed_pack_master",
    ],
    [
      // Pack missing from DB
      `packs/user-bob/${PACK_MISSING}/master.png`,
      "orphan_master",
    ],
    [
      // Pack exists, but DB points to master.png not master.webp (stale/mismatched extension)
      `packs/user-alice/${PACK_ACTIVE}/master.webp`,
      "orphan_master",
    ],
    [
      `packs/user-alice/${PACK_ACTIVE}/assets/cover.png`,
      "active_store_asset",
    ],
    [
      `packs/user-bob/${PACK_FAILED}/assets/banner.png`,
      "failed_pack_asset",
    ],
    [
      `packs/user-bob/${PACK_MISSING}/assets/icon.svg`,
      "orphan_store_asset",
    ],
    [
      // Pack exists (owned by user-alice), but asset sits under a different userId
      `packs/user-bob/${PACK_ACTIVE}/assets/cover.png`,
      "orphan_store_asset",
    ],
    [
      "refs/user-alice/ref-used.jpg",
      "referenced_ref",
    ],
    [
      "refs/user-bob/abandoned-upload.jpg",
      "orphan_ref",
    ],
    [
      // Legacy animated multi-sheet key under packs/{uid}/{pid}/...
      `packs/user-alice/${PACK_ACTIVE}/animated/sheet-01.png`,
      "legacy_or_other",
    ],
    [
      // Legacy unknown top-level prefix
      "animations/user-alice/old-pack/frame-01.webp",
      "legacy_or_other",
    ],
    [
      // Root-level unknown object
      "debug-export.zip",
      "legacy_or_other",
    ],
  ];

  const seenCategories = new Set();
  for (const [key, expectedCategory] of cases) {
    const result = classifyR2Object({ key, size: 1024 }, dbIndex);
    assert.equal(
      result.reconciliationCategory,
      expectedCategory,
      `Expected ${key} -> ${expectedCategory}, got ${result.reconciliationCategory}`
    );
    seenCategories.add(result.reconciliationCategory);
  }

  // Ensure every single one of the 9 categories was exercised
  for (const cat of RECONCILIATION_CATEGORIES) {
    assert.ok(seenCategories.has(cat), `Missing test coverage for category: ${cat}`);
  }
});

test("master size buckets classify <1MB, 1-3MB, 3-8MB, 8-15MB, and >15MB boundaries cleanly", () => {
  assert.equal(getMasterSizeBucket(0), "lt_1mb");
  assert.equal(getMasterSizeBucket(1 * MIB - 1), "lt_1mb");
  assert.equal(getMasterSizeBucket(1 * MIB), "1_to_3mb");
  assert.equal(getMasterSizeBucket(2.5 * MIB), "1_to_3mb");
  assert.equal(getMasterSizeBucket(3 * MIB), "3_to_8mb");
  assert.equal(getMasterSizeBucket(6 * MIB), "3_to_8mb");
  assert.equal(getMasterSizeBucket(8 * MIB), "8_to_15mb");
  assert.equal(getMasterSizeBucket(14.9 * MIB), "8_to_15mb");
  assert.equal(getMasterSizeBucket(15 * MIB), "gt_15mb");
  assert.equal(getMasterSizeBucket(24 * MIB), "gt_15mb");
});

test("analyzeR2Inventory computes totals, capacity projections, broken DB links, data URIs, and redacts userIds by default", () => {
  const objects = [
    {
      key: `packs/secret-user-1/${PACK_ACTIVE}/master.png`,
      size: 18 * MIB,
      contentType: "image/png",
    },
    {
      key: `packs/secret-user-1/${PACK_ACTIVE}/assets/banner.png`,
      size: 2 * MIB,
      contentType: "image/png",
    },
    {
      key: "refs/secret-user-1/ref-1.jpg",
      size: 512 * 1024,
      contentType: "image/jpeg",
    },
    {
      key: "refs/secret-user-2/orphan-upload.jpg",
      size: 1 * MIB,
      contentType: "image/jpeg",
    },
    {
      key: `packs/secret-user-2/${PACK_FAILED}/master.png`,
      size: 5 * MIB,
      contentType: "image/png",
    },
    {
      key: `packs/secret-user-2/${PACK_MISSING}/sheets/frame-2.png`,
      size: 4 * MIB,
      contentType: "image/png",
    },
  ];

  const packs = [
    {
      id: PACK_ACTIVE,
      user_id: "secret-user-1",
      status: "COMPLETED",
      grid_size: "4x4",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/secret-user-1/${PACK_ACTIVE}/master.png`,
      reference_keys: [
        {
          url: "https://sticker.jeremyxie.com/media/refs/secret-user-1/ref-1.jpg",
          role: "character",
          mimeType: "image/jpeg",
        },
      ],
    },
    {
      id: PACK_FAILED,
      user_id: "secret-user-2",
      status: "FAILED",
      grid_size: "3x3",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/secret-user-2/${PACK_FAILED}/master.png`,
      reference_keys: [],
    },
    {
      id: PACK_BROKEN,
      user_id: "secret-user-3",
      status: "COMPLETED",
      grid_size: "3x3",
      master_image_key: `https://sticker.jeremyxie.com/media/packs/secret-user-3/${PACK_BROKEN}/master.png`,
      reference_keys: [
        {
          url: "https://sticker.jeremyxie.com/media/refs/secret-user-3/deleted-ref.png",
          role: "pet",
          mimeType: "image/png",
        },
      ],
    },
    {
      id: PACK_INLINE,
      user_id: "secret-user-4",
      status: "COMPLETED",
      grid_size: "3x3",
      master_image_key: "data:image/png;base64,iVBORw0KGgo=",
      reference_keys: [{ url: "data:image/jpeg;base64,/9j/4AAQ", role: "character" }],
    },
  ];

  const report = analyzeR2Inventory({
    objects,
    packs,
    topN: 3,
    includeKeys: false,
    meta: { r2Backend: "json-fixture", bucketName: "sticker" },
  });

  const expectedTotalBytes = (18 + 2 + 0.5 + 1 + 5 + 4) * MIB;
  assert.equal(report.summary.totalObjects, 6);
  assert.equal(report.summary.totalBytes, expectedTotalBytes);
  assert.equal(report.summary.totalMiB, 30.5);
  assert.equal(
    report.summary.freeTierPct,
    Math.round((expectedTotalBytes / R2_FREE_TIER_BYTES) * 100 * 1000) / 1000
  );
  assert.equal(report.summary.masterCount, 2);
  assert.equal(report.summary.masterMiB, 23);
  assert.equal(report.summary.reclaimableCount, 3); // failed master (5) + orphan ref (1) + legacy sheet (4)
  assert.equal(report.summary.reclaimableMiB, 10);
  assert.equal(report.summary.uniqueUsersInR2, 2);

  // Master buckets: one 18 MiB (>15 MB), one 5 MiB (3-8 MB)
  const gt15 = report.masterSizeBuckets.find((b) => b.id === "gt_15mb");
  const b3to8 = report.masterSizeBuckets.find((b) => b.id === "3_to_8mb");
  assert.equal(gt15.count, 1);
  assert.equal(b3to8.count, 1);

  // DB summary & broken links
  assert.equal(report.db.totalPacks, 4);
  assert.equal(report.db.packStatusCounts.COMPLETED, 3);
  assert.equal(report.db.packStatusCounts.FAILED, 1);
  assert.equal(report.db.inlineDataUris.masters, 1);
  assert.equal(report.db.inlineDataUris.references, 1);
  assert.equal(report.db.brokenLinks.missingMasterCount, 1);
  assert.equal(report.db.brokenLinks.missingRefCount, 1);

  // Redaction checks: raw userIds must NOT appear anywhere in redacted report or formatted text
  const serialized = JSON.stringify(report);
  const formatted = formatReport(report);
  for (const rawUid of ["secret-user-1", "secret-user-2", "secret-user-3", "secret-user-4"]) {
    assert.ok(!serialized.includes(rawUid), `Raw userId ${rawUid} leaked into JSON report`);
    assert.ok(!formatted.includes(rawUid), `Raw userId ${rawUid} leaked into text report`);
  }
  assert.equal(
    report.topLargest[0].key,
    `packs/${anonymizeUserId("secret-user-1")}/${PACK_ACTIVE}/master.png`
  );
  assert.equal(report.topLargest.length, 3);

  // With includeKeys=true, raw keys appear
  const rawReport = analyzeR2Inventory({ objects, packs, topN: 2, includeKeys: true });
  assert.equal(rawReport.topLargest[0].key, `packs/secret-user-1/${PACK_ACTIVE}/master.png`);
  assert.equal(
    rawReport.db.brokenLinks.missingMasters[0].key,
    `packs/secret-user-3/${PACK_BROKEN}/master.png`
  );
});

test("empty R2 bucket with DB reconciliation formats cleanly without crashing", () => {
  const report = analyzeR2Inventory({
    objects: [],
    packs: [
      {
        id: PACK_ACTIVE,
        user_id: "u1",
        status: "COMPLETED",
        grid_size: "3x3",
        master_image_key: `https://sticker.jeremyxie.com/media/packs/u1/${PACK_ACTIVE}/master.png`,
        reference_keys: [],
      },
    ],
    meta: { r2Backend: "json-fixture", bucketName: "sticker" },
  });

  assert.equal(report.summary.totalObjects, 0);
  assert.equal(report.summary.totalBytes, 0);
  assert.equal(report.summary.reclaimableBytes, 0);
  assert.equal(report.summary.reclaimablePctBytes, 0);
  assert.equal(report.db.brokenLinks.missingMasterCount, 1);

  const formatted = formatReport(report);
  assert.match(formatted, /0\.00% of bucket/);
  assert.match(formatted, /missing master/);
});

test("redactR2Key redacts refs/ and packs/ userId deterministically and redacts knownUserIds in legacy keys", () => {
  const r1 = redactR2Key("refs/alice-123/file.jpg");
  const r2 = redactR2Key("packs/alice-123/pack-9/master.png");
  const tag = anonymizeUserId("alice-123");
  assert.equal(r1, `refs/${tag}/file.jpg`);
  assert.equal(r2, `packs/${tag}/pack-9/master.png`);
  assert.equal(
    redactR2Key("animations/alice-123/old/frame.webp", new Set(["alice-123"])),
    `animations/${tag}/old/frame.webp`
  );
  assert.equal(redactR2Key("misc/file.png"), "misc/file.png");
  assert.equal(extractFileExtension("packs/u/p/master.PNG"), ".png");
  assert.equal(extractFileExtension("no-ext-file"), "(none)");
});

test("sanitizeErrorMessage strips credentials from URLs and explicit secret strings", () => {
  const err = sanitizeErrorMessage(
    "connect failed for postgres://admin:supersecretpass@ep-cool.neon.tech/neondb with token cf_tok_1234567890",
    ["cf_tok_1234567890", "postgres://admin:supersecretpass@ep-cool.neon.tech/neondb"]
  );
  assert.ok(!err.includes("supersecretpass"));
  assert.ok(!err.includes("cf_tok_1234567890"));
});

test("Cloudflare REST API backend paginates defensively across array and result.objects shapes using GET only", async () => {
  const seenRequests = [];
  const pages = [
    // Page 1: result is an array, result_info has is_truncated + cursor
    {
      success: true,
      result: [
        {
          key: "refs/u1/a.jpg",
          size: 1234,
          uploaded: "2026-12-01T00:00:00Z",
          http_metadata: { contentType: "image/jpeg" },
        },
      ],
      result_info: { is_truncated: true, cursor: "cursor-page-2" },
    },
    // Page 2: result is { objects: [...] }, truncated=false
    {
      success: true,
      result: {
        objects: [
          {
            key: `packs/u1/${PACK_ACTIVE}/master.png`,
            size: 5678,
            uploaded: "2026-12-02T00:00:00Z",
            httpMetadata: { contentType: "image/png" },
          },
        ],
      },
      result_info: { is_truncated: false },
    },
  ];

  const mockFetch = async (url, init) => {
    seenRequests.push({ url, method: init.method, auth: init.headers.Authorization });
    assert.equal(init.method, "GET");
    const idx = seenRequests.length - 1;
    return {
      ok: true,
      status: 200,
      async json() {
        return pages[idx];
      },
    };
  };

  const result = await listR2ViaCloudflareApi({
    apiToken: "fake-read-token",
    accountId: "acc123",
    bucketName: "sticker",
    fetchImpl: mockFetch,
  });

  assert.equal(result.pages, 2);
  assert.equal(result.objects.length, 2);
  assert.equal(result.objects[0].contentType, "image/jpeg");
  assert.equal(result.objects[1].contentType, "image/png");
  assert.match(seenRequests[0].url, /\/accounts\/acc123\/r2\/buckets\/sticker\/objects\?per_page=1000$/);
  assert.match(seenRequests[1].url, /cursor=cursor-page-2/);
  assert.equal(seenRequests[0].auth, "Bearer fake-read-token");

  // Also test when result_info is an empty object {} while pagination lives inside result
  const nestedPages = [
    {
      success: true,
      result: {
        objects: [{ key: "refs/u2/p1.jpg", size: 100 }],
        truncated: true,
        cursor: "nested-cursor-2",
      },
      result_info: {},
    },
    {
      success: true,
      result: {
        objects: [{ key: "refs/u2/p2.jpg", size: 200 }],
        truncated: false,
      },
      result_info: {},
    },
  ];
  let nestedIdx = 0;
  const nestedResult = await listR2ViaCloudflareApi({
    apiToken: "fake-read-token",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return nestedPages[nestedIdx++];
      },
    }),
  });
  assert.equal(nestedResult.pages, 2);
  assert.equal(nestedResult.objects.length, 2);
  assert.equal(nestedResult.objects[1].key, "refs/u2/p2.jpg");
});

test("Cloudflare REST API backend detects pagination cursor loops and HTTP errors without echoing token", async () => {
  const token = "secret-cf-token-value-999";
  await assert.rejects(
    () =>
      listR2ViaCloudflareApi({
        apiToken: token,
        fetchImpl: async () => ({
          ok: false,
          status: 403,
          async json() {
            return { success: false, errors: [{ code: 10000, message: "Authentication error" }] };
          },
        }),
      }),
    (err) => {
      assert.match(err.message, /HTTP 403/);
      assert.ok(!err.message.includes(token));
      return true;
    }
  );

  await assert.rejects(
    () =>
      listR2ViaCloudflareApi({
        apiToken: token,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          async json() {
            return {
              success: true,
              result: [{ key: "refs/u/1.jpg", size: 10 }],
              result_info: { is_truncated: true, cursor: "same-cursor" },
            };
          },
        }),
      }),
    /pagination loop/i
  );
});

test("R2 S3 backend paginates ListObjectsV2Command cleanly and issues only read commands", async () => {
  const commands = [];
  const mockClient = {
    async send(cmd) {
      commands.push(cmd);
      assert.equal(cmd.constructor.name, "ListObjectsV2Command");
      if (commands.length === 1) {
        assert.equal(cmd.input.Bucket, "sticker");
        assert.equal(cmd.input.ContinuationToken, undefined);
        return {
          Contents: [
            { Key: "refs/u1/1.jpg", Size: 100, LastModified: new Date("2026-12-01T00:00:00Z") },
          ],
          IsTruncated: true,
          NextContinuationToken: "tok-2",
        };
      }
      assert.equal(cmd.input.ContinuationToken, "tok-2");
      return {
        Contents: [
          { Key: `packs/u1/${PACK_ACTIVE}/master.png`, Size: 200, LastModified: new Date("2026-12-02T00:00:00Z") },
        ],
        IsTruncated: false,
      };
    },
  };

  const result = await listR2ViaS3({
    bucketName: "sticker",
    client: mockClient,
  });

  assert.equal(result.pages, 2);
  assert.equal(result.objects.length, 2);
  assert.equal(result.objects[0].uploaded, "2026-12-01T00:00:00.000Z");
  assert.equal(result.objects[1].size, 200);
});

test("fetchStickerPacksFromNeon runs only a single read-only SELECT query", async () => {
  const queries = [];
  const fakeNeon = (url) => {
    assert.equal(url, "postgres://readonly-test");
    return {
      async query(text) {
        queries.push(text);
        return [{ id: PACK_ACTIVE, user_id: "u1", status: "COMPLETED", grid_size: "4x4" }];
      },
    };
  };

  const rows = await fetchStickerPacksFromNeon("postgres://readonly-test", {
    neonFactory: fakeNeon,
  });
  assert.equal(rows.length, 1);
  assert.equal(queries.length, 1);
  assert.match(queries[0].trim(), /^SELECT\b/i);
  assert.doesNotMatch(queries[0], /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE)\b/i);
});

test("CLI arg parsing and backend auto-detection behave as specified", () => {
  const parsed = parseArgs([
    "--r2-json",
    "r2.json",
    "--db-json=db.json",
    "--top",
    "15",
    "--json",
    "--include-keys",
    "--skip-db",
    "--bucket",
    "custom-bucket",
    "--account-id=acc-999",
  ]);
  assert.deepEqual(parsed, {
    help: false,
    json: true,
    skipDb: true,
    includeKeys: true,
    top: 15,
    r2Json: "r2.json",
    dbJson: "db.json",
    bucket: "custom-bucket",
    accountId: "acc-999",
  });

  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
  assert.throws(() => parseArgs(["--top", "-1"]), /Invalid --top/);
  assert.throws(() => parseArgs(["--r2-json"]), /requires a file path/);

  assert.deepEqual(detectR2Backend(parseArgs([]), {}), {
    type: "none",
    accountId: DEFAULT_ACCOUNT_ID,
    bucketName: DEFAULT_BUCKET_NAME,
  });
  assert.equal(
    detectR2Backend(parseArgs([]), { CLOUDFLARE_API_TOKEN: "tok" }).type,
    "cloudflare-rest"
  );
  assert.equal(
    detectR2Backend(parseArgs([]), {
      R2_ACCESS_KEY_ID: "id",
      R2_SECRET_ACCESS_KEY: "sec",
    }).type,
    "r2-s3"
  );
  assert.equal(
    detectR2Backend(parseArgs(["--r2-json", "inv.json"]), {
      CLOUDFLARE_API_TOKEN: "tok",
    }).type,
    "json-fixture"
  );
});

test("JSON fixture payload parsers accept multiple export formats", () => {
  assert.equal(parseR2JsonPayload([{ key: "a.png", size: 10 }]).length, 1);
  assert.equal(parseR2JsonPayload({ objects: [{ key: "a.png", size: 10 }] }).length, 1);
  assert.equal(parseR2JsonPayload({ result: [{ key: "a.png", size: 10 }] }).length, 1);
  assert.equal(parseR2JsonPayload({ result: { objects: [{ key: "a.png", size: 10 }] } }).length, 1);
  assert.equal(parseR2JsonPayload({ Contents: [{ Key: "a.png", Size: 10 }] }).length, 1);
  assert.throws(() => parseR2JsonPayload({ unexpected: true }), /Invalid R2 JSON/);

  assert.equal(parseDbJsonPayload([{ id: "1" }]).length, 1);
  assert.equal(parseDbJsonPayload({ packs: [{ id: "1" }] }).length, 1);
  assert.equal(parseDbJsonPayload({ rows: [{ record: { id: "1" } }] })[0].id, "1");
  assert.throws(() => parseDbJsonPayload({ unexpected: true }), /Invalid DB JSON/);
});

test("offline JSON fixture CLI run works end-to-end for both human table and --json output, and exits non-zero when unconfigured", async () => {
  const dir = await mkdtemp(join(tmpdir(), "r2-audit-test-"));
  try {
    const r2Path = join(dir, "r2.json");
    const dbPath = join(dir, "db.json");

    await writeFile(
      r2Path,
      JSON.stringify({
        result: [
          {
            key: `packs/real-user-xyz/${PACK_ACTIVE}/master.png`,
            size: 16 * MIB,
            http_metadata: { contentType: "image/png" },
          },
          {
            key: "refs/real-user-xyz/unused-ref.jpg",
            size: 2 * MIB,
            http_metadata: { contentType: "image/jpeg" },
          },
        ],
      })
    );

    await writeFile(
      dbPath,
      JSON.stringify([
        {
          id: PACK_ACTIVE,
          user_id: "real-user-xyz",
          status: "COMPLETED",
          grid_size: "4x4",
          master_image_key: `https://sticker.jeremyxie.com/media/packs/real-user-xyz/${PACK_ACTIVE}/master.png`,
          reference_keys: [],
        },
      ])
    );

    // 1. Missing credentials -> clean usage + exitCode 1
    const noCreds = await runAudit({ argv: [], env: {} });
    assert.equal(noCreds.exitCode, 1);
    assert.match(noCreds.stderr, /Workers R2 Storage:Read/);
    assert.match(noCreds.stderr, /DATABASE_URL/);

    // 2. Human-readable table output via fixture
    const tableRes = await runAudit({
      argv: ["--r2-json", r2Path, "--db-json", dbPath, "--top", "5"],
      env: {},
    });
    assert.equal(tableRes.exitCode, 0);
    assert.match(tableRes.stdout, /Reconciliation Breakdown/);
    assert.match(tableRes.stdout, /active_master/);
    assert.match(tableRes.stdout, /orphan_ref/);
    assert.match(tableRes.stdout, />15 MB \(likely 4K PNG\)/);
    assert.ok(!tableRes.stdout.includes("real-user-xyz"), "Must redact userId by default");

    // 3. Machine-readable --json output via child process (verifies isDirectRun entrypoint)
    const proc = spawnSync(
      process.execPath,
      ["scripts/audit-r2-storage.mjs", "--r2-json", r2Path, "--db-json", dbPath, "--json"],
      { encoding: "utf8", env: { PATH: process.env.PATH } }
    );
    assert.equal(proc.status, 0, proc.stderr);
    const parsed = JSON.parse(proc.stdout);
    assert.equal(parsed.meta.readOnly, true);
    assert.equal(parsed.meta.dbReconciled, true);
    assert.equal(parsed.summary.totalMiB, 18);
    assert.equal(parsed.summary.reclaimableMiB, 2);

    // 4. --skip-db skips DB even when DATABASE_URL is present
    const skipDbRes = await runAudit({
      argv: ["--r2-json", r2Path, "--skip-db", "--json"],
      env: { DATABASE_URL: "postgres://should-never-be-called" },
      neonFactory: () => assert.fail("Neon must not be called when --skip-db is passed"),
    });
    assert.equal(skipDbRes.exitCode, 0);
    assert.equal(skipDbRes.report.meta.dbReconciled, false);
    assert.equal(skipDbRes.report.db, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("static safety audit: scripts/audit-r2-storage.mjs contains zero mutating R2 calls, mutating SQL, or .env.local reads", async () => {
  const source = await readFile(
    new URL("../scripts/audit-r2-storage.mjs", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(
    source,
    /\b(PutObjectCommand|DeleteObjectCommand|DeleteObjectsCommand|CopyObjectCommand|CreateMultipartUploadCommand)\b/
  );
  assert.doesNotMatch(
    source,
    /method:\s*["'`](POST|PUT|DELETE|PATCH)["'`]/i
  );
  assert.doesNotMatch(
    source,
    /\b(DELETE\s+FROM|UPDATE\s+sticker_packs|INSERT\s+INTO|DROP\s+TABLE|ALTER\s+TABLE|TRUNCATE)\b/i
  );
  assert.doesNotMatch(source, /readFile[^;\n]*\.env/i);
});
