import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import {
  checkStudioMutation,
  classifyGenerationError,
  generationFailureResponse,
  runWithWaitUntil,
} from "@/lib/studio-request";
import { getDb, stickerPacks } from "@/db";
import { getStoreAssetCreditCost } from "@/config/pricing";
import { addCredits, getAssetCreditReceipt, hasCreditHold, holdCredits } from "@/lib/credits";
import {
  deleteR2Object,
  getPackMasterImage,
  getStoreAssetReadUrl,
  isR2Configured,
  listPackStoreAssets,
  listPriorStoreAssetKeys,
  uploadPackStoreAsset,
} from "@/lib/r2";
import { getImageProvider } from "@/lib/ai/factory";
import { buildStoreAssetPrompt } from "@/lib/prompt/asset-builder";
import { PackMasterUnavailableError } from "@/lib/storage/media";
import { UUID_RE } from "@/lib/pack-request-id";

const GenerateAssetSchema = z.object({
  clientRequestId: z.string().regex(UUID_RE).optional(),
  expectedCreditCost: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  kind: z.enum(["cover", "banner", "icon", "reward_guide", "reward_thanks"]),
  platform: z.string().max(40).optional().default("wechat"),
  userPrompt: z.string().max(400).optional().default(""),
  mood: z
    .enum(["auto", "cheerful", "cozy", "office", "festive", "playful"])
    .optional()
    .default("auto"),
});

const ReceiptSchema = GenerateAssetSchema.pick({ clientRequestId: true, kind: true }).required();

