import { DEFAULT_STYLE_ID, getStylePresetById } from "@/config/styles";

export type SlotMoodMotif =
  | "sunburst"
  | "sparkles"
  | "hearts"
  | "burst"
  | "question"
  | "zzz"
  | "shock"
  | "sweat"
  | "confetti"
  | "blush"
  | "steam"
  | "anger"
  | "tears"
  | "work"
  | "stars"
  | "coins"
  | "wave"
  | "paws";

export interface SlotVisualMood {
  motif: SlotMoodMotif;
  badgeEmoji: string;
  accentColor: string;
  tiltDeg: number;
}

export type StyleSurfaceKind =
  | "doodle"
  | "handdrawn"
  | "vector"
  | "photo"
  | "comic"
  | "clay3d"
  | "felt"
  | "anime"
  | "collage"
  | "manga"
  | "watercolor"
  | "pixel"
  | "ink"
  | "crayon"
  | "embroidery"
  | "jelly"
  | "woodcut"
  | "lowpoly";

export interface StyleVisualTreatment {
  surfaceKind: StyleSurfaceKind;
  monochrome: boolean;
  accentColor: string;
  captionFill: string;
  captionStroke: string;
  tintLightBg: string;
  tintDarkBg: string;
  frameRadius: string;
  frameBorderStyle: "solid" | "dashed" | "double";
  imageFilter?: string;
}

interface MoodRule {
  motif: SlotMoodMotif;
  badgeEmoji: string;
  accentColor: string;
  tiltDeg: number;
  pattern: RegExp;
}

