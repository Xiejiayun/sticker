import { CAPTION_LANGUAGE_NAMES } from "@/config/captions.mjs";
import { resolveEffectiveCaptionFont, type CaptionFontId } from "@/config/fonts";
import { getMarketProfile } from "@/config/markets";
import { DEFAULT_STYLE_ID, getStylePresetById } from "@/config/styles";
import type { CaptionMode, GridSize, StickerSlotSnapshot } from "@/db/schema";
import type { StoryMode } from "@/lib/stories";

export interface BuildPromptInput {
  styleId: string;
  gridSize: GridSize;
  captionMode: CaptionMode;
  captionFontId?: CaptionFontId;
  subjectDescription: string;
  slots: StickerSlotSnapshot[];
  referenceRoles: Array<"character_anchor" | "character" | "pet" | "outfit" | "prop">;
  transparentBackground?: boolean;
  storyMode?: StoryMode;
  faceCloseUp?: boolean;
}

const ROLE_LABELS: Record<"character_anchor" | "character" | "pet" | "outfit" | "prop", string> = {
  character_anchor:
    "APPROVED FINAL CHARACTER DESIGN SHEET in the exact target art style (HIGHEST PRIORITY: strictly lock and reproduce this exact character's face, eyes, head-to-body proportions, hair/fur, lineart thickness, shading texture, outfit, accessories, and color palette across ALL cells while only changing poses and facial expressions)",
  character:
    "main character face, hair, and identity (PRIMARY VISUAL SUBJECT: faithfully preserve this exact subject's recognizable face, hair/features, and likeness from the photo across ALL cells)",
  pet:
    "main pet species, fur markings, and appearance (PRIMARY VISUAL SUBJECT: faithfully preserve this exact pet's species, breed, fur markings, ear/face shape, and recognizable likeness across ALL cells)",
  outfit:
    "character clothing and accessories (PRIMARY OUTFIT VISUAL: faithfully reproduce and prominently show these exact garments/accessories on the character across ALL cells)",
  prop:
    "featured prop or item (PRIMARY PROP VISUAL: faithfully reproduce and prominently include this exact item/prop)",
};

