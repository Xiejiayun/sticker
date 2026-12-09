export type SubjectReferenceRole =
  | "character_anchor"
  | "character"
  | "pet"
  | "outfit"
  | "prop";

export interface EnhanceSubjectOptions {
  referenceRoles?: readonly SubjectReferenceRole[];
}

const TEXT_PRIMARY_SYSTEM_PROMPT =
  "You convert a user's short character/pet description into a concise English visual sheet (2-3 sentences max) covering species/gender, hairstyle/fur, outfit, key accessories, and color palette. Do NOT mention art style, background, or sticker layout. Output only the visual description.";

const PHOTO_SUBJECT_FUSION_SYSTEM_PROMPT =
  "The user has uploaded reference photo(s) that are the PRIMARY visual source of truth for the main subject's identity (face, species, hair/fur, and likeness). Convert the user's text into a concise English supplementary styling and creative-fusion note (1-2 sentences max) to COMBINE with the subject from the reference photo(s). Preserve the user's requested outfit, costume/cosplay, theme/role, accessories, props, colors, mood, or companion elements. If the text describes a different character, species, persona, or object than a photo subject, frame it as a creative fusion applied to the reference photo's subject (for example: wearing that theme's costume/outfit/onesie/ears/accessories, styled in that role, or paired with that prop/companion) rather than replacing the reference subject. Do NOT invent a different face, gender, species, skin tone, or hairstyle/fur that could override the reference photo. Do NOT mention art style, background, or sticker layout. Output only the supplementary description.";

const PHOTO_ITEM_FUSION_SYSTEM_PROMPT =
  "The user has uploaded reference photo(s) of specific outfit/prop item(s) that MUST be faithfully preserved and prominently featured. Convert the user's text into a concise English visual description (2 sentences max) describing the character/subject and complementary details that naturally combine with the uploaded outfit/prop reference photo(s), without contradicting or replacing the uploaded items. Do NOT mention art style, background, or sticker layout. Output only the visual description.";

const DEFAULT_ENHANCE_TIMEOUT_MS = 4_500;
const ENHANCE_CACHE_MAX_ENTRIES = 256;
const ENHANCE_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_ENHANCED_DESC_CHARS = 600;

const enhanceCache = new Map<string, { value: string; expiresAt: number }>();

export function clearEnhancerCache(): void {
  enhanceCache.clear();
}

function resolveEnhanceTimeoutMs(): number {
  const raw = process.env.LLM_ENHANCE_TIMEOUT_MS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 200 && parsed <= 30_000) {
      return parsed;
    }
  }
  return DEFAULT_ENHANCE_TIMEOUT_MS;
}

function promptVariantForRoles(referenceRoles: readonly SubjectReferenceRole[] = []): string {
  if (referenceRoles.length === 0) return "text";
  const hasPrimarySubjectRef = referenceRoles.some(
    (role) => role === "character_anchor" || role === "character" || role === "pet"
  );
  return hasPrimarySubjectRef ? "photo_subject" : "photo_item";
}

export function buildEnhancerSystemPrompt(
  referenceRoles: readonly SubjectReferenceRole[] = []
): string {
  const variant = promptVariantForRoles(referenceRoles);
  if (variant === "text") {
    return TEXT_PRIMARY_SYSTEM_PROMPT;
  }
  return variant === "photo_subject"
    ? PHOTO_SUBJECT_FUSION_SYSTEM_PROMPT
    : PHOTO_ITEM_FUSION_SYSTEM_PROMPT;
}

/**
 * Optional LLM prompt enhancer.
 * Translates casual Chinese/English user descriptions into concise visual traits.
 * When reference photos are provided, preserves the uploaded photo(s) as primary
 * and frames the user's text as supplementary styling/creative fusion instead of
 * inventing a replacement character identity.
 * Caches repeated lookups per isolate and bounds latency with a fast timeout,
 * falling back to the original description whenever disabled or on any error.
 */
export async function enhanceSubjectDescription(
  rawDescription: string,
  signal?: AbortSignal,
  options?: EnhanceSubjectOptions
): Promise<string> {
  const trimmed = rawDescription.trim();
  if (!trimmed || signal?.aborted) return trimmed;

  const enabled = process.env.LLM_ENHANCE_ENABLED === "true";
  const apiKey = process.env.LLM_ENHANCE_API_KEY;
  const apiBase = (process.env.LLM_ENHANCE_API_BASE || "https://openrouter.ai/api/v1").replace(
    /\/$/,
    ""
  );
  const model = process.env.LLM_ENHANCE_MODEL || "google/gemini-2.5-flash";

  if (!enabled || !apiKey) {
    return trimmed;
  }

  const variant = promptVariantForRoles(options?.referenceRoles);
  const cacheKey = `${apiBase}::${model}::${variant}::${trimmed}`;
  const now = Date.now();
  const cached = enhanceCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const systemPrompt = buildEnhancerSystemPrompt(options?.referenceRoles);
  const timeoutMs = resolveEnhanceTimeoutMs();
  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  try {
    const response = await fetch(`${apiBase}/chat/completions`, {
      signal: fetchSignal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        max_tokens: 200,
        messages: [
          {
            role: "system",
            content: systemPrompt,
          },
          {
            role: "user",
            content: trimmed,
          },
        ],
      }),
    });

    if (!response.ok) {
      return trimmed;
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const enhancedRaw = data.choices?.[0]?.message?.content?.trim();
    const enhanced = enhancedRaw ? enhancedRaw.slice(0, MAX_ENHANCED_DESC_CHARS).trim() : "";
    if (enhanced) {
      if (enhanceCache.size >= ENHANCE_CACHE_MAX_ENTRIES) {
        const oldestKey = enhanceCache.keys().next().value;
        if (oldestKey) enhanceCache.delete(oldestKey);
      }
      enhanceCache.set(cacheKey, { value: enhanced, expiresAt: Date.now() + ENHANCE_CACHE_TTL_MS });
      return enhanced;
    }
    return trimmed;
  } catch (err) {
    console.warn("[prompt-enhancer] Falling back to raw description:", err);
    return trimmed;
  }
}
