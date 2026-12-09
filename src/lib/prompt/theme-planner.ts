import { CAPTION_LANGUAGE_NAMES, MAX_CAPTION_LENGTH, truncateCaption, type CaptionLanguage } from "@/config/captions.mjs";
import { getMarketProfile } from "@/config/markets";
import { getStylePresetById } from "@/config/styles";
import { buildCustomActionPose, sanitizeCustomAction } from "@/config/themes";
import type { CaptionMode, GridSize, StickerSlotSnapshot } from "@/db/schema";

export type ThemePlanTone = "auto" | "cute" | "funny" | "sarcastic" | "polite";

export interface PlanCustomThemeInput {
  idea: string;
  gridSize: GridSize;
  captionMode: CaptionMode;
  tone?: ThemePlanTone;
  locale?: CaptionLanguage;
  styleId?: string;
  subjectDescription?: string;
}

export class ThemePlannerNotConfiguredError extends Error {
  readonly code = "LLM_NOT_CONFIGURED";
  constructor() {
    super("AI theme planner is not configured");
  }
}

const TONE_GUIDANCE: Record<ThemePlanTone, string> = {
  auto: "Match the natural vibe of the user's theme idea.",
  cute: "Warm, adorable, sweet, healing, and expressive.",
  funny: "Comedic, exaggerated, meme-worthy, and playful.",
  sarcastic: "Witty, deadpan, teasing banter (friendly and safe-for-work).",
  polite: "Courteous, warm, friendly, and suitable for colleagues or elders.",
};

const TRANSIENT_PLANNER_STATUSES = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524]);

function getPlannerConfig() {
  const explicitlyDisabled = process.env.LLM_THEME_PLAN_ENABLED === "false";
  const apiKey = (
    process.env.LLM_THEME_PLAN_API_KEY ||
    process.env.LLM_ENHANCE_API_KEY ||
    ""
  ).trim();
  const apiBase = (
    process.env.LLM_THEME_PLAN_API_BASE ||
    process.env.LLM_ENHANCE_API_BASE ||
    "https://openrouter.ai/api/v1"
  ).replace(/\/$/, "");
  const model =
    process.env.LLM_THEME_PLAN_MODEL ||
    process.env.LLM_ENHANCE_MODEL ||
    "google/gemini-2.5-flash";

  return {
    configured: !explicitlyDisabled && apiKey.length > 0,
    apiKey,
    apiBase,
    model,
  };
}

export function isThemePlannerConfigured(): boolean {
  return getPlannerConfig().configured;
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  const firstBracket = candidate.indexOf("[");
  const lastBracket = candidate.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    return candidate.slice(firstBracket, lastBracket + 1);
  }
  return candidate;
}

