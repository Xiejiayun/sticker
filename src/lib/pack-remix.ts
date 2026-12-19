import { isCaptionMode, truncateCaption } from "@/config/captions.mjs";
import {
  buildCustomActionPose,
  buildCustomCaptionPose,
  buildDefaultSlots,
  detectPoseVariantIndex,
  getSlotPoseVariant,
  getSlotSourcePreset,
  isDefaultSlotCaption,
  normalizePoseVariant,
} from "@/config/themes";
import type { CaptionMode, GridSize, ReferenceImageRecord, StickerSlotSnapshot } from "@/db/schema";
import type { SavedDraftReference, StudioDraft } from "@/lib/studio-draft";

export interface RemixSource {
  id: string;
  gridSize: GridSize;
  styleId: string;
  themeId: string;
  userPrompt: string;
}

export interface PackRemixDetail {
  id: string;
  gridSize: GridSize;
  themeId: string;
  captionMode: CaptionMode;
  slotsConfig: StickerSlotSnapshot[];
  referenceImages: ReferenceImageRecord[];
}

export function buildRemixDraft(
  pack: RemixSource,
  detail: PackRemixDetail | undefined,
  userId: string
): StudioDraft {
  if (
    detail?.id !== pack.id || detail.gridSize !== pack.gridSize || detail.themeId !== pack.themeId ||
    !isCaptionMode(detail.captionMode) || !Array.isArray(detail.slotsConfig) ||
    !Array.isArray(detail.referenceImages)
  ) {
    throw new Error("Invalid remix detail");
  }

  const { captionMode } = detail;
  const nextVariant = normalizePoseVariant(detectPoseVariantIndex(pack.themeId, detail.slotsConfig) + 1);
  const variantDefaults = buildDefaultSlots(pack.themeId, pack.gridSize, captionMode, nextVariant);
  const editedIndices: number[] = [];
  const nextSlots = variantDefaults.map((def, idx) => {
    const prevSlot = detail.slotsConfig[idx];
    const caption =
      captionMode === "none"
        ? ""
        : truncateCaption((prevSlot?.caption ?? def.caption).trim());

    if (prevSlot?.customPose?.trim()) {
      const customAction = buildCustomActionPose(prevSlot.customPose, nextVariant);
      return {
        index: idx,
        pose: customAction.pose,
        poseZh: customAction.poseZh,
        caption,
        customPose: prevSlot.customPose.trim(),
      };
    }

    if (prevSlot?.sourceThemeId && typeof prevSlot.sourceSlotIndex === "number") {
      const source = getSlotSourcePreset(pack.themeId, {
        index: idx,
        sourceThemeId: prevSlot.sourceThemeId,
        sourceSlotIndex: prevSlot.sourceSlotIndex,
      });
      if (source) {
        const chosen = getSlotPoseVariant(source.slotPreset, nextVariant);
        return {
          index: idx,
          pose: chosen.pose,
          poseZh: chosen.poseZh,
          caption,
          sourceThemeId: source.theme.id,
          sourceSlotIndex: source.slotIndex,
        };
      }
    }

    if (
      captionMode !== "none" &&
      caption.length > 0 &&
      !isDefaultSlotCaption(pack.themeId, idx, captionMode, caption)
    ) {
      editedIndices.push(idx);
      const customPose = buildCustomCaptionPose(caption, nextVariant);
      return {
        index: idx,
        pose: customPose.pose,
        poseZh: customPose.poseZh,
        caption,
      };
    }

    return {
      ...def,
      caption,
    };
  });
  const anchor = detail.referenceImages.find((ref) => ref.role === "character_anchor");
  const references = detail.referenceImages.filter(
    (ref): ref is SavedDraftReference => ref.role !== "character_anchor"
  );
  return {
    ownerUserId: userId,
    userPrompt: pack.userPrompt,
    styleId: pack.styleId,
    themeId: pack.themeId,
    gridSize: pack.gridSize,
    captionMode,
    poseVariant: nextVariant,
    slots: nextSlots,
    editedIndices,
    references,
    lockedAnchor: anchor && { url: anchor.url, mimeType: anchor.mimeType, styleId: pack.styleId },
    workflowStep: 2,
  };
}
