import { DEFAULT_STYLE_ID, STYLE_PRESETS, getStylePresetById } from "@/config/styles";
import type { LookExploreMode } from "@/lib/ai/types";

export const LOOK_EXPLORE_MODES: readonly LookExploreMode[] = [
  "style_grid_2x2",
  "variant_grid_2x2",
  "single_refine",
] as const;

export interface LookVariantRecipe {
  id: string;
  labelEn: string;
  labelZh: string;
  hintEn: string;
  hintZh: string;
  promptSnippet: string;
}

export const LOOK_VARIANT_RECIPES: readonly LookVariantRecipe[] = [
  {
    id: "balanced-classic",
    labelEn: "Balanced Classic",
    labelZh: "经典均衡",
    hintEn: "True to style & clean proportions",
    hintZh: "忠实画风、标准 Q 版比例",
    promptSnippet:
      "Balanced classic sticker mascot proportion (~2.2-head chibi ratio), faithful to the reference identity and selected art style, clean silhouette and welcoming neutral-happy expression.",
  },
  {
    id: "extra-chibi",
    labelEn: "Extra Chibi & Round",
    labelZh: "软萌大头",
    hintEn: "Bigger head, softer & cuter",
    hintZh: "头更大更圆润，治愈 Q 弹",
    promptSnippet:
      "Extra-chibi round mascot proportion (~1.8-head super-cute ratio), soft rounded cheeks, larger sparkling expressive eyes, ultra-adorable compact body.",
  },
  {
    id: "high-likeness",
    labelEn: "High Likeness",
    labelZh: "高还原度",
    hintEn: "Closest to your photo/details",
    hintZh: "最贴近原照片五官与穿搭",
    promptSnippet:
      "High-likeness stylized character portrait (~2.6-to-3-head proportion), preserving exact facial features, hairstyle/fur markings, outfit details, and signature accessories as faithfully as possible within the art style.",
  },
  {
    id: "bold-expressive",
    labelEn: "Bold & Punchy",
    labelZh: "元气粗线",
    hintEn: "Bolder ink & chat-icon clarity",
    hintZh: "轮廓更粗更亮，小图超清晰",
    promptSnippet:
      "Punchy chat-icon friendly design with slightly bolder crisp outer lineart, simplified readable shapes, vivid harmonious colors, and energetic playful charisma.",
  },
] as const;

export interface LookQuickTweak {
  id: string;
  labelEn: string;
  labelZh: string;
  promptDelta: string;
}

export const LOOK_QUICK_TWEAKS: readonly LookQuickTweak[] = [
  {
    id: "closer-to-photo",
    labelEn: "Closer to photo",
    labelZh: "更像原照片",
    promptDelta:
      "Increase likeness to the original subject reference (face shape, eyes, hair/fur markings, and signature features).",
  },
  {
    id: "cuter-chibi",
    labelEn: "Cuter & rounder",
    labelZh: "更 Q 萌圆润",
    promptDelta:
      "Make proportions rounder and cuter with a slightly larger chibi head, softer cheeks, and adorable compact limbs.",
  },
  {
    id: "bigger-eyes",
    labelEn: "Bigger eyes",
    labelZh: "眼睛更大更有神",
    promptDelta: "Make the eyes noticeably larger, brighter, and more expressive.",
  },
  {
    id: "bolder-outlines",
    labelEn: "Bolder outlines",
    labelZh: "线条更粗更清晰",
    promptDelta:
      "Use slightly thicker, crisper outer outlines and cleaner silhouette readability for small chat sticker display.",
  },
  {
    id: "brighter-colors",
    labelEn: "Brighter colors",
    labelZh: "色彩更鲜亮",
    promptDelta:
      "Make the color palette brighter, livelier, and slightly higher contrast while keeping colors harmonious.",
  },
  {
    id: "simpler-details",
    labelEn: "Simpler details",
    labelZh: "细节更简洁",
    promptDelta:
      "Simplify fine clutter and tiny textures so the character stays super clean and iconic at small sticker sizes.",
  },
  {
    id: "taller-proportions",
    labelEn: "Taller proportions",
    labelZh: "头身比略修长",
    promptDelta:
      "Use slightly taller, more balanced 3-head anime/illustrative proportions instead of ultra-compact chibi.",
  },
  {
    id: "playful-vibe",
    labelEn: "Playful vibe",
    labelZh: "气质更搞怪元气",
    promptDelta:
      "Give the character a cheekier, livelier, more playful and expressive personality.",
  },
] as const;

