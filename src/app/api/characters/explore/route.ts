import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import {
  checkExpectedUser,
  checkStudioMutation,
  classifyGenerationError,
  generationFailureResponse,
  runWithWaitUntil,
} from "@/lib/studio-request";
import { getLookExploreCreditCost } from "@/config/pricing";
import { getStylePresetById } from "@/config/styles";
import { addCredits, getLookCreditReceipt, hasCreditHold, holdCredits } from "@/lib/credits";
import { derivePackIdFromRequest, UUID_RE } from "@/lib/pack-request-id";
import {
  buildObjectUrl,
  deleteR2Object,
  getLookSheetImage,
  getObjectReadUrl,
  getReferenceImage,
  isOwnedLookSheetUrl,
  isOwnedReferenceUrl,
  isR2Configured,
  referenceExists,
  uploadBufferToR2,
} from "@/lib/r2";
import { lookSheetKey } from "@/lib/storage/media";
import { enhanceSubjectDescription } from "@/lib/prompt/enhancer";
import {
  buildCharacterLookPrompt,
  LOOK_QUICK_TWEAK_IDS,
  pickDefaultCompareStyleIds,
} from "@/lib/prompt/look-builder";
import { getImageProvider } from "@/lib/ai/factory";
import type { GenerateGridResult, ReferenceImageInput } from "@/lib/ai/types";

