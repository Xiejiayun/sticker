export const CAPTION_FONT_IDS = [
  "auto",
  "rounded-cute",
  "bold-pop",
  "handwritten",
  "brush-calligraphy",
  "pixel-arcade",
] as const;

export type CaptionFontId = (typeof CAPTION_FONT_IDS)[number];
export type ConcreteCaptionFontId = Exclude<CaptionFontId, "auto">;

export const DEFAULT_CAPTION_FONT_ID: CaptionFontId = "auto";

export interface CaptionFontPreset {
  id: CaptionFontId;
  nameZh: string;
  nameEn: string;
  taglineZh: string;
  taglineEn: string;
  cssFontFamily: string;
  fontWeight: number;
  letterSpacing: string;
  italic?: boolean;
  previewRotateDeg?: number;
  promptSnippet: string;
}

export const CAPTION_FONT_PRESETS: CaptionFontPreset[] = [
  {
    id: "auto",
    nameZh: "智能匹配",
    nameEn: "Auto Match",
    taglineZh: "随所选画风自动搭配契合字体",
    taglineEn: "Matches your selected art style",
    cssFontFamily:
      '"Fredoka", "Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", "Noto Sans", system-ui, sans-serif',
    fontWeight: 800,
    letterSpacing: "0.01em",
    promptSnippet:
      "Use lettering that naturally harmonizes with the selected art style while staying bold and readable",
  },
  {
    id: "rounded-cute",
    nameZh: "软萌圆体",
    nameEn: "Rounded Cute",
    taglineZh: "圆润 Q 弹笔画，温柔治愈",
    taglineEn: "Plump rounded strokes, warm & cute",
    cssFontFamily:
      '"Fredoka", "YouYuan", "Hiragino Maru Gothic ProN", "PingFang SC", "Noto Sans", system-ui, sans-serif',
    fontWeight: 700,
    letterSpacing: "0.02em",
    promptSnippet:
      "Use plump, bubbly rounded lettering with soft circular terminals and friendly cute proportions",
  },
  {
    id: "bold-pop",
    nameZh: "粗黑潮酷",
    nameEn: "Bold Pop",
    taglineZh: "厚重醒目黑体，冲击力强",
    taglineEn: "Heavy display lettering with high impact",
    cssFontFamily:
      '"Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", "Noto Sans", system-ui, sans-serif',
    fontWeight: 900,
    letterSpacing: "-0.01em",
    promptSnippet:
      "Use extra-bold, heavy geometric sans-serif pop-art lettering with crisp punchy strokes and strong impact",
  },
  {
    id: "handwritten",
    nameZh: "手写马克笔",
    nameEn: "Handwritten Marker",
    taglineZh: "灵动俏皮手写体，涂鸦氛围",
    taglineEn: "Bouncy marker script with doodle charm",
    cssFontFamily:
      '"Comic Sans MS", "Chalkboard SE", "Bradley Hand", "KaiTi", "Kaiti SC", cursive, sans-serif',
    fontWeight: 700,
    letterSpacing: "0.03em",
    italic: true,
    previewRotateDeg: -2.5,
    promptSnippet:
      "Use playful, bouncy hand-lettered marker script with lively organic stroke variation and doodle charm",
  },
  {
    id: "brush-calligraphy",
    nameZh: "国风毛笔",
    nameEn: "Brush Ink",
    taglineZh: "飘逸书法笔锋，张力十足",
    taglineEn: "Expressive calligraphic brush strokes",
    cssFontFamily:
      '"STKaiti", "Kaiti SC", "KaiTi", "BiauKai", "Yu Mincho", Georgia, serif',
    fontWeight: 800,
    letterSpacing: "0.05em",
    promptSnippet:
      "Use expressive calligraphic brush-ink lettering with dynamic thick-to-thin strokes and subtle dry-brush flair",
  },
  {
    id: "pixel-arcade",
    nameZh: "复古像素",
    nameEn: "Pixel Arcade",
    taglineZh: "方正锯齿点阵，街机游戏感",
    taglineEn: "Crisp stepped 8-bit game lettering",
    cssFontFamily: '"Courier New", Consolas, ui-monospace, monospace',
    fontWeight: 800,
    letterSpacing: "0.08em",
    promptSnippet:
      "Use crisp blocky retro arcade pixel lettering with sharp stepped edges and classic video-game charm",
  },
];

const STYLE_DEFAULT_FONT_MAP: Record<string, ConcreteCaptionFontId> = {
  "doodle-meme": "handwritten",
  "chibi-handdrawn": "rounded-cute",
  "flat-vector": "bold-pop",
  "photo-cutout": "bold-pop",
  "american-bold": "bold-pop",
  "3d-blindbox": "rounded-cute",
  "plush-felt": "rounded-cute",
  "anime-cel": "rounded-cute",
  "paper-collage": "handwritten",
  "monochrome-manga": "bold-pop",
  "watercolor-cute": "handwritten",
  "pixel-retro": "pixel-arcade",
  "guochao-ink": "brush-calligraphy",
  "crayon-storybook": "handwritten",
  "embroidered-patch": "rounded-cute",
  "y2k-glossy": "rounded-cute",
  "retro-woodcut": "brush-calligraphy",
  "low-poly-3d": "bold-pop",
};

const FONT_ID_SET = new Set<string>(CAPTION_FONT_IDS);

export function isCaptionFontId(value: unknown): value is CaptionFontId {
  return typeof value === "string" && FONT_ID_SET.has(value);
}

export function getCaptionFontById(id: string | undefined): CaptionFontPreset | undefined {
  if (!id) return undefined;
  return CAPTION_FONT_PRESETS.find((font) => font.id === id);
}

export function resolveEffectiveCaptionFontId(
  fontId: CaptionFontId | undefined,
  styleId: string
): ConcreteCaptionFontId {
  if (fontId && fontId !== "auto" && isCaptionFontId(fontId)) {
    return fontId;
  }
  return STYLE_DEFAULT_FONT_MAP[styleId] ?? "rounded-cute";
}

export function resolveEffectiveCaptionFont(
  fontId: CaptionFontId | undefined,
  styleId: string
): CaptionFontPreset {
  const effectiveId = resolveEffectiveCaptionFontId(fontId, styleId);
  return (
    CAPTION_FONT_PRESETS.find((font) => font.id === effectiveId) ?? CAPTION_FONT_PRESETS[1]
  );
}
