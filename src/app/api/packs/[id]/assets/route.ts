import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import {
  checkStudioMutation,
  classifyGenerationError,
  runWithWaitUntil,
} from "@/lib/studio-request";
import { getDb, stickerPacks } from "@/db";
import { getStoreAssetCreditCost } from "@/config/pricing";
import { addCredits, getCreditBalance, holdCredits } from "@/lib/credits";
import {
  deleteR2Object,
  getPackMasterImage,
  isR2Configured,
  listPackStoreAssets,
  uploadPackStoreAsset,
} from "@/lib/r2";
import { getImageProvider } from "@/lib/ai/factory";
import { buildStoreAssetPrompt } from "@/lib/prompt/asset-builder";

function fallbackClassifyAssetError(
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
  const message =
    rawMessage.split(/\r?\n\s*at\s+/)[0].replace(/\s+/g, " ").trim().slice(0, 300) ||
    options.fallbackMessage;
  const status =
    code === "UPSTREAM_TIMEOUT"
      ? 504
      : code === "UPSTREAM_RATE_LIMITED"
        ? 429
        : code === "UPSTREAM_CONTENT_POLICY"
          ? 422
          : 502;
  return { status, code, message };
}

async function safeRefundAsset<T>(task: () => Promise<T>, label: string): Promise<T | null> {
  if (typeof runWithWaitUntil === "function") {
    return runWithWaitUntil(task, label);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await task();
    } catch (err) {
      if (attempt === 0) continue;
      console.error(`[${label}] Failed:`, err);
      return null;
    }
  }
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const db = getDb();
  const rows = await db
    .select({ id: stickerPacks.id })
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }

  const assets = await listPackStoreAssets(session.user.id, id).catch(() => null);
  if (!assets) {
    return NextResponse.json({ error: "Store assets temporarily unavailable" }, { status: 503 });
  }

  return NextResponse.json({
    assets,
    creditCost: getStoreAssetCreditCost(),
  });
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
  const creditsCost = getStoreAssetCreditCost();
  if (data.expectedCreditCost !== undefined && data.expectedCreditCost !== creditsCost) {
    return NextResponse.json(
      { error: "Store asset price changed", code: "CREDIT_COST_CHANGED", creditCost: creditsCost },
      { status: 409 }
    );
  }
  const refId = data.clientRequestId
    ? `${id}:asset:${data.kind}:${data.clientRequestId}`
    : `${id}:asset:${data.kind}:${crypto.randomUUID().slice(0, 8)}`;

  const remainingBalance = await holdCredits(
    userId,
    creditsCost,
    refId,
    `Generate store ${data.kind} (${data.platform}) for pack ${id}`
  );

  if (remainingBalance === null) {
    if (data.clientRequestId && typeof getCreditBalance === "function") {
      const currentBalance = await getCreditBalance(userId);
      if (currentBalance >= creditsCost) {
        return NextResponse.json(
          { error: "Duplicate asset request is already processed", code: "DUPLICATE_REQUEST" },
          { status: 409 }
        );
      }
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
    const masterBlob = await getPackMasterImage(pack.masterImageUrl, userId);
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
      referenceImages: [{ image: masterBlob, role: "character" }],
      background: transparentBackground ? "transparent" : "opaque",
      ...(transparentBackground ? { opaqueFallbackPrompt } : {}),
    });
    const aiMs = Date.now() - aiStartedAt;

    signal.throwIfAborted();
    const storageStartedAt = Date.now();
    const uploaded = await uploadPackStoreAsset({
      userId,
      packId: id,
      kind: data.kind,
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
    const classified = fallbackClassifyAssetError(err, {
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

    const refundedBalance = await safeRefundAsset(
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

    return NextResponse.json(
      {
        error: classified.message,
        code: classified.code,
        creditsCost,
        remainingBalance: refundedBalance ?? remainingBalance,
      },
      { status: classified.status }
    );
  }
}