function sanitizeCaptionText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return truncateCaption(raw
    .replace(/["`\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim());
}

function resolveSlotCaption(rec: Record<string, unknown>, captionMode: CaptionMode): string {
  if (captionMode === "none") return "";

  const direct = sanitizeCaptionText(rec.caption);
  if (direct) return direct;

  const modeLower = captionMode.toLowerCase();
  const modeNormalized = modeLower.replace(/[^a-z0-9]/g, "");
  const modePascal = modeLower
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((seg) => seg[0].toUpperCase() + seg.slice(1))
    .join("");
  const modeSnake = modeLower.replace(/[^a-z0-9]+/g, "_");
  const primarySubtag = modeLower.split("-")[0];
  const primaryPascal = primarySubtag
    ? primarySubtag[0].toUpperCase() + primarySubtag.slice(1)
    : "";

  // Check exact locale-suffixed caption keys first (e.g., captionJa, caption_ja, captionZhHant, caption_zh_hant).
  const candidateKeys = [
    `caption${modePascal}`,
    `caption_${modeSnake}`,
    `caption-${modeLower}`,
    ...(primaryPascal && primaryPascal !== modePascal
      ? [`caption${primaryPascal}`, `caption_${primarySubtag}`, `caption-${primarySubtag}`]
      : []),
    `text${modePascal}`,
    `text_${modeSnake}`,
    "captionText",
    "caption_text",
    "text",
    "label",
  ];

  for (const key of candidateKeys) {
    const val = sanitizeCaptionText(rec[key]);
    if (val) return val;
  }

  // Case-insensitive scan for any key matching caption*<locale> (e.g., Caption_JA, captionJA, jaCaption).
  for (const [key, rawVal] of Object.entries(rec)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (
      normalizedKey === `caption${modeNormalized}` ||
      normalizedKey === `${modeNormalized}caption` ||
      (primarySubtag &&
        (normalizedKey === `caption${primarySubtag}` ||
          normalizedKey === `${primarySubtag}caption`))
    ) {
      const val = sanitizeCaptionText(rawVal);
      if (val) return val;
    }
  }

  // Legacy zh/en cross-fallback (never silently substitute English/Chinese when another language was requested)
  const captionZh = sanitizeCaptionText(rec.captionZh ?? rec.caption_zh);
  const captionEn = sanitizeCaptionText(rec.captionEn ?? rec.caption_en);
  if (captionMode === "zh") return captionZh || captionEn;
  if (captionMode === "en") return captionEn || captionZh;

  return "";
}

export function parseThemePlanResponse(
  rawContent: string,
  options: {
    gridSize: GridSize;
    captionMode: CaptionMode;
    locale?: CaptionLanguage;
  }
): StickerSlotSnapshot[] {
  const expectedCount = options.gridSize === "4x4" ? 16 : 9;
  const jsonText = extractJsonText(rawContent);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("AI returned malformed JSON for theme plan");
  }

  const rawSlots = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { slots?: unknown }).slots)
      ? (parsed as { slots: unknown[] }).slots
      : null;

  if (!rawSlots || rawSlots.length < expectedCount) {
    throw new Error(`AI returned too few slots (expected ${expectedCount})`);
  }

  const preferZh = options.locale === "zh" || (!options.locale && options.captionMode === "zh");
  const result: StickerSlotSnapshot[] = [];

  for (let i = 0; i < expectedCount; i++) {
    const item = rawSlots[i];
    if (!item || typeof item !== "object") {
      throw new Error(`Invalid slot entry at index ${i}`);
    }
    const rec = item as Record<string, unknown>;
    const rawPoseZh = typeof rec.poseZh === "string" ? sanitizeCustomAction(rec.poseZh) : "";
    const rawPoseEn = typeof rec.pose === "string" ? sanitizeCustomAction(rec.pose) : "";
    const localizedAction = typeof rec.action === "string" ? sanitizeCustomAction(rec.action) : "";
    const chosenAction = localizedAction || (preferZh ? (rawPoseZh || rawPoseEn) : (rawPoseEn || rawPoseZh));

    if (!chosenAction) {
      throw new Error(`Empty action description at index ${i}`);
    }

    const built = buildCustomActionPose(chosenAction, 0);
    const caption = resolveSlotCaption(rec, options.captionMode);
    if (options.captionMode !== "none" && !caption) {
      throw new Error(`Missing ${options.captionMode} caption at index ${i}`);
    }

    result.push({
      index: i,
      pose: built.pose,
      poseZh: rawPoseZh || built.poseZh,
      caption,
      customPose: chosenAction,
    });
  }

  return result;
}

async function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isTransientNetworkError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError" || err.name === "TimeoutError") return false;
  return /fetch failed|network|econnreset|etimedout|econnrefused|socket|connection closed|terminated/i.test(
    err.message
  );
}