export const LOOK_QUICK_TWEAK_IDS = LOOK_QUICK_TWEAKS.map((t) => t.id) as [
  string,
  ...string[],
];

export function getLookQuickTweakById(id: string): LookQuickTweak | undefined {
  return LOOK_QUICK_TWEAKS.find((t) => t.id === id);
}

/**
 * Picks 4 distinct curated styles for a 2x2 side-by-side style comparison,
 * always starting with `primaryStyleId`, followed by contrasting market picks
 * and diverse categories so the user sees genuinely distinct art directions.
 */
export function pickDefaultCompareStyleIds(
  primaryStyleId: string,
  recommendedStyleIds: readonly string[] = []
): string[] {
  const validPrimary = getStylePresetById(primaryStyleId)?.id ?? DEFAULT_STYLE_ID;
  const result: string[] = [validPrimary];
  const usedCategories = new Set<string>([
    getStylePresetById(validPrimary)?.category ?? "",
  ]);

  const tryAdd = (candidateId: string, preferNewCategory: boolean) => {
    if (result.length >= 4 || result.includes(candidateId)) return;
    const preset = getStylePresetById(candidateId);
    if (!preset) return;
    if (preferNewCategory && usedCategories.has(preset.category)) return;
    result.push(preset.id);
    usedCategories.add(preset.category);
  };

  // Curated visually diverse anchors spanning chibi, 3D, watercolor, doodle/meme
  const diverseFallbacks = [
    "chibi-handdrawn",
    "3d-blindbox",
    "watercolor-cute",
    "doodle-meme",
    "anime-cel",
    "plush-felt",
    "flat-vector",
    "american-bold",
  ];

  for (const id of recommendedStyleIds) tryAdd(id, true);
  for (const id of diverseFallbacks) tryAdd(id, true);
  for (const id of recommendedStyleIds) tryAdd(id, false);
  for (const id of diverseFallbacks) tryAdd(id, false);
  for (const preset of STYLE_PRESETS) tryAdd(preset.id, false);

  return result.slice(0, 4);
}

export interface BuildCharacterLookPromptInput {
  mode: LookExploreMode;
  styleId: string;
  candidateStyleIds?: string[];
  subjectDescription: string;
  referenceRoles: Array<"character_anchor" | "character" | "pet" | "outfit" | "prop">;
  quickTweakIds?: string[];
  tweakInstruction?: string;
  transparentBackground?: boolean;
}

const LOOK_ROLE_LABELS: Record<
  "character_anchor" | "character" | "pet" | "outfit" | "prop",
  string
> = {
  character_anchor:
    "BASE CHARACTER LOOK TO MODIFY (HIGHEST PRIORITY: preserve identity, style, and layout except requested edits)",
  character:
    "original person/character face, hair, and identity reference (PRIMARY VISUAL SUBJECT: faithfully preserve this exact subject's recognizable face, hair/features, and likeness from the photo)",
  pet:
    "original pet species, fur markings, and appearance reference (PRIMARY VISUAL SUBJECT: faithfully preserve this exact pet's species, breed, fur markings, ear/face shape, and likeness)",
  outfit:
    "character clothing and outfit reference (PRIMARY OUTFIT VISUAL: faithfully reproduce and prominently show these exact garments/accessories on the character)",
  prop:
    "featured prop or accessory reference (PRIMARY PROP VISUAL: faithfully reproduce and prominently include this exact item/prop)",
};