function assetRef(packId: string, kind: string, clientRequestId: string) {
  return `${packId}:asset:${kind}:${clientRequestId}`;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const reply = (body: object, status = 200) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return reply({ error: "Unauthorized" }, 401);
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return reply({ error: "Pack not found" }, 404);
  }

  const db = getDb();
  const rows = await db
    .select({ id: stickerPacks.id })
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return reply({ error: "Pack not found" }, 404);
  }

  const userId = session.user.id;
  const query = new URL(request.url).searchParams;
  if (query.has("clientRequestId") || query.has("kind")) {
    const parsed = ReceiptSchema.safeParse({
      kind: query.get("kind"), clientRequestId: query.get("clientRequestId"),
    });
    if (!parsed.success) return reply({ error: "Invalid asset request" }, 400);
    const { kind } = parsed.data;
    const receipt = await getAssetCreditReceipt(userId, assetRef(id, kind, parsed.data.clientRequestId));
    if (!receipt) return reply({ error: "Asset request not found" }, 404);
    // Older holds could differ only by UUID casing. Preserve both parts of their storage key.
    const [storedPackId, , , clientRequestId] = receipt.refId.split(":");
    const { remainingBalance } = receipt;
    if (receipt.refunded) return reply({ kind, clientRequestId, status: "REFUNDED", remainingBalance });
    if (!isR2Configured()) return reply({ error: "Image storage is not configured" }, 503);
    const imageUrl = await getStoreAssetReadUrl(userId, storedPackId, kind, clientRequestId).catch(() => undefined);
    if (imageUrl === undefined) return reply({ error: "Store assets temporarily unavailable" }, 503);
    if (!imageUrl) return reply({ kind, clientRequestId, status: "PENDING" }, 202);
    return reply({ kind, clientRequestId, status: "COMPLETED", remainingBalance, imageUrl });
  }

  if (!isR2Configured()) return reply({ error: "Image storage is not configured" }, 503);
  const assets = await listPackStoreAssets(userId, rows[0].id).catch(() => null);
  if (!assets) return reply({ error: "Store assets temporarily unavailable" }, 503);
  return reply({ assets, creditCost: getStoreAssetCreditCost() });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const failure = checkStudioMutation(request);
  if (failure) return failure;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const parsed = GenerateAssetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }

  const db = getDb();
  const rows = await db
    .select({
      id: stickerPacks.id,
      status: stickerPacks.status,
      styleId: stickerPacks.styleId,
      themeId: stickerPacks.themeId,
      userPrompt: stickerPacks.userPrompt,
      masterImageUrl: stickerPacks.masterImageUrl,
    })
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const pack = rows[0];
  if (pack.status !== "COMPLETED" || !pack.masterImageUrl) {
    return NextResponse.json(
      { error: "Sticker pack must be completed before generating store assets" },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const userId = session.user.id;
  // Concurrent retries must contend on the same unique ledger entry.
  const clientRequestId = data.clientRequestId?.toLowerCase() ?? crypto.randomUUID();
  const refId = assetRef(pack.id, data.kind, clientRequestId);

  // A stale quote can only recover an earlier request, never create a new hold.
  const creditsCost = getStoreAssetCreditCost();
  const priceChanged = data.expectedCreditCost !== undefined && data.expectedCreditCost !== creditsCost;
  const remainingBalance = priceChanged
    ? null
    : await holdCredits(
        userId,
        creditsCost,
        refId,
        `Generate store ${data.kind} (${data.platform}) for pack ${pack.id}`
      );

  if (remainingBalance === null) {
    if (data.clientRequestId && await hasCreditHold(userId, refId)) {
      return NextResponse.json(
        { error: "Duplicate asset request is already processed", code: "DUPLICATE_REQUEST" },
        { status: 409 }
      );
    }
    if (priceChanged) {
      return NextResponse.json(
        { error: "Store asset price changed", code: "CREDIT_COST_CHANGED", creditCost: creditsCost },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "Insufficient credits", code: "INSUFFICIENT_CREDITS" },
      { status: 402 }
    );
  }

  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3 * 60 * 1000)]);
  let uploadedObjectUrl: string | null = null;

  try {
    const startedAt = Date.now();
    const [master, previousKeys] = await Promise.all([
      getPackMasterImage(pack.masterImageUrl, userId),
      listPriorStoreAssetKeys(userId, pack.id, data.kind),
    ]);
    const prepMs = Date.now() - startedAt;
    const provider = getImageProvider();
    const supportsNativeTransparent =
      typeof provider.supportsTransparentBackground === "function"
        ? Boolean(provider.supportsTransparentBackground({ preferFastModel: true }))
        : Boolean(provider.nativeTransparentBackground);
    const isTransparentAsset = data.kind === "cover" || data.kind === "icon";
    const transparentBackground = isTransparentAsset && supportsNativeTransparent;
    const aspectRatio =
      data.kind === "banner" ? "16:9" : data.kind === "reward_guide" ? "4:3" : "1:1";
    const assetPromptInput = {
      kind: data.kind,
      platform: data.platform,
      styleId: pack.styleId,
      themeId: pack.themeId,
      packUserPrompt: pack.userPrompt,
      customUserPrompt: data.userPrompt,
      mood: data.mood,
    };
    const prompt = buildStoreAssetPrompt({
      ...assetPromptInput,
      transparentBackground,
    });
    const opaqueFallbackPrompt = transparentBackground
      ? buildStoreAssetPrompt({ ...assetPromptInput, transparentBackground: false })
      : undefined;

    const aiStartedAt = Date.now();
    const result = await provider.generateAsset({
      signal,
      kind: data.kind,
      prompt,
      aspectRatio,
      resolution: "1K",
      referenceImages: [{ image: master.image, role: "character" }],
      background: transparentBackground ? "transparent" : "opaque",
      ...(transparentBackground ? { opaqueFallbackPrompt } : {}),
    });
    const aiMs = Date.now() - aiStartedAt;

    signal.throwIfAborted();
    const storageStartedAt = Date.now();
    const uploaded = await uploadPackStoreAsset({
      userId,
      packId: pack.id,
      master: master.source,
      kind: data.kind,
      clientRequestId,
      previousKeys,
      body: result.imageBytes,
      contentType: result.mimeType,
    });
    uploadedObjectUrl = uploaded.url;
    const storageMs = Date.now() - storageStartedAt;
    const totalMs = Date.now() - startedAt;
    console.info(
      `[pack:${id}:asset:${data.kind}] Completed prep=${prepMs}ms ai=${aiMs}ms storage=${storageMs}ms total=${totalMs}ms`
    );

    return NextResponse.json(
      {
        clientRequestId,
        kind: data.kind,
        imageUrl: uploaded.readUrl,
        creditsCost,
        remainingBalance,
      },
      {
        status: 201,
        headers: {
          "Server-Timing": `prep;dur=${prepMs}, ai;dur=${aiMs}, storage;dur=${storageMs}, total;dur=${totalMs}`,
        },
      }
    );
  } catch (err) {
    const classified = err instanceof PackMasterUnavailableError
      ? { status: 409, code: "GENERATION_FAILED" as const, message: err.message }
      : classifyGenerationError(err, {
          aborted: signal.aborted,
          abortedMessage: "Asset generation timed out or was cancelled. Credits refunded.",
          fallbackMessage: "Store asset generation failed",
        });
    console.error(`[pack:${id}:asset:${data.kind}] Generation failed (${classified.code}):`, err);

    if (uploadedObjectUrl && typeof deleteR2Object === "function") {
      await deleteR2Object(uploadedObjectUrl).catch((cleanupErr) => {
        console.warn(`[pack:${id}:asset:${data.kind}] Orphan asset cleanup failed:`, cleanupErr);
      });
    }

    const refundedBalance = await runWithWaitUntil(
      () =>
        addCredits(
          userId,
          creditsCost,
          "REFUND",
          refId,
          `Auto refund for failed store ${data.kind} generation`
        ),
      `pack:${id}:asset:${data.kind}:refund`
    );

    return generationFailureResponse(classified, { creditsCost, refundedBalance });
  }
}