export async function planCustomThemeSlots(
  input: PlanCustomThemeInput,
  signal?: AbortSignal
): Promise<StickerSlotSnapshot[]> {
  const config = getPlannerConfig();
  if (!config.configured) {
    throw new ThemePlannerNotConfiguredError();
  }

  const count = input.gridSize === "4x4" ? 16 : 9;
  const tone = input.tone ?? "auto";
  const style = input.styleId ? getStylePresetById(input.styleId) : undefined;
  const targetMarketLocale = input.captionMode !== "none" ? input.captionMode : (input.locale ?? "en");
  const market = getMarketProfile(targetMarketLocale);
  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(25_000)])
    : AbortSignal.timeout(25_000);

  const systemPrompt = [
    `You are a chat sticker pack director. Plan exactly ${count} distinct, visually expressive sticker poses for a ${input.gridSize} sticker sheet.`,
    `Return ONLY valid JSON with shape: {"slots":[{"pose":"short English visual action (<=55 chars)","action":"short visual action in the interface language (<=60 chars)","caption":"caption in the requested language"}]}`,
    `- Write each action in ${CAPTION_LANGUAGE_NAMES[input.locale ?? "en"]} for the editor. The interface language and caption language may be different.`,
    input.captionMode === "none"
      ? `- Set every caption to an empty string. No written captions are wanted.`
      : `- Write each caption naturally in ${CAPTION_LANGUAGE_NAMES[input.captionMode]}, using its native script. Keep it short (1–3 words, at most ${MAX_CAPTION_LENGTH} visible characters). Do not use English captions unless English is selected.`,
    `Rules:`,
    `- Exactly ${count} items in "slots", all visibly distinct in gesture, expression, and small props.`,
    `- Describe concrete visual actions/expressions (hands, face, props) suitable for small chat stickers.`,
    `- Keep everything safe-for-work, friendly, and copyright-free.`,
    `- Cultural adaptation: ${market.culturalPromptGuidance}`,
    `- Avoid stiff literal translations of memes from other languages; use authentic local chat expressions.`,
    `- Tone: ${TONE_GUIDANCE[tone]}`,
  ].join("\n");

  const userLines = [`Theme idea: ${input.idea.trim()}`];
  if (style) {
    userLines.push(`Art style context: ${style.nameEn} (${style.nameZh})`);
  }
  if (input.subjectDescription?.trim()) {
    userLines.push(`Character/subject context: ${input.subjectDescription.trim().slice(0, 200)}`);
  }

  const basePayload: Record<string, unknown> = {
    model: config.model,
    temperature: 0.7,
    max_tokens: count === 16 ? 1800 : 1100,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userLines.join("\n") },
    ],
  };

  const retryDelayRaw = process.env.LLM_THEME_PLAN_RETRY_DELAY_MS?.trim();
  const parsedRetryDelay = retryDelayRaw ? Number.parseInt(retryDelayRaw, 10) : 350;
  const retryDelayMs =
    Number.isInteger(parsedRetryDelay) && parsedRetryDelay >= 0 && parsedRetryDelay <= 5_000
      ? parsedRetryDelay
      : 350;

  let includeResponseFormat = true;
  let transientRetried = false;

  const invokePlanner = async (): Promise<Response> => {
    const payload = includeResponseFormat
      ? { ...basePayload, response_format: { type: "json_object" } }
      : basePayload;
    return fetch(`${config.apiBase}/chat/completions`, {
      signal: fetchSignal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
    });
  };

  let response: Response;
  while (true) {
    try {
      response = await invokePlanner();
    } catch (err) {
      fetchSignal.throwIfAborted();
      if (!transientRetried && isTransientNetworkError(err, fetchSignal)) {
        transientRetried = true;
        await abortableDelay(retryDelayMs, fetchSignal);
        continue;
      }
      throw err;
    }

    if (response.ok) {
      break;
    }

    if (includeResponseFormat && (response.status === 400 || response.status === 422)) {
      includeResponseFormat = false;
      continue;
    }

    if (!transientRetried && TRANSIENT_PLANNER_STATUSES.has(response.status)) {
      transientRetried = true;
      await abortableDelay(retryDelayMs, fetchSignal);
      continue;
    }

    throw new Error(`Theme planner upstream error (HTTP ${response.status})`);
  }

  let data: { choices?: Array<{ message?: { content?: string } }> };
  try {
    data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
  } catch {
    throw new Error("Theme planner returned invalid JSON response");
  }
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Theme planner returned empty response");
  }

  return parseThemePlanResponse(content, {
    gridSize: input.gridSize,
    captionMode: input.captionMode,
    locale: input.locale,
  });
}