export function buildCharacterLookPrompt(input: BuildCharacterLookPromptInput): string {
  const primaryStyle =
    getStylePresetById(input.styleId) ?? getStylePresetById(DEFAULT_STYLE_ID)!;

  const transparentBg = Boolean(input.transparentBackground);
  const sharedDesignRules = transparentBg
    ? [
        `- True transparent background (RGBA alpha=0) across the entire canvas—do NOT fill with solid white, do NOT draw a fake checkerboard pattern, and keep empty space around each character completely transparent.`,
        `- NO text, labels, style names, numbers, watermarks, speech bubbles, grid lines, frames, dividing boxes, drop shadows, or scene backdrops.`,
        `- Show the character in a clear front or slight 3/4 standing pose (full body or three-quarter body) with a pleasant, natural neutral-happy expression so face, hair/ears, outfit, and signature accessories are unmistakably clear.`,
        `- Render crisp, finished 2D/3D outer edges cleanly on the transparent canvas with no white sticker rim, backing shape, or gray haze.`,
      ]
    : [
        `- Solid pure #FFFFFF white background across the entire canvas.`,
        `- NO text, labels, style names, numbers, watermarks, speech bubbles, grid lines, frames, dividing boxes, drop shadows, or scene backdrops.`,
        `- Show the character in a clear front or slight 3/4 standing pose (full body or three-quarter body) with a pleasant, natural neutral-happy expression so face, hair/ears, outfit, and signature accessories are unmistakably clear.`,
        `- Render crisp, finished 2D/3D outer edges directly against pure #FFFFFF with no white sticker rim, backing shape, or gray haze.`,
      ];
  const quadrantMarginRule = transparentBg
    ? `- Keep each character centered inside the inner 80% of its quadrant (10% clear transparent safety margin on all sides) so the 4 cells can be cleanly cropped without touching edges.`
    : `- Keep each character centered inside the inner 80% of its quadrant (10% white safety margin on all sides) so the 4 cells can be cleanly cropped without touching edges.`;
  const singleMarginRule = transparentBg
    ? `- Center the single character neatly within the inner 82% of the 1:1 square canvas with balanced transparent breathing room on all sides.`
    : `- Center the single character neatly within the inner 82% of the 1:1 square canvas with balanced pure #FFFFFF breathing room on all sides.`;

  const lines: string[] = [];

  if (input.mode === "style_grid_2x2") {
    const rawIds =
      input.candidateStyleIds && input.candidateStyleIds.length === 4
        ? input.candidateStyleIds
        : pickDefaultCompareStyleIds(primaryStyle.id);
    const styles = rawIds.map(
      (id) => getStylePresetById(id) ?? primaryStyle
    );

    lines.push(
      `Create a 1:1 square character lookbook comparison sheet arranged in exactly 2 rows and 2 columns (4 equal quadrants, no outer margin, no dividing lines).`,
      `All 4 quadrants MUST depict the EXACT SAME character identity (same person/pet, hair/fur markings, outfit, colors, and signature accessories), rendered in 4 DIFFERENT art styles specified below so the user can pick their favorite look.`,
      ``,
      `[LAYOUT & CHARACTER DESIGN SHEET RULES]`,
      ...sharedDesignRules,
      quadrantMarginRule,
      ``,
      `[QUADRANT ART STYLES — STRICTLY FOLLOW PER CELL]`,
      `- (Row 1, Col 1 — Top-Left): ${styles[0].nameEn} — ${styles[0].promptSnippet}`,
      `- (Row 1, Col 2 — Top-Right): ${styles[1].nameEn} — ${styles[1].promptSnippet}`,
      `- (Row 2, Col 1 — Bottom-Left): ${styles[2].nameEn} — ${styles[2].promptSnippet}`,
      `- (Row 2, Col 2 — Bottom-Right): ${styles[3].nameEn} — ${styles[3].promptSnippet}`
    );
  } else if (input.mode === "variant_grid_2x2") {
    lines.push(
      `Create a 1:1 square character design exploration sheet arranged in exactly 2 rows and 2 columns (4 equal quadrants, no outer margin, no dividing lines).`,
      `All 4 quadrants MUST depict the EXACT SAME character in the SAME locked art style below, exploring 4 distinct proportion and personality design takes so the user can lock their favorite character sheet.`,
      ``,
      `[ART STYLE — STRICTLY LOCKED ACROSS ALL 4 QUADRANTS]`,
      primaryStyle.promptSnippet,
      ``,
      `[LAYOUT & CHARACTER DESIGN SHEET RULES]`,
      ...sharedDesignRules,
      quadrantMarginRule,
      ``,
      `[QUADRANT DESIGN VARIATIONS]`,
      `- (Row 1, Col 1 — Top-Left): ${LOOK_VARIANT_RECIPES[0].promptSnippet}`,
      `- (Row 1, Col 2 — Top-Right): ${LOOK_VARIANT_RECIPES[1].promptSnippet}`,
      `- (Row 2, Col 1 — Bottom-Left): ${LOOK_VARIANT_RECIPES[2].promptSnippet}`,
      `- (Row 2, Col 2 — Bottom-Right): ${LOOK_VARIANT_RECIPES[3].promptSnippet}`
    );
  } else {
    const deltas: string[] = [];
    for (const id of input.quickTweakIds ?? []) {
      const tweak = getLookQuickTweakById(id);
      if (tweak) deltas.push(`- ${tweak.promptDelta}`);
    }
    const customDelta = input.tweakInstruction?.trim();
    if (customDelta) {
      deltas.push(`- User refinement request: ${customDelta}`);
    }

    lines.push(
      `Create ONE single centered 1:1 character design anchor illustration (NOT a grid—only ONE character centered on the canvas).`,
      `This is a targeted refinement of Reference Image 1 (the current character look). Preserve EVERYTHING from Reference Image 1—including art style, identity, outfit, color harmony, and clean front/3-quarter character sheet framing—EXCEPT apply the exact requested edits below.`,
      ``,
      `[ART STYLE — STRICTLY LOCKED]`,
      primaryStyle.promptSnippet,
      ``,
      `[CHARACTER DESIGN ANCHOR RULES]`,
      ...sharedDesignRules,
      singleMarginRule,
      ``,
      `[REQUESTED DELTA EDITS — APPLY ONLY THESE CHANGES]`,
      ...(deltas.length > 0
        ? deltas
        : [
            `- Polish face clarity, anatomy, and clean linework while staying faithful to Reference Image 1.`,
          ])
    );
  }

  const hasReferences = input.referenceRoles.length > 0;
  const hasCharacterAnchor = input.referenceRoles.includes("character_anchor");
  const hasPrimarySubjectRef = input.referenceRoles.some(
    (role) => role === "character_anchor" || role === "character" || role === "pet"
  );
  const trimmedDesc = input.subjectDescription.trim();

  if (hasReferences) {
    lines.push(``, `[REFERENCE IMAGES — PRIMARY VISUAL SOURCE]`);
    input.referenceRoles.forEach((role, idx) => {
      lines.push(`- Reference Image ${idx + 1}: Use as ${LOOK_ROLE_LABELS[role]}.`);
    });
    if (hasCharacterAnchor) {
      lines.push(
        `- PRIORITY RULE (PHOTO-FIRST): Preserve Reference Image 1 and any user reference photo identity as the PRIMARY visual source, applying only the requested edits.`
      );
    } else if (hasPrimarySubjectRef) {
      lines.push(
        `- PRIORITY RULE (PHOTO-FIRST): The uploaded reference photo(s) are the PRIMARY visual source of truth for the protagonist. Every quadrant MUST unmistakably depict the exact person, pet, or character from the reference photo(s)—NEVER ignore the photo or substitute an unrelated character.`
      );
    } else {
      lines.push(
        `- PRIORITY RULE (PHOTO-FIRST): The uploaded reference photo(s) are PRIMARY visual elements that MUST be faithfully reproduced and prominently featured—NEVER ignore or omit them.`
      );
    }
  }

  if (trimmedDesc) {
    if (input.mode === "single_refine" && hasReferences) {
      lines.push(
        ``,
        `[SUPPLEMENTARY DESCRIPTION — SECONDARY CONTEXT ONLY]`,
        trimmedDesc,
        `- FUSION RULE (PHOTO PRIMARY + DESCRIPTION SECONDARY): Reference Image 1 and the requested delta edits take priority. Keep the subject identity from the reference photo(s) intact and only use the description above as secondary context combined with the photo.`
      );
    } else if (hasPrimarySubjectRef) {
      lines.push(
        ``,
        `[SUPPLEMENTARY DESCRIPTION — SECONDARY TO REFERENCE PHOTO(S), BLEND TOGETHER]`,
        trimmedDesc,
        `- FUSION RULE (PHOTO PRIMARY + DESCRIPTION SECONDARY): Keep the main subject from the reference photo(s) as the unmistakable protagonist across all quadrants, and creatively BLEND the description above onto them as secondary styling, costume/cosplay, theme/role, outfit, props, accessories, colors, mood, or companion elements.`,
        `- CONFLICT RESOLUTION: If the description mentions a different subject, species, character, profession, or concept than the reference photo(s), DO NOT replace or erase the subject in the reference photo. Keep the reference photo's subject as the main hero and creatively fuse the described concept with them (e.g., wearing that theme's costume/outfit/onesie/ears/accessories, styled in that role, or holding/paired with that item or companion) so BOTH the uploaded photo and the description appear clearly together.`
      );
    } else if (hasReferences) {
      lines.push(
        ``,
        `[SUPPLEMENTARY DESCRIPTION — COMBINE WITH REFERENCE PHOTO(S)]`,
        trimmedDesc,
        `- FUSION RULE (PHOTO PRIMARY + DESCRIPTION SECONDARY): Use the description above for the character/theme context while keeping the uploaded outfit/prop reference photo(s) faithfully reproduced and prominently combined with the character. Never ignore or overwrite the uploaded photo element(s).`
      );
    } else {
      lines.push(
        ``,
        `[CHARACTER / SUBJECT DESCRIPTION]`,
        trimmedDesc
      );
    }
  }

  return lines.join("\n");
}
