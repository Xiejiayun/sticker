import { CAPTION_MODES, MAX_CAPTION_LENGTH, captionLength } from "@/config/captions.mjs";
import { CAPTION_FONT_IDS, DEFAULT_CAPTION_FONT_ID } from "@/config/fonts";
import { NextResponse } from "next/server";
import { createCopy } from "@/i18n/copy";
import { loadMessages } from "@/i18n/catalog.mjs";
import { and, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import {
  checkExpectedUser,
  checkStudioMutation,
  classifyGenerationError,
  runWithWaitUntil,
} from "@/lib/studio-request";
import { getDb, stickerPacks } from "@/db";
import { getGridCreditCost } from "@/config/pricing";
import { getStylePresetById } from "@/config/styles";
import {
  getThemePackById,
  isCustomThemeId,
  resolveSlotsForGeneration,
} from "@/config/themes";
import {
  failPackAndRefundCredits,
  getCreditBalance,
  holdCreditsAndCreatePack,
  holdCreditsAndCreatePackWithRebate,
  isDeletedPack,
} from "@/lib/credits";
import { deletedPackResponse, PACK_SAVE_UNCONFIRMED, packErrorMessage } from "@/lib/pack-errors";
import { derivePackIdFromRequest, UUID_RE } from "@/lib/pack-request-id";
import {
  decodePackCursor,
  encodePackCursor,
  escapeLikePattern,
  findMatchingPresetIds,
  normalizePackPageLimit,
  normalizePackStatusFilter,
} from "@/lib/packs-list";
import {
  deletePackThumb,
  deleteR2Object,
  getLookSheetImage,
  getObjectReadUrl,
  getPackThumbReadUrl,
  getReferenceImage,
  isOwnedLookSheetUrl,
  isOwnedReferenceUrl,
  isR2Configured,
  uploadBufferToR2,
} from "@/lib/r2";
import { enhanceSubjectDescription } from "@/lib/prompt/enhancer";
import { buildStickerGridPrompt } from "@/lib/prompt/builder";
import { getImageProvider } from "@/lib/ai/factory";
import type { GenerateGridRequest, GenerateGridResult, ReferenceImageInput } from "@/lib/ai/types";

const STALE_PACK_MS = 6 * 60 * 1000;
const STALE_PACK_ERROR_MESSAGE = "Generation timed out and credits were refunded";

function fallbackClassifyGenerationError(
  err: unknown,
  options: { aborted: boolean; abortedMessage: string; fallbackMessage: string }
): { status: number; code: string; message: string } {
  if (typeof classifyGenerationError === "function") {
    return classifyGenerationError(err, options);
  }
  if (options.aborted) {
    return { status: 504, code: "UPSTREAM_TIMEOUT", message: options.abortedMessage };
  }
  const errObj = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const code = typeof errObj?.code === "string" ? errObj.code : "UPSTREAM_UNAVAILABLE";
  const rawMessage =
    typeof errObj?.userMessage === "string"
      ? errObj.userMessage
      : err instanceof Error
        ? err.message
        : options.fallbackMessage;
  const message = rawMessage.split(/\r?\n\s*at\s+/)[0].replace(/\s+/g, " ").trim().slice(0, 300) || options.fallbackMessage;
  const status =
    code === "UPSTREAM_TIMEOUT"
      ? 504
      : code === "UPSTREAM_RATE_LIMITED"
        ? 429
        : code === "UPSTREAM_CONTENT_POLICY"
          ? 422
          : code === "REFERENCE_MISSING"
            ? 400
            : 502;
  return { status, code, message };
}

async function fallbackRunWithWaitUntil<T>(
  task: () => Promise<T>,
  label: string,
  retries = 1
): Promise<T | null> {
  if (typeof runWithWaitUntil === "function") {
    return runWithWaitUntil(task, label, retries);
  }
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await task();
    } catch (err) {
      if (attempt < retries) continue;
      console.error(`[${label}] Failed`, err instanceof Error ? err.name : typeof err);
      return null;
    }
  }
  return null;
}

function resolveGridResolution(): GenerateGridRequest["resolution"] {
  const configured = process.env.AI_IMAGE_RESOLUTION?.trim().toUpperCase();
  if (configured === "4K") return "4K";
  if (configured === "1K") return "1K";
  return "2K";
}