const MOOD_RULES: MoodRule[] = [
  {
    motif: "hearts",
    badgeEmoji: "💖",
    accentColor: "#FF5D8F",
    tiltDeg: -2.5,
    pattern:
      /\b(heart|love|kiss|hug|cuddle|sweet|darling|crush|romance|date|valentine|miss u|miss you|adore)\b|比心|爱心|爱你|亲亲|抱抱|贴贴|心动|想你|恋爱|好き|大好き|사랑/i,
  },
  {
    motif: "shock",
    badgeEmoji: "⚡",
    accentColor: "#E04848",
    tiltDeg: 3.5,
    pattern:
      /\b(shock|shocked|omg|jaw|lightning|startled|stunned|wtf|exploded|mind blown|scream)\b|震惊|吓|卧槽|离谱|裂开|天塌|惊呆|えっ|まじ|헉|충격/i,
  },
  {
    motif: "anger",
    badgeEmoji: "💢",
    accentColor: "#D90429",
    tiltDeg: -3,
    pattern:
      /\b(angry|mad|rage|fuming|annoyed|grumpy|fight|bonk|punch|flip table|nope|refuse)\b|生气|气死|怒|烦|滚|打人|掀桌|哼|怒る|짜증|화남/i,
  },
  {
    motif: "burst",
    badgeEmoji: "😂",
    accentColor: "#FB8500",
    tiltDeg: 4,
    pattern:
      /\b(laugh|laughing|lol|lmao|rofl|haha|giggle|chuckle|cracking up|hilarious|funny|lost it)\b|哈哈|笑死|爆笑|憋笑|蚌埠|狂笑|破防|草|笑|ㅋㅋ|ㅎㅎ/i,
  },
  {
    motif: "tears",
    badgeEmoji: "😭",
    accentColor: "#4895EF",
    tiltDeg: -2,
    pattern:
      /\b(cry|crying|sob|tears|sad|weep|broken|plead|beg|sorry|apolog|forgive)\b|哭|泪|委屈|难过|呜呜|破防|对不起|抱歉|ごめん|泣|ㅜㅜ|ㅠㅠ/i,
  },
  {
    motif: "zzz",
    badgeEmoji: "💤",
    accentColor: "#6C63FF",
    tiltDeg: -2,
    pattern:
      /\b(sleep|sleepy|yawn|zzz|moon|night|nap|pillow|bed|tired|exhausted|lazy|sloth|bedtime)\b|晚安|困|睡觉|哈欠|躺平|累|熬夜|おやすみ|眠い|졸려|잘자/i,
  },
  {
    motif: "question",
    badgeEmoji: "❓",
    accentColor: "#8338EC",
    tiltDeg: -4,
    pattern:
      /\b(question|huh|curious|confused|skeptic|really\??|what\??|why\??|magnifying|tilt.*head|suspicious|doubt)\b|问号|嗯？|啥|真的吗|尊嘟假嘟|疑惑|黑人问号|はてな|뭐|진짜|\?|？/i,
  },
  {
    motif: "sweat",
    badgeEmoji: "💦",
    accentColor: "#3A86FF",
    tiltDeg: -1.5,
    pattern:
      /\b(sweat|awkward|oops|nervous|panic|sos|help|clown|embarrass|phew|nervously)\b|汗|尴尬|社死|救命|小丑|溜了|完了|あせ|어색|큰일/i,
  },
  {
    motif: "steam",
    badgeEmoji: "🧋",
    accentColor: "#D4A373",
    tiltDeg: 2,
    pattern:
      /\b(coffee|tea|boba|drink|eat|eating|food|snack|hungry|noodle|cake|pizza|burger|skewer|meal|lunch|dinner|feast)\b|奶茶|咖啡|干饭|吃|喝|饿|宵夜|美食|火锅|烧烤|お茶|コーヒー|커피|배고파/i,
  },
  {
    motif: "coins",
    badgeEmoji: "🧧",
    accentColor: "#E63946",
    tiltDeg: 2.5,
    pattern:
      /\b(coin|money|cash|rich|payday|wealth|bonus|fortune|red envelope|salary|gold)\b|发财|红包|暴富|钱|工资|搞钱|锦鲤|招财|お金|돈/i,
  },
  {
    motif: "work",
    badgeEmoji: "💻",
    accentColor: "#457B9D",
    tiltDeg: 1.5,
    pattern:
      /\b(laptop|keyboard|office|desk|work|meeting|overtime|code|bug|deploy|study|exam|deadline|email|boss|clock)\b|上班|下班|加班|摸鱼|开会|工作|学习|考试|电脑|打工人|お疲れ|퇴근|출근/i,
  },
  {
    motif: "confetti",
    badgeEmoji: "🎉",
    accentColor: "#F72585",
    tiltDeg: 3,
    pattern:
      /\b(clap|celebrat|yay|party|confetti|trophy|win|victory|cheer|fist|let's go|go!|hooray|congrat|happy birthday|festive|firework)\b|太棒|恭喜|冲呀|冲鸭|加油|庆祝|干杯|厉害|やった|おめでとう|축하|화이팅/i,
  },
  {
    motif: "blush",
    badgeEmoji: "🌸",
    accentColor: "#FF8FAB",
    tiltDeg: -2,
    pattern:
      /\b(shy|blush|peek|bashful|cute|fluster|uwu|innocent|thank|grateful|flower|bow)\b|害羞|谢谢|感谢|不好意思|脸红|萌|ありがとう|감사|고마워/i,
  },
  {
    motif: "stars",
    badgeEmoji: "😎",
    accentColor: "#264653",
    tiltDeg: -2.5,
    pattern:
      /\b(sunglasses|cool|boss|swagger|smug|proud|flex|genius|king|queen|gg|epic|lit|fire)\b|墨镜|酷|大佬|稳|牛|自信|帅|すごい|멋져/i,
  },
  {
    motif: "sparkles",
    badgeEmoji: "👌",
    accentColor: "#2EC4B6",
    tiltDeg: 2,
    pattern:
      /\b(ok|okay|thumbs up|thumb|salute|check|got it|agree|nod|roger|deal|sure|yes|done|approved|good)\b|收到|赞同|搞定|好的|没问题|行|安排|了解|承知|ㅇㅋ|좋아|알겠/i,
  },
  {
    motif: "sunburst",
    badgeEmoji: "☀️",
    accentColor: "#FFB703",
    tiltDeg: -2,
    pattern:
      /\b(morning|hello|hi|hey|greet|sun|sunny|welcome|stretch)\b|早安|早上好|你好|哈喽|嗨|おはよう|안녕/i,
  },
  {
    motif: "wave",
    badgeEmoji: "👋",
    accentColor: "#00B4D8",
    tiltDeg: 3,
    pattern:
      /\b(bye|goodbye|see ya|later|farewell|waving|wave|handkerchief)\b|拜拜|再见|先走|溜|またね|바이|잘가/i,
  },
  {
    motif: "paws",
    badgeEmoji: "🐾",
    accentColor: "#F4A261",
    tiltDeg: -2,
    pattern:
      /\b(paw|meow|woof|purr|cat|dog|pet|treat|tail|belly|scratch|snuggle)\b|喵|汪|毛孩|爪|摸头|撸猫|猫|狗/i,
  },
];

const FALLBACK_MOODS: SlotVisualMood[] = [
  { motif: "sparkles", badgeEmoji: "✨", accentColor: "#2EC4B6", tiltDeg: -2 },
  { motif: "sunburst", badgeEmoji: "🌟", accentColor: "#FFB703", tiltDeg: 2 },
  { motif: "hearts", badgeEmoji: "💕", accentColor: "#FF5D8F", tiltDeg: -1.5 },
  { motif: "confetti", badgeEmoji: "🎈", accentColor: "#FB5607", tiltDeg: 2.5 },
  { motif: "stars", badgeEmoji: "💫", accentColor: "#8338EC", tiltDeg: -2.5 },
  { motif: "blush", badgeEmoji: "🍀", accentColor: "#3A86FF", tiltDeg: 1.5 },
];

export function classifySlotVisual(
  pose: string,
  caption: string,
  slotIndex: number,
  poseZh?: string
): SlotVisualMood {
  const combined = `${pose} ${poseZh ?? ""} ${caption}`.trim();
  if (combined) {
    for (const rule of MOOD_RULES) {
      if (rule.pattern.test(combined)) {
        return {
          motif: rule.motif,
          badgeEmoji: rule.badgeEmoji,
          accentColor: rule.accentColor,
          tiltDeg: rule.tiltDeg,
        };
      }
    }
  }
  return FALLBACK_MOODS[Math.abs(slotIndex) % FALLBACK_MOODS.length];
}

const STYLE_TREATMENTS: Record<string, Omit<StyleVisualTreatment, "accentColor">> = {
  "doodle-meme": {
    surfaceKind: "doodle",
    monochrome: false,
    captionFill: "#FFE14D",
    captionStroke: "#1E1B2E",
    tintLightBg: "#F7FEFD",
    tintDarkBg: "#182328",
    frameRadius: "46% 54% 50% 50% / 52% 48% 52% 48%",
    frameBorderStyle: "dashed",
  },
  "chibi-handdrawn": {
    surfaceKind: "handdrawn",
    monochrome: false,
    captionFill: "#FF9EB5",
    captionStroke: "#2B1E2E",
    tintLightBg: "#FFF7FA",
    tintDarkBg: "#251C26",
    frameRadius: "9999px",
    frameBorderStyle: "solid",
  },
  "flat-vector": {
    surfaceKind: "vector",
    monochrome: false,
    captionFill: "#4CC9F0",
    captionStroke: "#152238",
    tintLightBg: "#F3F8FF",
    tintDarkBg: "#172033",
    frameRadius: "1.25rem",
    frameBorderStyle: "solid",
  },
  "photo-cutout": {
    surfaceKind: "photo",
    monochrome: false,
    captionFill: "#FFE66D",
    captionStroke: "#1E1B2E",
    tintLightBg: "#F4FAFA",
    tintDarkBg: "#1B2429",
    frameRadius: "1.1rem",
    frameBorderStyle: "solid",
  },
  "american-bold": {
    surfaceKind: "comic",
    monochrome: false,
    captionFill: "#FFBE0B",
    captionStroke: "#14111F",
    tintLightBg: "#FFF6EE",
    tintDarkBg: "#271B18",
    frameRadius: "1rem",
    frameBorderStyle: "solid",
  },
  "3d-blindbox": {
    surfaceKind: "clay3d",
    monochrome: false,
    captionFill: "#FFD166",
    captionStroke: "#231B2E",
    tintLightBg: "#FFFBF0",
    tintDarkBg: "#25201A",
    frameRadius: "9999px",
    frameBorderStyle: "solid",
  },
  "plush-felt": {
    surfaceKind: "felt",
    monochrome: false,
    captionFill: "#FFCB9A",
    captionStroke: "#2B211E",
    tintLightBg: "#FFF9F2",
    tintDarkBg: "#26201C",
    frameRadius: "9999px",
    frameBorderStyle: "dashed",
  },
  "anime-cel": {
    surfaceKind: "anime",
    monochrome: false,
    captionFill: "#C8B6FF",
    captionStroke: "#1D1633",
    tintLightBg: "#F8F6FF",
    tintDarkBg: "#1E1A2E",
    frameRadius: "1.25rem",
    frameBorderStyle: "solid",
  },
  "paper-collage": {
    surfaceKind: "collage",
    monochrome: false,
    captionFill: "#F4A261",
    captionStroke: "#1E1B2E",
    tintLightBg: "#FFF8F2",
    tintDarkBg: "#261F1A",
    frameRadius: "0.95rem",
    frameBorderStyle: "dashed",
  },
  "monochrome-manga": {
    surfaceKind: "manga",
    monochrome: true,
    captionFill: "#D4D4DC",
    captionStroke: "#111118",
    tintLightBg: "#F5F5F7",
    tintDarkBg: "#1A1A20",
    frameRadius: "0.75rem",
    frameBorderStyle: "solid",
    imageFilter: "grayscale(1) contrast(1.08)",
  },
  "watercolor-cute": {
    surfaceKind: "watercolor",
    monochrome: false,
    captionFill: "#8ECAE6",
    captionStroke: "#1E2A38",
    tintLightBg: "#F4FAFD",
    tintDarkBg: "#18232B",
    frameRadius: "9999px",
    frameBorderStyle: "solid",
  },
  "pixel-retro": {
    surfaceKind: "pixel",
    monochrome: false,
    captionFill: "#B388FF",
    captionStroke: "#161129",
    tintLightBg: "#F7F3FF",
    tintDarkBg: "#1C162B",
    frameRadius: "0.35rem",
    frameBorderStyle: "solid",
  },
  "guochao-ink": {
    surfaceKind: "ink",
    monochrome: false,
    captionFill: "#FF7B7B",
    captionStroke: "#231414",
    tintLightBg: "#FFF6F5",
    tintDarkBg: "#261A1A",
    frameRadius: "1.1rem",
    frameBorderStyle: "double",
  },
  "crayon-storybook": {
    surfaceKind: "crayon",
    monochrome: false,
    captionFill: "#A7F3A0",
    captionStroke: "#1F2E1E",
    tintLightBg: "#F7FDF5",
    tintDarkBg: "#1B261C",
    frameRadius: "48% 52% 49% 51% / 50% 48% 52% 50%",
    frameBorderStyle: "dashed",
  },
  "embroidered-patch": {
    surfaceKind: "embroidery",
    monochrome: false,
    captionFill: "#F2B5C4",
    captionStroke: "#2A1B24",
    tintLightBg: "#FDF6F8",
    tintDarkBg: "#251C22",
    frameRadius: "1.2rem",
    frameBorderStyle: "dashed",
  },
  "y2k-glossy": {
    surfaceKind: "jelly",
    monochrome: false,
    captionFill: "#80EDFF",
    captionStroke: "#182235",
    tintLightBg: "#F2FCFF",
    tintDarkBg: "#16232E",
    frameRadius: "1.35rem",
    frameBorderStyle: "solid",
  },
  "retro-woodcut": {
    surfaceKind: "woodcut",
    monochrome: false,
    captionFill: "#E2B487",
    captionStroke: "#241911",
    tintLightBg: "#FBF7F2",
    tintDarkBg: "#241D17",
    frameRadius: "0.65rem",
    frameBorderStyle: "double",
  },
  "low-poly-3d": {
    surfaceKind: "lowpoly",
    monochrome: false,
    captionFill: "#A3D977",
    captionStroke: "#1A2618",
    tintLightBg: "#F6FBF2",
    tintDarkBg: "#1A241A",
    frameRadius: "0.75rem",
    frameBorderStyle: "solid",
  },
};

export function getStyleVisualTreatment(styleId: string): StyleVisualTreatment {
  const preset = getStylePresetById(styleId) ?? getStylePresetById(DEFAULT_STYLE_ID)!;
  const spec = STYLE_TREATMENTS[preset.id] ?? STYLE_TREATMENTS[DEFAULT_STYLE_ID];
  return {
    ...spec,
    accentColor: preset.accentColor,
  };
}

/**
 * Generates crisp multi-directional outline shadow for sticker captions so lettering
 * reads cleanly on both light and dark chat previews across all browsers.
 */
export function buildStickerTextOutlineShadow(strokeColor: string): string {
  return [
    `-1.5px -1.5px 0 ${strokeColor}`,
    `1.5px -1.5px 0 ${strokeColor}`,
    `-1.5px 1.5px 0 ${strokeColor}`,
    `1.5px 1.5px 0 ${strokeColor}`,
    `0 -1.5px 0 ${strokeColor}`,
    `0 1.5px 0 ${strokeColor}`,
    `-1.5px 0 0 ${strokeColor}`,
    `1.5px 0 0 ${strokeColor}`,
    `0 2px 3px rgba(30, 27, 46, 0.28)`,
  ].join(", ");
}
