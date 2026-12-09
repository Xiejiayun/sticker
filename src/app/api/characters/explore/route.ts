import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import { checkStudioMutation } from "@/lib/studio-request";
import { getLookExploreCreditCost } from "@/config/pricing";
import { getStylePresetById } from "@/config/styles";
import { addCredits, getCreditBalance, holdCredits } from "@/lib/credits";
import { derivePackIdFromRequest, UUID_RE } from "@/lib/pack-request-id";
import {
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

export async function POST(request: Request) {
  const session = await getServerSession(request.headers);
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
    if (!ownsBase || !(await referenceExists(data.baseLookUrl))) {
      return NextResponse.json(
        { error: "Invalid or unavailable base look image" },
        { status: 400 }
      );
    }
  }

  for (const ref of data.references) {
    if (!isOwnedReferenceUrl(ref.url, userId)) {
      return NextResponse.json(
        { error: "Invalid or unavailable reference image" },
        { status: 400 }
      );
    }
  }
  if (data.references.length > 0) {
    const existsList = await Promise.all(
      data.references.map((ref) => referenceExists(ref.url))
    );
    if (existsList.some((exists) => !exists)) {
      return NextResponse.json(
        { error: "Invalid or unavailable reference image" },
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

  const creditsCost = getLookExploreCreditCost();
  const lookId = data.clientRequestId
    ? await derivePackIdFromRequest(userId, data.clientRequestId)
    : crypto.randomUUID();
  const lookRefId = `look:${lookId}`;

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
    const currentBalance = await getCreditBalance(userId);
    if (currentBalance < creditsCost) {
      return NextResponse.json(
        { error: "Insufficient credits", code: "INSUFFICIENT_CREDITS" },
        { status: 402 }
      );
    }
    return NextResponse.json(
      { error: "Duplicate look request is already processed", code: "DUPLICATE_REQUEST" },
      { status: 409 }
    );
  }

  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(3 * 60 * 1000),
  ]);

  try {
    const startedAt = Date.now();
    const referenceRoles: Array<"character_anchor" | "character" | "pet" | "outfit" | "prop"> = [
      ...(data.baseLookUrl ? (["character_anchor"] as const) : []),
      ...data.references.map((r) => r.role),
    ];

    const [enhancedDesc, baseBlob, userRefBlobs] = await Promise.all([
      data.userPrompt.trim()
        ? enhanceSubjectDescription(data.userPrompt, signal, { referenceRoles })
        : Promise.resolve(""),
      data.baseLookUrl
        ? isOwnedLookSheetUrl(data.baseLookUrl, userId)
          ? getLookSheetImage(data.baseLookUrl, userId)
          : getReferenceImage(data.baseLookUrl, userId)
        : Promise.resolve(null),
      Promise.all(
        data.references.map(async (ref): Promise<ReferenceImageInput> => ({
          image: await getReferenceImage(ref.url, userId),
          role: ref.role,
        }))
      ),
    ]);
    const prepMs = Date.now() - startedAt;

    const allRefs: ReferenceImageInput[] = [
      ...(baseBlob
        ? [{ image: baseBlob, role: "character_anchor" as const }]
        : []),
      ...userRefBlobs,
    ];

    const provider = getImageProvider();
    const transparentBackground = Boolean(provider.nativeTransparentBackground);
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
    const message = signal.aborted
      ? "Look preview timed out or was cancelled. Credits refunded."
      : err instanceof Error
        ? err.message
        : "Look preview generation failed";
    console.error(`[look:${lookId}] Generation failed:`, err);

    const refundedBalance = await addCredits(
      userId,
      creditsCost,
      "REFUND",
      lookRefId,
      `Auto refund for failed character look ${lookId}`
    );

    return NextResponse.json(
      {
        error: message,
        creditsCost,
        remainingBalance: refundedBalance,
      },
      { status: signal.aborted ? 504 : 502 }
    );
  }
}
