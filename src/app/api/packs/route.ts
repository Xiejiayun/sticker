import { CAPTION_MODES, MAX_CAPTION_LENGTH, captionLength } from "@/config/captions.mjs";
import { CAPTION_FONT_IDS, DEFAULT_CAPTION_FONT_ID } from "@/config/fonts";
import { NextResponse } from "next/server";
import { createCopy } from "@/i18n/copy";
import { loadMessages } from "@/i18n/catalog.mjs";
import { and, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import { checkStudioMutation } from "@/lib/studio-request";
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
} from "@/lib/credits";
import { derivePackIdFromRequest, UUID_RE } from "@/lib/pack-request-id";
import {
  decodePackCursor,
  encodePackCursor,
  escapeLikePattern,
  findMatchingPresetIds,
  normalizePackPageLimit,
  normalizePackStatusFilter,
} from "@/lib/packs-list";
import { deletePackThumb, deleteR2Object, getObjectReadUrl, getPackThumbReadUrl, getReferenceImage, isOwnedReferenceUrl, isR2Configured, referenceExists, uploadBufferToR2 } from "@/lib/r2";
import { enhanceSubjectDescription } from "@/lib/prompt/enhancer";
import { buildStickerGridPrompt } from "@/lib/prompt/builder";
import { getImageProvider } from "@/lib/ai/factory";
import type { GenerateGridRequest, GenerateGridResult, ReferenceImageInput } from "@/lib/ai/types";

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
  const totalCountQuery = db
    .select({ count: sql<number>`count(*)::int` })
    .from(stickerPacks)
    .where(eq(stickerPacks.userId, session.user.id));

  const [rows, totalRows, filteredRows] = await Promise.all([
    pageQuery,
    totalCountQuery,
    isUnfiltered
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

  const packs = await Promise.all(
    pageRows.map(async (row) => {
      let masterImageUrl: string | null = null;
      let thumbImageUrl: string | null = null;
      if (row.masterImageUrl) {
        [masterImageUrl, thumbImageUrl] = await Promise.all([
          getObjectReadUrl(row.masterImageUrl),
          typeof getPackThumbReadUrl === "function"
            ? getPackThumbReadUrl(row.masterImageUrl)
            : Promise.resolve(null),
        ]);
      }
      return {
        id: row.id,
        status: row.status,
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

  const totalCount = Number(totalRows[0]?.count ?? packs.length);
  const filteredCount = filteredRows === null
    ? totalCount
    : Number(filteredRows[0]?.count ?? packs.length);

  return NextResponse.json({
    packs,
    nextCursor,
    hasMore,
    totalCount,
    filteredCount,
  });
}

export async function POST(request: Request) {
  const session = await getServerSession(request.headers);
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

  const data = parsed.data;
  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }
  for (const reference of data.references) {
    if (!isOwnedReferenceUrl(reference.url, session.user.id)) {
      return NextResponse.json({ error: "Invalid or unavailable reference image" }, { status: 400 });
    }
  }
  if (!getStylePresetById(data.styleId)) {
    return NextResponse.json({ error: "Invalid styleId" }, { status: 400 });
  }
  if (!getThemePackById(data.themeId) && !isCustomThemeId(data.themeId)) {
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
  const userId = session.user.id;
  const packId = data.clientRequestId
    ? await derivePackIdFromRequest(userId, data.clientRequestId)
    : crypto.randomUUID();
  const db = getDb();
  const trimmedPrompt = data.userPrompt.trim();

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
    return rows[0] ?? null;
  }

  async function buildDeduplicatedResponse(
    existing: NonNullable<Awaited<ReturnType<typeof findExistingOwnedPack>>>
  ) {
    const [remainingBalance, readUrl, signedRefs] = await Promise.all([
      getCreditBalance(userId),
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

  const [existsList, existingPack] = await Promise.all([
    data.references.length > 0
      ? Promise.all(data.references.map((ref) => referenceExists(ref.url)))
      : Promise.resolve<boolean[]>([]),
    data.clientRequestId ? findExistingOwnedPack() : Promise.resolve(null),
  ]);

  if (existsList.some((exists) => !exists)) {
    return NextResponse.json({ error: "Invalid or unavailable reference image" }, { status: 400 });
  }
  if (existingPack) {
    return buildDeduplicatedResponse(existingPack);
  }

  // 1. Atomically hold credits (applying any eligible lookbook rebate), insert PENDING pack, and record HOLD ledger entry.
  const createdAt = new Date();
  let remainingBalance: number | null;
  try {
    if (data.rebateLookId && typeof holdCreditsAndCreatePackWithRebate === "function") {
      const held = await holdCreditsAndCreatePackWithRebate({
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
        rebateLookId: data.rebateLookId,
      });
      remainingBalance = held ? held.balance : null;
      if (held) {
        effectiveCreditsCost = held.creditsCost;
        rebateApplied = held.rebateApplied;
      }
    } else {
      remainingBalance = await holdCreditsAndCreatePack({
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
      });
    }
  } catch (err) {
    // Handle concurrent duplicate POST with the same clientRequestId cleanly without double-charging.
    if (data.clientRequestId) {
      const existing = await findExistingOwnedPack().catch(() => null);
      if (existing) {
        return buildDeduplicatedResponse(existing);
      }
    }
    console.error(`[pack:${packId}] Failed to create sticker pack record:`, err);
    return NextResponse.json(
      { error: "Failed to create sticker pack" },
      { status: 500 }
    );
  }

  if (remainingBalance === null) {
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
    try {
      const referenceRoles = data.references.map((r) => r.role);
      const [, enhancedDesc, resolvedRefs] = await Promise.all([
        db
          .update(stickerPacks)
          .set({ status: "PROCESSING", updatedAt: new Date() })
          .where(eq(stickerPacks.id, packId)),
        enhanceSubjectDescription(data.userPrompt, signal, { referenceRoles }),
        Promise.all(
          data.references.map(async (ref): Promise<ReferenceImageInput> => ({
            image: await getReferenceImage(ref.url, userId),
            role: ref.role,
          }))
        ),
      ]);
      const prepMs = Date.now() - startedAt;

      const provider = getImageProvider();
      const resolution = resolveGridResolution();
      const transparentBackground = Boolean(provider.nativeTransparentBackground);
      const promptInput = {
        styleId: data.styleId,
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

      const [readUrl, signedRefs] = await Promise.all([
        getObjectReadUrl(masterImageUrl),
        signReferenceImages(data.references),
        db
          .update(stickerPacks)
          .set({
            status: "COMPLETED",
            finalPrompt,
            masterImageUrl,
            updatedAt: new Date(),
          })
          .where(eq(stickerPacks.id, packId)),
      ]);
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
      const message = signal.aborted
        ? "Generation timed out or the connection was closed. Please try again."
        : err instanceof Error ? err.message : "Generation failed";
      console.error(`[pack:${packId}] Generation failed:`, err);

      if (uploadedMasterUrl) {
        try {
          await Promise.all([
            deleteR2Object(uploadedMasterUrl),
            typeof deletePackThumb === "function" ? deletePackThumb(userId, packId) : Promise.resolve(),
          ]);
        } catch (cleanupErr) {
          console.error(`[pack:${packId}] Best-effort master cleanup failed:`, cleanupErr);
        }
      }

      const { balance: refundedBalance } = await failPackAndRefundCredits({
        packId,
        userId,
        creditsCost: effectiveCreditsCost,
        errorMessage: message,
        refundNote: `Auto refund for failed pack ${packId}`,
      });

      return NextResponse.json(
        {
          packId,
          status: "FAILED",
          creditsCost: effectiveCreditsCost,
          rebateApplied: 0,
          remainingBalance: refundedBalance,
          error: message,
          pack: {
            id: packId,
            status: "FAILED",
            masterImageUrl: null,
            errorMessage: message,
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
        { status: signal.aborted ? 504 : 502 }
      );
    }
  })();
}