function extensionForMasterMime(mimeType: GenerateGridResult["mimeType"]): "webp" | "svg" | "jpg" | "png" {
  switch (mimeType) {
    case "image/webp":
      return "webp";
    case "image/jpeg":
      return "jpg";
    case "image/svg+xml":
      return "svg";
    default:
      return "png";
  }
}

async function signReferenceImages<T extends { url: string }>(
  references: T[] | null | undefined
): Promise<Array<T & { previewUrl: string }>> {
  return Promise.all(
    (references ?? []).map(async (ref) => ({
      ...ref,
      previewUrl: await getObjectReadUrl(ref.url),
    }))
  );
}

const CreatePackSchema = z.object({
  clientRequestId: z.string().regex(UUID_RE).optional(),
  expectedUserId: z.string().min(1).optional(),
  expectedCreditCost: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  gridSize: z.enum(["3x3", "4x4"]),
  styleId: z.string().min(1),
  themeId: z.string().min(1),
  captionMode: z.enum(CAPTION_MODES),
  captionFontId: z.enum(CAPTION_FONT_IDS).optional().default(DEFAULT_CAPTION_FONT_ID),
  poseVariant: z.number().int().min(0).max(10).optional().default(0),
  userPrompt: z.string().max(600).default(""),
  slots: z
    .array(
      z.object({
        index: z.number().int().min(0).max(15),
        // Edited captions are embedded in derived pose text. Allow its wrapper
        // above the caption's raw size cap; resolution still validates/rebuilds poses.
        pose: z.string().max(4096),
        poseZh: z.string().max(4096).optional(),
        caption: z.string().max(2048).refine((value) => captionLength(value) <= MAX_CAPTION_LENGTH, "Caption is too long"),
        sourceThemeId: z.string().max(64).optional(),
        sourceSlotIndex: z.number().int().min(0).max(15).optional(),
        sourceVariantIndex: z.number().int().min(0).optional(),
        customPose: z.string().max(60).optional(),
      })
    )
    .optional(),
  references: z
    .array(
      z.object({
        url: z.string().url().max(2048),
        role: z.enum(["character_anchor", "character", "pet", "outfit", "prop"]),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
      })
    )
    .max(5)
    .refine(
      (refs) => refs.filter((r) => r.role === "character_anchor").length <= 1,
      "At most one character anchor is allowed"
    )
    .default([]),
  rebateLookId: z.string().regex(UUID_RE).optional(),
});