export function buildStickerGridPrompt(input: BuildPromptInput): string {
  const style = getStylePresetById(input.styleId) ?? getStylePresetById(DEFAULT_STYLE_ID)!;
  const dims = input.gridSize === "4x4" ? 4 : 3;
  const total = dims * dims;

  const transparentBg = Boolean(input.transparentBackground);
  const bgRules = transparentBg
    ? [
        `- True transparent background (RGBA alpha=0) across the entire canvas—do NOT fill with solid white, do NOT draw a fake checkerboard pattern, and keep empty space around each character and between arms, hands, head, and props completely transparent.`,
        `- No white sticker outlines, die-cut rims, inner white separator halos around hair/hands/props, backing shapes, glow or drop shadows. Dark contours intrinsic to the selected art style are allowed.`,
        `- Render ONLY the isolated character, small handheld props, minimal floating mood accents, and optional caption directly on the transparent canvas—do NOT paint opaque scene backdrops, sky/room patches, colored blobs, or vignette shapes behind the character.`,
        `- Render crisp, flat 2D outer edges cleanly on the transparent canvas with no soft blur, feathering, or gray outer shading, and keep raised hands, arms, and props cleanly separated from the head and ears so negative-space loops stay transparent.`,
      ]
    : [
        `- Solid pure #FFFFFF white background across the entire canvas.`,
        `- No white sticker outlines, die-cut rims, inner white separator halos around hair/hands/props, backing shapes, glow or drop shadows. Dark contours intrinsic to the selected art style are allowed.`,
        `- Render ONLY the isolated character, small handheld props, minimal floating mood accents, and optional caption directly on the pure #FFFFFF background—do NOT paint opaque scene backdrops, sky/room patches, colored blobs, or vignette shapes behind the character.`,
        `- Render crisp, flat 2D outer edges directly against the pure #FFFFFF background with no soft blur, feathering, or gray outer shading, and keep raised hands, arms, and props cleanly separated from the head and ears so white background is not trapped in closed loops.`,
      ];

  const hasReferences = input.referenceRoles.length > 0;
  const hasCharacterAnchor = input.referenceRoles.includes("character_anchor");
  const hasPrimarySubjectRef = input.referenceRoles.some(
    (role) => role === "character_anchor" || role === "character" || role === "pet"
  );
  const trimmedDesc = input.subjectDescription.trim();

  const lines: string[] = [
    `Create one finished, high-resolution 1:1 square chat-expression sheet at the requested output resolution, arranged in exactly ${dims} rows and ${dims} columns (${total} distinct expressions total).`,
    `This is final artwork: after generation the sheet will only be sliced into equal cells, not repaired or repainted.`,
    ``,
    `[ART STYLE — STRICTLY LOCKED]`,
    style.promptSnippet,
    ``,
    `[LAYOUT & BACKGROUND RULES — CRITICAL FOR AUTO-SLICING]`,
    ...bgRules,
    `- NO visible grid lines, frames, dividing boxes, cell numbers, watermarks or sheet titles.`,
    `- Divide the full canvas into equal cells with no extra outer sheet margin. Place exactly one complete expression in each cell.`,
    `- Keep the character, props, motion marks and any caption inside the central 80% of each cell, leaving the same 10% clear safety margin on each side. Nothing may touch an edge or cross into a neighboring cell.`,
    `- Use a consistent character scale and visual center across all cells. Faces, hands and props must be complete, anatomically coherent and readable at chat-icon size.`,
    hasPrimarySubjectRef
      ? `- Anchor the protagonist's identity (face, species, hair/fur, and likeness) primarily to the reference photo(s), blending any supplementary description onto them, and keep the exact same character proportions, appearance, outfit, and color palette across all ${total} stickers.`
      : `- Keep the exact same character identity, proportions, face, hair/fur, outfit, and color palette across all ${total} stickers.`,
    `- Make each requested pose and emotion visibly distinct. Render finished, clean edges and restrained details instead of decorative clutter.`,
  ];

  if (input.faceCloseUp) {
    lines.push(`- Use a face close-up for each reaction. Keep the entire head and ears inside the safety margin. Make the expression readable without words through eyes, brows and mouth. Include hands or props only when explicitly requested.`);
  }

  if (input.storyMode) {
    const flip = input.storyMode === "flip";
    const groupSize = flip ? 2 : 3;
    const groups = Math.floor(total / groupSize);
    lines.push(
      ``, `[STORY ORDER]`,
      `- Read left to right, then top to bottom, continuing across row breaks. The first ${groups * groupSize} cells form ${groups} consecutive ${flip ? "pairs (outward reaction, contrasting inner reaction)" : "triples (setup, twist, final reaction)"}.`,
      `- Match framing, eye level and subject size within each group. Each cell is still one independent cutout, never a strip or a split scene. Do not draw transitions, panel borders, labels or connecting marks.`
    );
    if (total % groupSize) lines.push(`- Cell ${total} is a separate standalone reaction.`);
  }

  if (hasReferences) {
    lines.push(``, `[REFERENCE IMAGES — PRIMARY VISUAL SOURCE]`);
    input.referenceRoles.forEach((role, idx) => {
      lines.push(`- Reference Image ${idx + 1}: Use as ${ROLE_LABELS[role]}.`);
    });
    if (hasCharacterAnchor) {
      lines.push(
        `- PRIORITY RULE (PHOTO-FIRST): The reference image(s) are the PRIMARY visual anchor. Strictly lock the character design sheet and photo identity across all cells—never discard or replace them.`
      );
    } else if (hasPrimarySubjectRef) {
      lines.push(
        `- PRIORITY RULE (PHOTO-FIRST): The uploaded reference photo(s) are the PRIMARY visual source of truth for the protagonist. Every sticker MUST unmistakably preserve the exact person, pet, or character from the reference photo(s) translated into the locked art style—NEVER ignore the photo or substitute an unrelated character.`
      );
    } else {
      lines.push(
        `- PRIORITY RULE (PHOTO-FIRST): The uploaded reference photo(s) are PRIMARY visual elements that MUST be faithfully reproduced and prominently featured across the stickers—NEVER ignore or omit them.`
      );
    }
  }

  if (trimmedDesc) {
    if (hasPrimarySubjectRef) {
      lines.push(
        ``,
        `[SUPPLEMENTARY DESCRIPTION — SECONDARY TO REFERENCE PHOTO(S), BLEND TOGETHER]`,
        trimmedDesc,
        `- FUSION RULE (PHOTO PRIMARY + DESCRIPTION SECONDARY): Keep the main subject from the reference photo(s) as the unmistakable protagonist, and creatively BLEND the description above onto them as secondary styling, costume/cosplay, theme/role, outfit, props, accessories, colors, mood, or companion elements.`,
        `- CONFLICT RESOLUTION: If the description mentions a different subject, species, character, profession, or concept than the reference photo(s), DO NOT replace or erase the subject in the reference photo. Keep the reference photo's subject as the main hero and creatively fuse the described concept with them (e.g., wearing that theme's costume/outfit/onesie/ears/accessories, styled in that role, or holding/paired with that item or companion) so BOTH the uploaded photo and the description appear clearly together.`
      );
    } else if (hasReferences) {
      lines.push(
        ``,
        `[SUPPLEMENTARY DESCRIPTION — COMBINE WITH REFERENCE PHOTO(S)]`,
        trimmedDesc,
        `- FUSION RULE (PHOTO PRIMARY + DESCRIPTION SECONDARY): Use the description above for the character/theme context while keeping the uploaded outfit/prop reference photo(s) faithfully reproduced and prominently combined with the character across all cells. Never ignore or overwrite the uploaded photo element(s).`
      );
    } else {
      lines.push(``, `[CHARACTER / SUBJECT DESCRIPTION]`, trimmedDesc);
    }
  }

  lines.push(``, `[CAPTION RULE]`);
  if (input.captionMode === "none") {
    lines.push(
      `- Pure visual expressions ONLY. Do NOT draw any text, letters, numbers, or speech bubbles anywhere on the image.`
    );
  } else {
    const monochrome = style.id === "monochrome-manga";
    const captionColorGuidance = monochrome
      ? "Style the lettering as crisp flat 2D comic text with a medium-light gray fill and a thin-to-medium crisp dark ink outline matching the character's lineart weight (avoid pure pitch-black solid fill, thick bloated black outlines, glossy 3D bevels, soft blur, gray outer shadows, and white outer halos) so every character stays sharp and legible on both light and dark chat backgrounds"
      : "Style the lettering as crisp flat 2D comic text with a vibrant, saturated colored fill and a thin-to-medium crisp dark outline matching the character's lineart weight (avoid pure pitch-black solid fill, thick bloated black outlines, glossy 3D bevels, soft blur, gray outer shadows, and white outer halos) so every character stays sharp and legible on both light and dark chat backgrounds";
    const resolvedFont = resolveEffectiveCaptionFont(input.captionFontId, style.id);
    lines.push(
      `- Include bold, highly legible ${CAPTION_LANGUAGE_NAMES[input.captionMode]} lettering cleanly separated below or beside each character with clear white space (do NOT overlap the character or fuse adjacent characters into a dark blob), matching the exact text specified for each cell below. Preserve user-supplied spelling, punctuation and script; do not translate or transliterate it. ${captionColorGuidance}, keep crisp spacing between characters, and keep all lettering inside the cell safety margin.`
    );
    lines.push(`- Lettering style: ${resolvedFont.promptSnippet}.`);
    if (input.captionMode === "ar") {
      lines.push("- Render Arabic right-to-left with correctly joined letters. Keep the sheet cells in the row/column order specified below.");
    }
    const hint = getMarketProfile(input.captionMode).typographyAndSafetyHint;
    if (hint) {
      lines.push(`- ${hint}`);
    }
  }

  lines.push(``, `[CELL-BY-CELL EXPRESSIONS (Row 1..${dims}, Col 1..${dims})]`);
  input.slots.slice(0, total).forEach((slot, idx) => {
    const row = Math.floor(idx / dims) + 1;
    const col = (idx % dims) + 1;
    const captionPart =
      input.captionMode !== "none" && slot.caption.trim()
        ? ` | Text: "${slot.caption.trim()}"`
        : "";
    lines.push(`- (Row ${row}, Col ${col}): ${slot.pose}${captionPart}`);
  });

  return lines.join("\n");
}
