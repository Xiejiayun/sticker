import type { CaptionLanguage } from "./captions.mjs";
import type { StylePreset } from "./styles";
import type { ThemePack } from "./themes";
import type { StorePlatformId } from "@/lib/slicer/platform-specs";

export interface MarketProfile {
  locale: CaptionLanguage;
  defaultStyleId: string;
  recommendedStyleIds: string[];
  defaultThemeId: string;
  recommendedThemeIds: string[];
  defaultExportPlatform: StorePlatformId;
  exportPlatformOrder: StorePlatformId[];
  /** Markets where pure visual reaction stickers without captions are especially popular. */
  preferNoTextOption: boolean;
  /** Cultural & slang guidance injected into the AI custom theme planner. */
  culturalPromptGuidance: string;
  /** Script-specific typography & cultural safety guidance for image sheet generation. */
  typographyAndSafetyHint?: string;
}

const ALL_PLATFORMS: StorePlatformId[] = [
  "wechat",
  "line",
  "kakaotalk",
  "whatsapp",
  "imessage",
  "telegram",
  "discord",
  "slack",
];

export const MARKET_PROFILES: Record<CaptionLanguage, MarketProfile> = {
  zh: {
    locale: "zh",
    defaultStyleId: "doodle-meme",
    recommendedStyleIds: [
      "doodle-meme",
      "3d-blindbox",
      "chibi-handdrawn",
      "guochao-ink",
      "photo-cutout",
      "plush-felt",
    ],
    defaultThemeId: "daily-essentials",
    recommendedThemeIds: [
      "daily-essentials",
      "meme-chaos",
      "office-worker",
      "cute-pet",
      "couple-love",
      "festive-celebration",
    ],
    defaultExportPlatform: "wechat",
    exportPlatformOrder: [
      "wechat",
      "telegram",
      "line",
      "whatsapp",
      "imessage",
      "discord",
      "slack",
      "kakaotalk",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Use natural, witty Mainland China WeChat chat idioms (e.g., playful office humor, warm greetings, expressive slang) in concise 2–4 character Simplified Chinese.",
    typographyAndSafetyHint:
      "Render crisp, bold Simplified Chinese characters with high visual contrast.",
  },
  "zh-TW": {
    locale: "zh-TW",
    defaultStyleId: "chibi-handdrawn",
    recommendedStyleIds: [
      "chibi-handdrawn",
      "doodle-meme",
      "crayon-storybook",
      "watercolor-cute",
      "3d-blindbox",
      "plush-felt",
    ],
    defaultThemeId: "zh-tw-sassy",
    recommendedThemeIds: [
      "zh-tw-sassy",
      "daily-essentials",
      "office-worker",
      "cute-pet",
      "polite-etiquette",
      "foodie-life",
    ],
    defaultExportPlatform: "line",
    exportPlatformOrder: [
      "line",
      "wechat",
      "imessage",
      "whatsapp",
      "telegram",
      "discord",
      "slack",
      "kakaotalk",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Use authentic Taiwanese Mandarin LINE sticker phrasing (e.g., cheeky/deadpan humor like 好喔, 傻眼, 母湯喔, 笑死, 讚啦, 拍謝, or polite office LINE replies) strictly in Traditional Chinese. Avoid Mainland-only slang.",
    typographyAndSafetyHint:
      "Use Traditional Chinese (繁體中文) characters only — never mix in Simplified Chinese glyphs. Keep lettering bold and easy to read at LINE sticker size.",
  },
  ja: {
    locale: "ja",
    defaultStyleId: "chibi-handdrawn",
    recommendedStyleIds: [
      "chibi-handdrawn",
      "watercolor-cute",
      "crayon-storybook",
      "anime-cel",
      "monochrome-manga",
      "plush-felt",
    ],
    defaultThemeId: "ja-keigo-daily",
    recommendedThemeIds: [
      "ja-keigo-daily",
      "polite-etiquette",
      "daily-essentials",
      "cute-pet",
      "couple-love",
      "chill-sloth",
    ],
    defaultExportPlatform: "line",
    exportPlatformOrder: [
      "line",
      "imessage",
      "discord",
      "slack",
      "whatsapp",
      "telegram",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Japanese LINE sticker culture: clear, low-pressure, practical one-sticker replies. Use respectful keigo (丁寧語/敬語 like お疲れ様です, 承知しました, ありがとうございます) for polite/office tones, and soft friendly casual Japanese (了解!, ありがとう, おつかれ〜) for casual tones.",
    typographyAndSafetyHint:
      "Use bold, generously sized, highly legible Japanese lettering (デカ文字 style) that remains readable at small LINE chat dimensions.",
  },
  ko: {
    locale: "ko",
    defaultStyleId: "doodle-meme",
    recommendedStyleIds: [
      "doodle-meme",
      "crayon-storybook",
      "plush-felt",
      "chibi-handdrawn",
      "3d-blindbox",
      "y2k-glossy",
    ],
    defaultThemeId: "ko-k-meme",
    recommendedThemeIds: [
      "ko-k-meme",
      "office-worker",
      "cute-pet",
      "couple-love",
      "chill-sloth",
      "daily-essentials",
    ],
    defaultExportPlatform: "kakaotalk",
    exportPlatformOrder: [
      "kakaotalk",
      "line",
      "imessage",
      "discord",
      "telegram",
      "whatsapp",
      "slack",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Korean KakaoTalk Emoticon culture: deadpan/low-effort charm, cute-meets-relatable office exhaustion, and warm playful banter. Use respectful jondaetmal (존댓말 like 감사합니다, 수고하셨습니다, 확인했습니다) for polite tone, and punchy modern Korean chat slang (ㅋㅋㅋ, 킹받네, 퇴근시켜줘, 럭키비키) for funny/casual tones.",
    typographyAndSafetyHint:
      "Render clean, crisp rounded Hangul characters with clear spacing and strong readability.",
  },
  en: {
    locale: "en",
    defaultStyleId: "photo-cutout",
    recommendedStyleIds: [
      "photo-cutout",
      "american-bold",
      "pixel-retro",
      "flat-vector",
      "doodle-meme",
      "y2k-glossy",
    ],
    defaultThemeId: "en-reaction-memes",
    recommendedThemeIds: [
      "en-reaction-memes",
      "cute-pet",
      "office-worker",
      "gamer-squad",
      "chill-sloth",
      "daily-essentials",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "imessage",
      "discord",
      "slack",
      "telegram",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: true,
    culturalPromptGuidance:
      "Follow Western iMessage/WhatsApp/Discord/Slack sticker culture: reaction-first, witty, deadpan, expressive, and ultra-concise (1–2 words like 'No cap', 'Side-eye', 'Cooked', 'LGTM', 'On it!', 'Mood'). Avoid stiff literal translations of Chinese greetings or formal platitudes.",
    typographyAndSafetyHint:
      "Use punchy bold comic/sticker lettering for short English phrases, keeping text compact so facial reactions remain the star.",
  },
  es: {
    locale: "es",
    defaultStyleId: "photo-cutout",
    recommendedStyleIds: [
      "photo-cutout",
      "american-bold",
      "anime-cel",
      "doodle-meme",
      "3d-blindbox",
      "chibi-handdrawn",
    ],
    defaultThemeId: "latam-zoeira",
    recommendedThemeIds: [
      "latam-zoeira",
      "cute-pet",
      "couple-love",
      "bestie-vibes",
      "daily-essentials",
      "foodie-life",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "telegram",
      "imessage",
      "discord",
      "slack",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Spanish/Latin American WhatsApp sticker culture: warm, dramatic, expressive, and funny (e.g., ¿Qué onda?, A mimir, ¡Chisme!, ¡Qué drama!, Tranqui, TQM, ¡Vamooos!, Bendiciones). Keep language broadly understood across Latin America and Spain and keep it family-friendly.",
  },
  pt: {
    locale: "pt",
    defaultStyleId: "photo-cutout",
    recommendedStyleIds: [
      "photo-cutout",
      "doodle-meme",
      "american-bold",
      "3d-blindbox",
      "crayon-storybook",
      "y2k-glossy",
    ],
    defaultThemeId: "latam-zoeira",
    recommendedThemeIds: [
      "latam-zoeira",
      "cute-pet",
      "meme-chaos",
      "office-worker",
      "couple-love",
      "daily-essentials",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "telegram",
      "imessage",
      "discord",
      "slack",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Brazilian WhatsApp figurinhas culture: energetic zoeira humor, expressive reactions, Friday/coffee energy, and warm banter (e.g., Sextou!, Kkkkk, Socorro!, Amei!, Fofoca?, Bora!, Valeu!, Calma aí, Chocado!). Use natural Brazilian Portuguese.",
  },
  fr: {
    locale: "fr",
    defaultStyleId: "watercolor-cute",
    recommendedStyleIds: [
      "watercolor-cute",
      "flat-vector",
      "retro-woodcut",
      "crayon-storybook",
      "doodle-meme",
      "paper-collage",
    ],
    defaultThemeId: "euro-dry-wit",
    recommendedThemeIds: [
      "euro-dry-wit",
      "cute-pet",
      "chill-sloth",
      "foodie-life",
      "couple-love",
      "daily-essentials",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "imessage",
      "telegram",
      "discord",
      "slack",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: true,
    culturalPromptGuidance:
      "Follow French chat sticker culture: dry wit, charming understatement, cozy café/apéro lifestyle, and natural colloquialisms (e.g., Coucou !, Bof..., La flemme, MDR, Grave !, Apéro ?, Nickel !, Bisous). Avoid cheesy literal translations.",
  },
  de: {
    locale: "de",
    defaultStyleId: "flat-vector",
    recommendedStyleIds: [
      "flat-vector",
      "crayon-storybook",
      "plush-felt",
      "retro-woodcut",
      "photo-cutout",
      "doodle-meme",
    ],
    defaultThemeId: "euro-dry-wit",
    recommendedThemeIds: [
      "euro-dry-wit",
      "office-worker",
      "cute-pet",
      "chill-sloth",
      "daily-essentials",
      "polite-etiquette",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "telegram",
      "imessage",
      "slack",
      "discord",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: true,
    culturalPromptGuidance:
      "Follow German/DACH WhatsApp sticker culture: direct, concise, dry deadpan humor, coffee & Feierabend rituals, and warm weekend wishes (e.g., Moin!, Feierabend!, Läuft!, Passt!, Kaffee?, Kein Stress, Na ja..., Schönes WE!).",
  },
  ar: {
    locale: "ar",
    defaultStyleId: "3d-blindbox",
    recommendedStyleIds: [
      "3d-blindbox",
      "flat-vector",
      "watercolor-cute",
      "embroidered-patch",
      "chibi-handdrawn",
      "photo-cutout",
    ],
    defaultThemeId: "warm-hospitality-festive",
    recommendedThemeIds: [
      "warm-hospitality-festive",
      "polite-etiquette",
      "daily-essentials",
      "cute-pet",
      "couple-love",
      "foodie-life",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "telegram",
      "imessage",
      "discord",
      "slack",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Arabic/MENA WhatsApp sticker culture: warm hospitality, blessings, coffee/tea moments, Ramadan/Eid joy, and lively family-friendly reactions (e.g., هلا والله, يسلمو, ما شاء الله, تم!, أبشر!, قهوة؟, رمضان كريم, عيد مبارك). Keep every pose culturally respectful — avoid alcohol, pigs, or offensive hand gestures.",
    typographyAndSafetyHint:
      "Keep Arabic captions short (1–3 words) with clean connected RTL script. Keep all props culturally respectful (use coffee/tea/lanterns rather than alcoholic drinks).",
  },
  hi: {
    locale: "hi",
    defaultStyleId: "american-bold",
    recommendedStyleIds: [
      "american-bold",
      "photo-cutout",
      "3d-blindbox",
      "flat-vector",
      "chibi-handdrawn",
      "y2k-glossy",
    ],
    defaultThemeId: "warm-hospitality-festive",
    recommendedThemeIds: [
      "warm-hospitality-festive",
      "daily-essentials",
      "meme-chaos",
      "foodie-life",
      "cute-pet",
      "couple-love",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "telegram",
      "imessage",
      "discord",
      "slack",
      "line",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Indian WhatsApp sticker culture: lively chai/food banter, warm Namaste greetings, expressive Bollywood-style drama, and vibrant festival joy (Diwali, Holi, celebrations). Keep Devanagari captions ultra-short (1–2 crisp common words like नमस्ते, चाय?, वाह!, मस्त!, सही है, पक्का!) for clear rendering.",
    typographyAndSafetyHint:
      "Render crisp, bold Devanagari script with intact top shirorekha bars and clear spacing; keep captions concise (1–2 words).",
  },
  id: {
    locale: "id",
    defaultStyleId: "chibi-handdrawn",
    recommendedStyleIds: [
      "chibi-handdrawn",
      "doodle-meme",
      "anime-cel",
      "3d-blindbox",
      "y2k-glossy",
      "photo-cutout",
    ],
    defaultThemeId: "warm-hospitality-festive",
    recommendedThemeIds: [
      "warm-hospitality-festive",
      "meme-chaos",
      "cute-pet",
      "couple-love",
      "chill-sloth",
      "daily-essentials",
    ],
    defaultExportPlatform: "whatsapp",
    exportPlatformOrder: [
      "whatsapp",
      "line",
      "telegram",
      "imessage",
      "discord",
      "slack",
      "kakaotalk",
      "wechat",
    ],
    preferNoTextOption: false,
    culturalPromptGuidance:
      "Follow Indonesian WhatsApp & LINE sticker culture: playful, warm, acronym-friendly everyday humor (e.g., Wkwkwk, Santuy, Gas!, Mager, Otw, Mantap!, Siap!, Semangat!, Gemoy!) plus respectful Ramadan/Lebaran greetings. Keep poses culturally respectful (avoid alcohol or pigs).",
  },
};

export function getMarketProfile(locale: string): MarketProfile {
  if (Object.hasOwn(MARKET_PROFILES, locale)) {
    return MARKET_PROFILES[locale as CaptionLanguage];
  }
  return MARKET_PROFILES.en;
}

export function getOrderedStylesForLocale(
  locale: string,
  styles: readonly StylePreset[]
): StylePreset[] {
  const { recommendedStyleIds } = getMarketProfile(locale);
  const rank = new Map(recommendedStyleIds.map((id, idx) => [id, idx]));
  return [...styles].sort((a, b) => {
    const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

export function getOrderedThemesForLocale(
  locale: string,
  themes: readonly ThemePack[]
): ThemePack[] {
  const { recommendedThemeIds } = getMarketProfile(locale);
  const rank = new Map(recommendedThemeIds.map((id, idx) => [id, idx]));
  return [...themes].sort((a, b) => {
    const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

export function getOrderedPlatformsForLocale(locale: string): StorePlatformId[] {
  const preferred = getMarketProfile(locale).exportPlatformOrder;
  const seen = new Set(preferred);
  const rest = ALL_PLATFORMS.filter((id) => !seen.has(id));
  return [...preferred, ...rest];
}