export async function GET(request: Request) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const limit = normalizePackPageLimit(params.get("limit"), 24);
  const statusFilter = normalizePackStatusFilter(params.get("status"));
  const searchQuery = (params.get("q") ?? "").trim().slice(0, 120);
  const rawCursor = params.get("cursor")?.trim() ?? "";

  let cursor = null;
  if (rawCursor) {
    cursor = decodePackCursor(rawCursor);
    if (!cursor) {
      return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
    }
  }

  const filterClauses: SQL[] = [eq(stickerPacks.userId, session.user.id)];
  if (statusFilter === "COMPLETED") {
    filterClauses.push(eq(stickerPacks.status, "COMPLETED"));
  } else if (statusFilter === "OTHER") {
    filterClauses.push(ne(stickerPacks.status, "COMPLETED"));
  }

  if (searchQuery) {
    const likePattern = `%${escapeLikePattern(searchQuery)}%`;
    const copy = createCopy(await loadMessages(params.get("locale")));
    const { styleIds, themeIds } = findMatchingPresetIds(searchQuery, copy);
    const searchBranches: SQL[] = [
      sql`${stickerPacks.userPrompt} ilike ${likePattern} escape '\\'`,
      sql`${stickerPacks.styleId} ilike ${likePattern} escape '\\'`,
      sql`${stickerPacks.themeId} ilike ${likePattern} escape '\\'`,
    ];
    if (styleIds.length > 0) {
      searchBranches.push(inArray(stickerPacks.styleId, styleIds));
    }
    if (themeIds.length > 0) {
      searchBranches.push(inArray(stickerPacks.themeId, themeIds));
    }
    filterClauses.push(or(...searchBranches)!);
  }

  const pageClauses: SQL[] = [...filterClauses];
  if (cursor) {
    pageClauses.push(
      sql`(${stickerPacks.createdAt}, ${stickerPacks.id}) < (${cursor.createdAtMicro}::timestamp, ${cursor.id}::uuid)`
    );
  }

  const db = getDb();
  const isUnfiltered = statusFilter === "ALL" && !searchQuery;
  const pageQuery = db
    .select({
      id: stickerPacks.id,
      status: stickerPacks.status,
      gridSize: stickerPacks.gridSize,
      styleId: stickerPacks.styleId,
      themeId: stickerPacks.themeId,
      userPrompt: stickerPacks.userPrompt,
      creditsCost: stickerPacks.creditsCost,
      createdAt: stickerPacks.createdAt,
      createdAtCursor: sql<string>`to_char(${stickerPacks.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      masterImageUrl: stickerPacks.masterImageUrl,
    })
    .from(stickerPacks)
    .where(and(...pageClauses))
    .orderBy(desc(stickerPacks.createdAt), desc(stickerPacks.id))
    .limit(limit + 1);

  const includeCounts = !cursor;
  const [rows, totalRows, filteredRows] = await Promise.all([
    pageQuery,
    includeCounts
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(stickerPacks)
          .where(eq(stickerPacks.userId, session.user.id))
      : Promise.resolve(null),
    !includeCounts || isUnfiltered
      ? Promise.resolve(null)
      : db
          .select({ count: sql<number>`count(*)::int` })
          .from(stickerPacks)
          .where(and(...filterClauses)),
  ]);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow ? encodePackCursor(lastRow.createdAtCursor, lastRow.id) : null;

  const nowMs = Date.now();
  const packs = await Promise.all(
    pageRows.map(async (row) => {
      let status = row.status;
      const createdAtMs =
        row.createdAt instanceof Date
          ? row.createdAt.getTime()
          : typeof row.createdAt === "string"
            ? Date.parse(row.createdAt)
            : NaN;
      if (
        (status === "PENDING" || status === "PROCESSING") &&
        Number.isFinite(createdAtMs) &&
        nowMs - createdAtMs > STALE_PACK_MS &&
        typeof failPackAndRefundCredits === "function"
      ) {
        const healed = await fallbackRunWithWaitUntil(
          () =>
            failPackAndRefundCredits({
              packId: row.id,
              userId: session.user.id,
              creditsCost: row.creditsCost,
              errorMessage: STALE_PACK_ERROR_MESSAGE,
              refundNote: `Auto refund for timed out pack ${row.id}`,
            }),
          `pack:${row.id}:stale-refund`
        );
        if (healed?.refunded) {
          status = "FAILED";
        }
      }

      let masterImageUrl: string | null = null;
      let thumbImageUrl: string | null = null;
      if (row.masterImageUrl) {
        [masterImageUrl, thumbImageUrl] = await Promise.all([
          getObjectReadUrl(row.masterImageUrl).catch(() => null),
          typeof getPackThumbReadUrl === "function"
            ? getPackThumbReadUrl(row.masterImageUrl).catch(() => null)
            : Promise.resolve(null),
        ]);
      }
      return {
        id: row.id,
        status,
        gridSize: row.gridSize,
        styleId: row.styleId,
        themeId: row.themeId,
        userPrompt: row.userPrompt,
        masterImageUrl,
        thumbImageUrl,
        creditsCost: row.creditsCost,
        createdAt: row.createdAt,
      };
    })
  );

  const totalCount =
    totalRows !== null ? Number(totalRows[0]?.count ?? packs.length) : undefined;
  const filteredCount =
    !includeCounts
      ? undefined
      : filteredRows === null
        ? totalCount
        : Number(filteredRows[0]?.count ?? packs.length);

  return NextResponse.json({
    packs,
    nextCursor,
    hasMore,
    ...(totalCount !== undefined ? { totalCount } : {}),
    ...(filteredCount !== undefined ? { filteredCount } : {}),
  });
}

export async function POST(request: Request) {
  const session = await getServerSession(request.headers, { disableCookieCache: true });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const failure = checkStudioMutation(request);
  if (failure) return failure;

  const body = await request.json().catch(() => null);
  const parsed = CreatePackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const accountFailure = checkExpectedUser(session.user.id, parsed.data.expectedUserId);
  if (accountFailure) return accountFailure;

  const data = parsed.data;
  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }
  const userId = session.user.id;
  for (const reference of data.references) {
    const owned =
      isOwnedReferenceUrl(reference.url, userId) ||
      (reference.role === "character_anchor" &&
        typeof isOwnedLookSheetUrl === "function" &&
        isOwnedLookSheetUrl(reference.url, userId));
    if (!owned) {
      return NextResponse.json(
        { error: "Invalid or unavailable reference image", code: "REFERENCE_MISSING" },
        { status: 400 }
      );
    }
  }
  if (!getStylePresetById(data.styleId)) {
    return NextResponse.json({ error: "Invalid styleId" }, { status: 400 });
  }
  const theme = getThemePackById(data.themeId);
  if (!theme && !isCustomThemeId(data.themeId)) {
    return NextResponse.json({ error: "Invalid themeId" }, { status: 400 });
  }

  if (!data.userPrompt.trim() && data.references.length === 0) {
    return NextResponse.json(
      { error: "Please provide a character description or at least one reference photo." },
      { status: 400 }
    );
  }

  const slotsConfig = resolveSlotsForGeneration({
    themeId: data.themeId,
    gridSize: data.gridSize,
    captionMode: data.captionMode,
    slots: data.slots,
    poseVariant: data.poseVariant,
  });

  const baseCreditsCost = getGridCreditCost(data.gridSize);
  let effectiveCreditsCost = baseCreditsCost;
  let rebateApplied = 0;
  const packId = data.clientRequestId
    ? await derivePackIdFromRequest(userId, data.clientRequestId)
    : crypto.randomUUID();
  const db = getDb();
  const trimmedPrompt = data.userPrompt.trim();

  async function discardUploadedMaster(url: string) {
    // A background thumbnail may still be rendering. Its post-write check must see the deletion.
    await deleteR2Object(url);
    if (typeof deletePackThumb === "function") await deletePackThumb(userId, packId);
  }

  async function findExistingOwnedPack() {
    const rows = await db
      .select({
        id: stickerPacks.id,
        status: stickerPacks.status,
        gridSize: stickerPacks.gridSize,
        styleId: stickerPacks.styleId,
        themeId: stickerPacks.themeId,
        captionMode: stickerPacks.captionMode,
        userPrompt: stickerPacks.userPrompt,
        slotsConfig: stickerPacks.slotsConfig,
        referenceImages: stickerPacks.referenceImages,
        masterImageUrl: stickerPacks.masterImageUrl,
        errorMessage: stickerPacks.errorMessage,
        creditsCost: stickerPacks.creditsCost,
        createdAt: stickerPacks.createdAt,
      })
      .from(stickerPacks)
      .where(and(eq(stickerPacks.id, packId), eq(stickerPacks.userId, userId)))
      .limit(1);
    const pack = rows[0];
    return pack ? { ...pack, errorMessage: packErrorMessage(pack.errorMessage) } : null;
  }

  async function buildDeduplicatedResponse(
    existingInput: NonNullable<Awaited<ReturnType<typeof findExistingOwnedPack>>>
  ) {
    let existing = existingInput;
    const createdAtMs =
      existing.createdAt instanceof Date
        ? existing.createdAt.getTime()
        : typeof existing.createdAt === "string"
          ? Date.parse(existing.createdAt)
          : NaN;
    const isStale =
      (existing.status === "PENDING" || existing.status === "PROCESSING") &&
      Number.isFinite(createdAtMs) &&
      Date.now() - createdAtMs > STALE_PACK_MS;

    let preloadedBalance: number | null = null;
    if (isStale) {
      const healed = await fallbackRunWithWaitUntil(
        () =>
          failPackAndRefundCredits({
            packId: existing.id,
            userId,
            creditsCost: existing.creditsCost,
            errorMessage: STALE_PACK_ERROR_MESSAGE,
            refundNote: `Auto refund for timed out pack ${existing.id}`,
          }),
        `pack:${existing.id}:stale-refund`
      );
      if (healed) {
        preloadedBalance = healed.balance;
        if (healed.refunded) {
          existing = {
            ...existing,
            status: "FAILED",
            errorMessage: STALE_PACK_ERROR_MESSAGE,
          };
        } else {
          const refreshed = await findExistingOwnedPack().catch(() => null);
          if (refreshed) existing = refreshed;
        }
      }
    }

    const [remainingBalance, readUrl, signedRefs] = await Promise.all([
      preloadedBalance !== null ? Promise.resolve(preloadedBalance) : getCreditBalance(userId),
      existing.masterImageUrl ? getObjectReadUrl(existing.masterImageUrl) : Promise.resolve(null),
      signReferenceImages(existing.referenceImages),
    ]);
    const httpStatus =
      existing.status === "PENDING" || existing.status === "PROCESSING" ? 202 : 200;
    const createdAtIso =
      existing.createdAt instanceof Date
        ? existing.createdAt.toISOString()
        : typeof existing.createdAt === "string"
          ? existing.createdAt
          : new Date().toISOString();
    return NextResponse.json(
      {
        packId: existing.id,
        status: existing.status,
        deduplicated: true,
        creditsCost: existing.creditsCost,
        remainingBalance,
        ...(existing.status === "FAILED" && existing.errorMessage
          ? { error: existing.errorMessage }
          : {}),
        pack: {
          id: existing.id,
          status: existing.status,
          masterImageUrl: readUrl,
          errorMessage: existing.errorMessage,
          gridSize: existing.gridSize,
          styleId: existing.styleId ?? data.styleId,
          themeId: existing.themeId ?? data.themeId,
          captionMode: existing.captionMode ?? data.captionMode,
          userPrompt: existing.userPrompt ?? trimmedPrompt,
          slotsConfig: existing.slotsConfig ?? slotsConfig,
          referenceImages: signedRefs,
          creditsCost: existing.creditsCost,
          createdAt: createdAtIso,
        },
      },
      { status: httpStatus }
    );
  }

  async function loadReferenceBlob(ref: (typeof data.references)[number]): Promise<Blob | null> {
    try {
      if (
        ref.role === "character_anchor" &&
        typeof isOwnedLookSheetUrl === "function" &&
        typeof getLookSheetImage === "function" &&
        isOwnedLookSheetUrl(ref.url, userId)
      ) {
        return await getLookSheetImage(ref.url, userId);
      }
      return await getReferenceImage(ref.url, userId);
    } catch {
      return null;
    }
  }

  // Check clientRequestId deduplication BEFORE validating references so recovering
  // an already-created pack succeeds even if a reference was deleted later.
  if (data.clientRequestId) {
    const existingPack = await findExistingOwnedPack();
    if (existingPack) {
      return buildDeduplicatedResponse(existingPack);
    }
  }

  // Keep the normal submission path to one initial lookup. A failed retry
  // might instead be an accepted request or one whose pack was deleted.
  async function recoverPackRequest() {
    if (!data.clientRequestId) return null;
    const existing = await findExistingOwnedPack();
    if (existing) return buildDeduplicatedResponse(existing);
    return await isDeletedPack(userId, packId) ? deletedPackResponse(packId) : null;
  }

  function changedQuote(creditCost: number, rebateAmount: number) {
    return NextResponse.json(
      { error: "Pack price changed", code: "CREDIT_COST_CHANGED", creditCost, baseCreditCost: baseCreditsCost, rebateAmount },
      { status: 409 }
    );
  }

  if (!data.rebateLookId && data.expectedCreditCost !== undefined && data.expectedCreditCost !== baseCreditsCost) {
    return (await recoverPackRequest()) ?? changedQuote(baseCreditsCost, 0);
  }

  // Load reference blobs directly in a single parallel pass (eliminating the
  // redundant R2 bucket.head() + bucket.get() double-read per reference).
  const refLoadResults = await Promise.all(
    data.references.map(async (ref) => {
      const blob = await loadReferenceBlob(ref);
      return { ref, blob };
    })
  );
  if (refLoadResults.some((item) => item.blob === null)) {
    const recovered = await recoverPackRequest();
    if (recovered) return recovered;
    return NextResponse.json(
      { error: "Invalid or unavailable reference image", code: "REFERENCE_MISSING" },
      { status: 400 }
    );
  }
  const resolvedRefs: ReferenceImageInput[] = refLoadResults.map((item) => ({
    image: item.blob!,
    role: item.ref.role,
  }));

  // 1. Atomically hold credits (applying any eligible lookbook rebate), insert pack
  // directly as PROCESSING, and record HOLD ledger entry (eliminating the extra
  // PENDING -> PROCESSING DB roundtrip and the PENDING vs FAILED race).
  const createdAt = new Date();
  const holdInput = {
    packId,
    userId,
    gridSize: data.gridSize,
    styleId: data.styleId,
    themeId: data.themeId,
    captionMode: data.captionMode,
    userPrompt: trimmedPrompt,
    slotsConfig,
    referenceImages: data.references,
    creditsCost: baseCreditsCost,
    holdNote: `Generate ${data.gridSize} sticker pack (${data.styleId})`,
    initialStatus: "PROCESSING" as const,
  };
  let remainingBalance: number | null;
  try {
    if (data.rebateLookId) {
      const held = await holdCreditsAndCreatePackWithRebate({
        ...holdInput,
        rebateLookId: data.rebateLookId,
        expectedCreditCost: data.expectedCreditCost,
      });
      if (held && "priceChanged" in held) {
        return (await recoverPackRequest()) ?? changedQuote(held.creditsCost, held.rebateAmount);
      }
      remainingBalance = held ? held.balance : null;
      if (held) {
        effectiveCreditsCost = held.creditsCost;
        rebateApplied = held.rebateApplied;
      }
    } else {
      remainingBalance = await holdCreditsAndCreatePack(holdInput);
    }
  } catch (err) {
    // Handle concurrent duplicate POST with the same clientRequestId cleanly without double-charging.
    if (data.clientRequestId) {
      const recovered = await fallbackRunWithWaitUntil(recoverPackRequest, `pack:${packId}:recover-hold`, 0);
      if (recovered) return recovered;
    }
    console.error(`[pack:${packId}] Failed to create sticker pack record`, err instanceof Error ? err.name : typeof err);
    return NextResponse.json(
      { error: "Failed to create sticker pack" },
      { status: 500 }
    );
  }

  if (remainingBalance === null) {
    // A concurrent submission can spend the last credits after our first
    // lookup. In that case the wallet update stops before the unique insert.
    const recovered = await recoverPackRequest();
    if (recovered) return recovered;
    return NextResponse.json(
      { error: "Insufficient credits", code: "INSUFFICIENT_CREDITS" },
      { status: 402 }
    );
  }

  // Keep the HTTP request open. after()/waitUntil() is cancelled 30 seconds
  // after a response on Workers, even while the image provider is still working.
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5 * 60 * 1000)]);
  return await (async () => {
    const startedAt = Date.now();
    let uploadedMasterUrl: string | null = null;
    let completionAttempted = false;
    try {
      const referenceRoles = data.references.map((r) => r.role);
      const enhancedDesc = await enhanceSubjectDescription(data.userPrompt, signal, {
        referenceRoles,
      });
      signal.throwIfAborted();
      const prepMs = Date.now() - startedAt;

      const provider = getImageProvider();
      const resolution = resolveGridResolution();
      const transparentBackground =
        typeof provider.supportsTransparentBackground === "function"
          ? Boolean(provider.supportsTransparentBackground())
          : Boolean(provider.nativeTransparentBackground);
      const promptInput = {
        styleId: data.styleId,
        storyMode: theme?.storyMode,
        faceCloseUp: theme?.faceCloseUp,
        gridSize: data.gridSize,
        captionMode: data.captionMode,
        captionFontId: data.captionFontId,
        subjectDescription: enhancedDesc,
        slots: slotsConfig,
        referenceRoles,
      };
      const finalPrompt = buildStickerGridPrompt({
        ...promptInput,
        transparentBackground,
      });
      const opaqueFallbackPrompt = transparentBackground
        ? buildStickerGridPrompt({ ...promptInput, transparentBackground: false })
        : undefined;

      const aiStartedAt = Date.now();
      const result = await provider.generateGrid({
        signal,
        prompt: finalPrompt,
        aspectRatio: "1:1",
        resolution,
        gridSize: data.gridSize,
        referenceImages: resolvedRefs,
        slotsPreview: slotsConfig.map((s) => ({ index: s.index, caption: s.caption })),
        ...(transparentBackground
          ? { background: "transparent" as const, opaqueFallbackPrompt }
          : {}),
      });
      const aiMs = Date.now() - aiStartedAt;

      signal.throwIfAborted();
      const storageStartedAt = Date.now();
      const ext = extensionForMasterMime(result.mimeType);
      const masterImageUrl = await uploadBufferToR2({
        key: `packs/${userId}/${packId}/master.${ext}`,
        body: result.imageBytes,
        contentType: result.mimeType,
      });
      uploadedMasterUrl = masterImageUrl;

      // Sign read URLs (pure local HMAC, <1ms) BEFORE persisting COMPLETED so a signing
      // error can never trigger R2 deletion after DB already committed COMPLETED.
      const [readUrl, signedRefs] = await Promise.all([
        getObjectReadUrl(masterImageUrl),
        signReferenceImages(data.references),
      ]);

      // Guard COMPLETED transition so a late completion can never overwrite a pack
      // that was already marked FAILED and refunded (e.g. by stale recovery or admin).
      const updateWhere = db
        .update(stickerPacks)
        .set({
          status: "COMPLETED",
          finalPrompt,
          masterImageUrl,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(stickerPacks.id, packId),
            inArray(stickerPacks.status, ["PENDING", "PROCESSING"])
          )
        );

      completionAttempted = true;
      const updatedRows =
        typeof (updateWhere as { returning?: unknown }).returning === "function"
          ? await (
              updateWhere as unknown as {
                returning: (fields: { id: typeof stickerPacks.id }) => Promise<Array<{ id: string }>>;
              }
            ).returning({ id: stickerPacks.id })
          : (await updateWhere, [{ id: packId }]);

      if (Array.isArray(updatedRows) && updatedRows.length === 0) {
        // A replay of a committed UPDATE also matches zero rows. Check before deleting its sheet.
        const current = await findExistingOwnedPack();
        if (current && current.status !== "FAILED") return await buildDeduplicatedResponse(current);
        uploadedMasterUrl = null;
        await fallbackRunWithWaitUntil(
          () => discardUploadedMaster(masterImageUrl),
          `pack:${packId}:conflict-master-cleanup`
        );
        if (current) {
          const currentBalance = await getCreditBalance(userId).catch(() => remainingBalance);
          const currentReadUrl = current.masterImageUrl
            ? await getObjectReadUrl(current.masterImageUrl).catch(() => null)
            : null;
          const currentSignedRefs = await signReferenceImages(current.referenceImages).catch(
            () => []
          );
          const currentCreatedAtIso =
            current.createdAt instanceof Date
              ? current.createdAt.toISOString()
              : typeof current.createdAt === "string"
                ? current.createdAt
                : createdAt.toISOString();
          return NextResponse.json(
            {
              packId: current.id,
              status: current.status,
              creditsCost: current.creditsCost,
              rebateApplied: 0,
              remainingBalance: currentBalance,
              error: current.errorMessage ?? "Pack was already finalized before completion",
              code: "UPSTREAM_TIMEOUT",
              pack: {
                id: current.id,
                status: current.status,
                masterImageUrl: currentReadUrl,
                errorMessage: current.errorMessage,
                gridSize: current.gridSize,
                styleId: current.styleId ?? data.styleId,
                themeId: current.themeId ?? data.themeId,
                captionMode: current.captionMode ?? data.captionMode,
                userPrompt: current.userPrompt ?? trimmedPrompt,
                slotsConfig: current.slotsConfig ?? slotsConfig,
                referenceImages: currentSignedRefs,
                creditsCost: current.creditsCost,
                createdAt: currentCreatedAtIso,
              },
            },
            { status: 409 }
          );
        }
        return NextResponse.json(
          {
            packId,
            status: "FAILED",
            error: "Pack was already finalized before completion",
            code: "UPSTREAM_TIMEOUT",
          },
          { status: 409 }
        );
      }

      uploadedMasterUrl = null; // The completed pack now owns the object.
      const storageMs = Date.now() - storageStartedAt;
      const totalMs = Date.now() - startedAt;
      console.info(
        `[pack:${packId}] Completed grid=${data.gridSize} res=${resolution} refs=${resolvedRefs.length} prep=${prepMs}ms ai=${aiMs}ms storage=${storageMs}ms total=${totalMs}ms`
      );

      return NextResponse.json(
        {
          packId,
          status: "COMPLETED",
          creditsCost: effectiveCreditsCost,
          rebateApplied,
          remainingBalance,
          pack: {
            id: packId,
            status: "COMPLETED",
            masterImageUrl: readUrl,
            errorMessage: null,
            gridSize: data.gridSize,
            styleId: data.styleId,
            themeId: data.themeId,
            captionMode: data.captionMode,
            userPrompt: trimmedPrompt,
            slotsConfig,
            referenceImages: signedRefs,
            creditsCost: effectiveCreditsCost,
            createdAt: createdAt.toISOString(),
          },
        },
        {
          status: 201,
          headers: {
            "Server-Timing": `prep;dur=${prepMs}, ai;dur=${aiMs}, storage;dur=${storageMs}, total;dur=${totalMs}`,
          },
        }
      );
    } catch (err) {
      // A driver error can include SQL and the full prompt. Never persist it as a provider message.
      const classified = completionAttempted
        ? { status: 502, code: "GENERATION_FAILED", message: PACK_SAVE_UNCONFIRMED }
        : fallbackClassifyGenerationError(err, {
            aborted: signal.aborted,
            abortedMessage: "Generation timed out or the connection was closed. Please try again.",
            fallbackMessage: "Generation failed",
          });
      const stage = completionAttempted ? "Completion unconfirmed" : "Generation failed";
      console.error(`[pack:${packId}] ${stage} (${classified.code})`, err instanceof Error ? err.name : typeof err);

      // The guarded refund waits for an in-flight completion on the same row.
      const refundResult = await fallbackRunWithWaitUntil(
        () =>
          failPackAndRefundCredits({
            packId,
            userId,
            creditsCost: effectiveCreditsCost,
            errorMessage: classified.message,
            refundNote: `Auto refund for failed pack ${packId}`,
          }),
        `pack:${packId}:fail-and-refund`
      );

      if (uploadedMasterUrl) {
        // A rejected promise cannot tell us if PostgreSQL committed the UPDATE.
        // Preserve both objects while the outcome is unknown. A retry checks this same ID.
        const uncertain = completionAttempted && !refundResult?.refunded;
        const current = uncertain
          ? await fallbackRunWithWaitUntil(findExistingOwnedPack, `pack:${packId}:check-completion`, 0)
          : null;
        if (current?.status === "COMPLETED") {
          const recovered = await fallbackRunWithWaitUntil(
            () => buildDeduplicatedResponse(current),
            `pack:${packId}:recover-completion`,
            0
          );
          if (recovered) return recovered;
        }
        if (!uncertain || current?.status === "FAILED") {
          const orphanUrl = uploadedMasterUrl;
          await fallbackRunWithWaitUntil(
            () => discardUploadedMaster(orphanUrl),
            `pack:${packId}:master-cleanup`,
            0
          );
        }
      }

      if (!refundResult?.refunded) {
        return NextResponse.json(
          {
            packId,
            status: "FAILED",
            refundPending: true,
            creditsCost: effectiveCreditsCost,
            error: classified.message,
            code: classified.code,
          },
          { status: classified.status }
        );
      }

      return NextResponse.json(
        {
          packId,
          status: "FAILED",
          creditsCost: effectiveCreditsCost,
          rebateApplied: 0,
          remainingBalance: refundResult.balance,
          error: classified.message,
          code: classified.code,
          pack: {
            id: packId,
            status: "FAILED",
            masterImageUrl: null,
            errorMessage: classified.message,
            gridSize: data.gridSize,
            styleId: data.styleId,
            themeId: data.themeId,
            captionMode: data.captionMode,
            userPrompt: trimmedPrompt,
            slotsConfig,
            referenceImages: [],
            creditsCost: effectiveCreditsCost,
            createdAt: createdAt.toISOString(),
          },
        },
        { status: classified.status }
      );
    }
  })();
}