function extensionForLookMime(
  mimeType: GenerateGridResult["mimeType"]
): "webp" | "svg" | "jpg" | "png" {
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

const ExploreLookSchema = z.object({
  clientRequestId: z.string().regex(UUID_RE).optional(),
  expectedUserId: z.string().min(1).optional(),
  expectedCreditCost: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  mode: z.enum(["style_grid_2x2", "variant_grid_2x2", "single_refine"]),
  styleId: z.string().min(1),
  candidateStyleIds: z.array(z.string().min(1)).length(4).optional(),
  userPrompt: z.string().max(600).default(""),
  references: z
    .array(
      z.object({
        url: z.string().url().max(2048),
        role: z.enum(["character", "pet", "outfit", "prop"]),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
      })
    )
    .max(4)
    .default([]),
  baseLookUrl: z.string().url().max(2048).optional(),
  quickTweaks: z.array(z.enum(LOOK_QUICK_TWEAK_IDS)).max(6).default([]),
  tweakInstruction: z.string().max(300).default(""),
});

// Only read an existing, owner-scoped hold. A missing sheet may still be in flight.
export async function GET(request: Request) {
  const reply = (body: object, status = 200) => NextResponse.json(body, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
  const session = await getServerSession(request.headers);
  if (!session?.user) return reply({ error: "Unauthorized" }, 401);
  const requestedId = new URL(request.url).searchParams.get("lookId");
  if (!requestedId || !UUID_RE.test(requestedId)) return reply({ error: "Invalid look ID" }, 400);
  const lookId = requestedId.toLowerCase();
  const userId = session.user.id;
  const receipt = await getLookCreditReceipt(userId, lookId);
  if (!receipt) return reply({ error: "Look not found" }, 404);
  const { remainingBalance, rebateAmount } = receipt;
  if (receipt.refunded) return reply({ lookId, status: "REFUNDED", remainingBalance });
  if (!isR2Configured()) return reply({ error: "Image storage is not configured" }, 503);

  for (const ext of ["webp", "png", "jpg", "svg"] as const) {
    const key = lookSheetKey(userId, lookId, ext);
    if (await referenceExists(key)) {
      const canonicalSheetUrl = buildObjectUrl(key);
      return reply({
        lookId, status: "COMPLETED", remainingBalance, rebateAmount,
        canonicalSheetUrl, sheetImageUrl: await getObjectReadUrl(canonicalSheetUrl),
      });
    }
  }
  return reply({ lookId, status: "PENDING" }, 202);
}

export async function POST(request: Request) {
  const session = await getServerSession(request.headers, { disableCookieCache: true });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const failure = checkStudioMutation(request);
  if (failure) return failure;

  const body = await request.json().catch(() => null);
  const parsed = ExploreLookSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const accountFailure = checkExpectedUser(session.user.id, parsed.data.expectedUserId);
  if (accountFailure) return accountFailure;

  if (!isR2Configured()) {
    return NextResponse.json(
      { error: "Image storage is not configured" },
      { status: 503 }
    );
  }

  const data = parsed.data;
  const userId = session.user.id;

  const primaryStyle = getStylePresetById(data.styleId);
  if (!primaryStyle) {
    return NextResponse.json({ error: "Invalid styleId" }, { status: 400 });
  }

  let candidateStyleIds: string[] = [primaryStyle.id];
  if (data.mode === "style_grid_2x2") {
    if (data.candidateStyleIds) {
      for (const sid of data.candidateStyleIds) {
        if (!getStylePresetById(sid)) {
          return NextResponse.json(
            { error: "Invalid candidate styleId" },
            { status: 400 }
          );
        }
      }
      candidateStyleIds = data.candidateStyleIds;
    } else {
      candidateStyleIds = pickDefaultCompareStyleIds(primaryStyle.id);
    }
  } else if (data.mode === "variant_grid_2x2") {
    candidateStyleIds = [
      primaryStyle.id,
      primaryStyle.id,
      primaryStyle.id,
      primaryStyle.id,
    ];
  }

  if (data.mode === "single_refine") {
    if (!data.baseLookUrl) {
      return NextResponse.json(
        { error: "Base look image is required for refinement" },
        { status: 400 }
      );
    }
    const ownsBase =
      isOwnedReferenceUrl(data.baseLookUrl, userId) ||
      isOwnedLookSheetUrl(data.baseLookUrl, userId);
    if (!ownsBase) {
      return NextResponse.json(
        { error: "Invalid or unavailable base look image", code: "REFERENCE_MISSING" },
        { status: 400 }
      );
    }
  } else if (data.baseLookUrl) {
    const ownsBase =
      isOwnedReferenceUrl(data.baseLookUrl, userId) ||
      isOwnedLookSheetUrl(data.baseLookUrl, userId);
    if (!ownsBase) {
      return NextResponse.json(
        { error: "Invalid or unavailable base look image", code: "REFERENCE_MISSING" },
        { status: 400 }
      );
    }
  }

  for (const ref of data.references) {
    if (!isOwnedReferenceUrl(ref.url, userId)) {
      return NextResponse.json(
        { error: "Invalid or unavailable reference image", code: "REFERENCE_MISSING" },
        { status: 400 }
      );
    }
  }

  if (
    !data.userPrompt.trim() &&
    data.references.length === 0 &&
    !data.baseLookUrl
  ) {
    return NextResponse.json(
      {
        error:
          "Please provide a character description or at least one reference photo.",
      },
      { status: 400 }
    );
  }

  const lookId = data.clientRequestId
    ? await derivePackIdFromRequest(userId, data.clientRequestId)
    : crypto.randomUUID();
  const lookRefId = `look:${lookId}`;

  // Only failed attempts need a separate ledger read. A prior hold survives
  // changes to prices, source images and the user's remaining balance.
  const reject = async (body: object, status: number) => {
    if (data.clientRequestId && await hasCreditHold(userId, lookRefId)) {
      return NextResponse.json(
        { error: "Duplicate look request is already processed", code: "DUPLICATE_REQUEST" },
        { status: 409 }
      );
    }
    return NextResponse.json(body, { status });
  };
  const creditsCost = getLookExploreCreditCost();
  if (data.expectedCreditCost !== undefined && data.expectedCreditCost !== creditsCost) {
    return reject(
      { error: "Look preview price changed", code: "CREDIT_COST_CHANGED", creditCost: creditsCost },
      409
    );
  }

  // Read baseLookUrl and user reference blobs directly in ONE parallel pass
  // (eliminates sequential bucket.head + bucket.get double-reads on R2).
  const [baseBlobResult, userRefResults] = await Promise.all([
    data.baseLookUrl
      ? (isOwnedLookSheetUrl(data.baseLookUrl, userId)
          ? getLookSheetImage(data.baseLookUrl, userId)
          : getReferenceImage(data.baseLookUrl, userId)
        )
          .then((blob) => ({ ok: true as const, blob }))
          .catch(() => ({ ok: false as const, blob: null }))
      : Promise.resolve({ ok: true as const, blob: null }),
    Promise.all(
      data.references.map(async (ref) => {
        try {
          const blob = await getReferenceImage(ref.url, userId);
          return { ok: true as const, image: blob, role: ref.role };
        } catch {
          return { ok: false as const, image: null, role: ref.role };
        }
      })
    ),
  ]);

  if (!baseBlobResult.ok) {
    return reject({ error: "Invalid or unavailable base look image", code: "REFERENCE_MISSING" }, 400);
  }
  if (userRefResults.some((item) => !item.ok)) {
    return reject({ error: "Invalid or unavailable reference image", code: "REFERENCE_MISSING" }, 400);
  }

  const baseBlob = baseBlobResult.blob;
  const userRefBlobs: ReferenceImageInput[] = userRefResults.map((item) => ({
    image: item.image!,
    role: item.role,
  }));

  const holdLabel =
    data.mode === "style_grid_2x2"
      ? `Character lookbook 4-style test (${candidateStyleIds.join(",")})`
      : data.mode === "variant_grid_2x2"
        ? `Character lookbook 4-take test (${primaryStyle.id})`
        : `Character lookbook refine (${primaryStyle.id})`;

  const remainingBalance = await holdCredits(
    userId,
    creditsCost,
    lookRefId,
    holdLabel
  );

  if (remainingBalance === null) {
    return reject({ error: "Insufficient credits", code: "INSUFFICIENT_CREDITS" }, 402);
  }

  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(3 * 60 * 1000),
  ]);
  let uploadedCanonicalSheetUrl: string | null = null;

  try {
    const startedAt = Date.now();
    const referenceRoles: Array<"character_anchor" | "character" | "pet" | "outfit" | "prop"> = [
      ...(data.baseLookUrl ? (["character_anchor"] as const) : []),
      ...data.references.map((r) => r.role),
    ];

    const enhancedDesc = data.userPrompt.trim()
      ? await enhanceSubjectDescription(data.userPrompt, signal, { referenceRoles })
      : "";
    signal.throwIfAborted();
    const prepMs = Date.now() - startedAt;

    const allRefs: ReferenceImageInput[] = [
      ...(baseBlob
        ? [{ image: baseBlob, role: "character_anchor" as const }]
        : []),
      ...userRefBlobs,
    ];

    const provider = getImageProvider();
    const transparentBackground =
      typeof provider.supportsTransparentBackground === "function"
        ? Boolean(provider.supportsTransparentBackground({ preferFastModel: true }))
        : Boolean(provider.nativeTransparentBackground);
    const lookPromptInput = {
      mode: data.mode,
      styleId: primaryStyle.id,
      candidateStyleIds,
      subjectDescription: enhancedDesc,
      referenceRoles: allRefs.map((r) => r.role),
      quickTweakIds: data.quickTweaks,
      tweakInstruction: data.tweakInstruction,
    };
    const finalPrompt = buildCharacterLookPrompt({
      ...lookPromptInput,
      transparentBackground,
    });
    const opaqueFallbackPrompt = transparentBackground
      ? buildCharacterLookPrompt({ ...lookPromptInput, transparentBackground: false })
      : undefined;

    const aiStartedAt = Date.now();
    const result = await provider.generateLook({
      signal,
      mode: data.mode,
      prompt: finalPrompt,
      aspectRatio: "1:1",
      resolution: "1K",
      referenceImages: allRefs,
      candidateLabels: candidateStyleIds,
      ...(transparentBackground
        ? { background: "transparent" as const, opaqueFallbackPrompt }
        : {}),
    });
    const aiMs = Date.now() - aiStartedAt;

    signal.throwIfAborted();
    const storageStartedAt = Date.now();
    const ext = extensionForLookMime(result.mimeType);
    const canonicalSheetUrl = await uploadBufferToR2({
      key: lookSheetKey(userId, lookId, ext),
      body: result.imageBytes,
      contentType: result.mimeType,
    });
    uploadedCanonicalSheetUrl = canonicalSheetUrl;
    const sheetImageUrl = await getObjectReadUrl(canonicalSheetUrl);
    const storageMs = Date.now() - storageStartedAt;
    const totalMs = Date.now() - startedAt;
    console.info(
      `[look:${lookId}] Completed mode=${data.mode} refs=${allRefs.length} prep=${prepMs}ms ai=${aiMs}ms storage=${storageMs}ms total=${totalMs}ms`
    );

    return NextResponse.json(
      {
        lookId,
        mode: data.mode,
        styleId: primaryStyle.id,
        candidateStyleIds,
        sheetImageUrl,
        canonicalSheetUrl,
        mimeType: result.mimeType,
        creditsCost,
        rebateEligible: true,
        rebateAmount: creditsCost,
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
    const classified = classifyGenerationError(err, {
      aborted: signal.aborted,
      abortedMessage: "Look preview timed out or was cancelled. Credits refunded.",
      fallbackMessage: "Look preview generation failed",
    });
    console.error(`[look:${lookId}] Generation failed (${classified.code}):`, err);

    if (uploadedCanonicalSheetUrl && typeof deleteR2Object === "function") {
      await deleteR2Object(uploadedCanonicalSheetUrl).catch((cleanupErr) => {
        console.warn(`[look:${lookId}] Orphan look sheet cleanup failed:`, cleanupErr);
      });
    }

    const refundedBalance = await runWithWaitUntil(
      () =>
        addCredits(
          userId,
          creditsCost,
          "REFUND",
          lookRefId,
          `Auto refund for failed character look ${lookId}`
        ),
      `look:${lookId}:refund`
    );

    return generationFailureResponse(classified, { creditsCost, refundedBalance });
  }
}
