import { Buffer } from "node:buffer";
import { MAX_MASTER_BYTES, detectImageMimeType } from "../storage/media";
import type {
  AIProviderErrorCode,
  GenerateAssetRequest,
  GenerateGridRequest,
  GenerateGridResult,
  GenerateLookRequest,
  ImageBackgroundMode,
  ImageProvider,
  ImageQualityMode,
  ReferenceImageInput,
} from "./types";

function defaultStatusForErrorCode(code: AIProviderErrorCode): number {
  switch (code) {
    case "UPSTREAM_TIMEOUT":
      return 504;
    case "UPSTREAM_RATE_LIMITED":
      return 429;
    case "UPSTREAM_CONTENT_POLICY":
      return 422;
    case "UPSTREAM_BAD_REQUEST":
      return 400;
    case "UPSTREAM_INVALID_IMAGE":
      return 502;
    case "UPSTREAM_UNAVAILABLE":
    default:
      return 503;
  }
}

function defaultUserMessageForErrorCode(code: AIProviderErrorCode): string {
  switch (code) {
    case "UPSTREAM_TIMEOUT":
      return "Image generation timed out while waiting for the AI service. Please try again.";
    case "UPSTREAM_RATE_LIMITED":
      return "The AI image service is temporarily rate-limited. Please wait a moment and try again.";
    case "UPSTREAM_CONTENT_POLICY":
      return "The request was blocked by the AI safety filter. Please adjust your prompt or reference image and try again.";
    case "UPSTREAM_INVALID_IMAGE":
      return "The AI service returned an invalid or unreadable image response. Please try again.";
    case "UPSTREAM_BAD_REQUEST":
      return "The AI service rejected the generation parameters. Please try again or adjust your settings.";
    case "UPSTREAM_UNAVAILABLE":
    default:
      return "The AI image service is temporarily unavailable. Please try again shortly.";
  }
}

export class AIProviderError extends Error {
  readonly code: AIProviderErrorCode;
  readonly status: number;
  readonly userMessage: string;
  readonly retryable: boolean;

  static [Symbol.hasInstance](instance: unknown): boolean {
    return (
      instance instanceof Error &&
      instance.name === "AIProviderError" &&
      typeof (instance as { code?: unknown }).code === "string"
    );
  }

  constructor(options: {
    code: AIProviderErrorCode;
    message: string;
    status?: number;
    userMessage?: string;
    retryable?: boolean;
    cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AIProviderError";
    this.code = options.code;
    this.status = options.status ?? defaultStatusForErrorCode(options.code);
    this.userMessage = options.userMessage ?? defaultUserMessageForErrorCode(options.code);
    this.retryable = options.retryable ?? false;
  }
}

function sanitizeProviderErrorSnippet(raw: string, maxLen = 300, secrets: string[] = []): string {
  let text = raw ?? "";
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      text = text.split(secret).join("[REDACTED]");
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) {
        text = text.split(encoded).join("[REDACTED]");
      }
    }
  }
  text = text
    .replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return "";
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(text) || /<\/html>\s*$/i.test(text)) {
    const titleMatch = text.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
    if (titleMatch?.[1]) {
      return `Upstream HTML error: ${titleMatch[1].replace(/\s+/g, " ").trim()}`;
    }
    return "Upstream returned an HTML error page";
  }

  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

interface OpenAIImageGenInput {
  signal?: AbortSignal;
  prompt: string;
  opaqueFallbackPrompt?: string;
  aspectRatio: string;
  resolution: string;
  referenceImages: ReferenceImageInput[];
  background?: ImageBackgroundMode | null;
  quality?: ImageQualityMode;
  preferFastModel?: boolean;
  isQuickPreview?: boolean;
}

export function isOpenAIModelTransparentCapable(
  model: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  const background = (env.AI_IMAGE_BACKGROUND || "").trim().toLowerCase();
  if (background && background !== "transparent") return false;
  const provider = (env.AI_IMAGE_PROVIDER || "").trim().toLowerCase();
  const trimmedModel = model.trim();
  if (!trimmedModel) return false;
  if (/(?:^|\/)dall-e/i.test(trimmedModel)) return false;
  if (/(?:^|\/)(?:gemini|imagen|flux|sdxl|stable-diffusion|midjourney|ideogram|claude)/i.test(trimmedModel)) {
    return false;
  }
  const usesImagesApi = provider === "openai" || /(?:^|\/)gpt-image/i.test(trimmedModel);
  return usesImagesApi;
}

export function isOpenAIImagesTransparentEnabled(
  env: Record<string, string | undefined> = process.env,
  options?: { preferFastModel?: boolean; model?: string }
): boolean {
  const configuredModel = (env.AI_IMAGE_MODEL || "gpt-image-1").trim();
  const fastModel = (env.AI_IMAGE_FAST_MODEL || "").trim();
  const targetModel =
    options?.model?.trim() ||
    (options?.preferFastModel && fastModel ? fastModel : configuredModel);
  return isOpenAIModelTransparentCapable(targetModel, env);
}

type OpenAIOutputFormat = "webp" | "png" | "jpeg";
type RasterMimeType = "image/png" | "image/webp" | "image/jpeg";

export interface RelayCapabilities {
  updatedAt: number;
  rejectedSizes: Set<string>;
  rejectedOutputFormats: Set<string>;
  qualityUnsupported: boolean;
  backgroundUnsupported: boolean;
  backgroundConfirmedSupported: boolean;
  useSingularImageField: boolean;
}

const CAPABILITY_CACHE_MAX_ENTRIES = 64;
const CAPABILITY_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_VALIDATION_FALLBACK_ATTEMPTS = 6;
const relayCapabilityCache = new Map<string, RelayCapabilities>();

export function clearRelayCapabilityCache(): void {
  relayCapabilityCache.clear();
}

function getRelayCapabilities(
  apiBase: string,
  model: string,
  endpoint: "edits" | "generations"
): RelayCapabilities {
  const key = `${apiBase}::${model}::${endpoint}`;
  const now = Date.now();
  const existing = relayCapabilityCache.get(key);
  if (existing && now - existing.updatedAt < CAPABILITY_CACHE_TTL_MS) {
    return existing;
  }
  if (relayCapabilityCache.size >= CAPABILITY_CACHE_MAX_ENTRIES) {
    const oldestKey = relayCapabilityCache.keys().next().value;
    if (oldestKey) relayCapabilityCache.delete(oldestKey);
  }
  const fresh: RelayCapabilities = {
    updatedAt: now,
    rejectedSizes: new Set<string>(),
    rejectedOutputFormats: new Set<string>(),
    qualityUnsupported: false,
    backgroundUnsupported: false,
    backgroundConfirmedSupported: false,
    useSingularImageField: false,
  };
  relayCapabilityCache.set(key, fresh);
  return fresh;
}

function decodeBase64(b64: string): Uint8Array {
  const cleaned = /\s/.test(b64) ? b64.replace(/\s+/g, "") : b64;
  const buf = Buffer.from(cleaned, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function normalizeRasterMime(raw?: string | null): RasterMimeType | null {
  if (!raw) return null;
  const normalized = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "image/webp") return "image/webp";
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "image/jpeg";
  if (normalized === "image/png") return "image/png";
  return null;
}

function isDefinitelyNonImagePayload(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return true;
  // Inspect leading bytes (skipping UTF-8 BOM and ASCII whitespace) for HTML / XML / JSON / plain-text payloads.
  let idx = 0;
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    idx = 3;
  }
  while (
    idx < bytes.byteLength &&
    idx < 64 &&
    (bytes[idx] === 0x20 || bytes[idx] === 0x09 || bytes[idx] === 0x0a || bytes[idx] === 0x0d)
  ) {
    idx++;
  }
  if (idx >= bytes.byteLength) return true;

  const first = bytes[idx];
  // HTML / XML (`<...`) or JSON (`{...`, `[...`)
  if (first === 0x3c || first === 0x7b || first === 0x5b) {
    return true;
  }

  // Pure printable ASCII/UTF-8 text (e.g. "Internal Server Error", "Not Found", error strings)
  const sampleLen = Math.min(bytes.byteLength - idx, 64);
  if (sampleLen >= 4) {
    let allPrintableAscii = true;
    for (let i = 0; i < sampleLen; i++) {
      const b = bytes[idx + i];
      const isTextByte =
        (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d;
      if (!isTextByte) {
        allPrintableAscii = false;
        break;
      }
    }
    if (allPrintableAscii) {
      return true;
    }
  }

  return false;
}

function validateAndDetectImageMime(
  bytes: Uint8Array,
  sourceLabel: string,
  options?: { hintMime?: string | null; requireMagicBytes?: boolean }
): RasterMimeType {
  const detected = detectImageMimeType(bytes);
  if (detected) return detected;

  if (options?.requireMagicBytes || isDefinitelyNonImagePayload(bytes)) {
    throw new AIProviderError({
      code: "UPSTREAM_INVALID_IMAGE",
      message: `${sourceLabel} returned non-image bytes (${bytes.byteLength} bytes)`,
      status: 502,
      retryable: false,
    });
  }

  const normalizedHint = normalizeRasterMime(options?.hintMime);
  if (normalizedHint) return normalizedHint;

  throw new AIProviderError({
    code: "UPSTREAM_INVALID_IMAGE",
    message: `${sourceLabel} returned unrecognized non-image bytes (${bytes.byteLength} bytes)`,
    status: 502,
    retryable: false,
  });
}

function resolveOutputFormatConfig(transparent = false): {
  outputFormat: OpenAIOutputFormat | null;
  outputCompression: number | null;
} {
  const rawFormat = process.env.AI_IMAGE_OUTPUT_FORMAT?.trim().toLowerCase();
  if (rawFormat === "none") {
    return { outputFormat: null, outputCompression: null };
  }
  let outputFormat: OpenAIOutputFormat =
    rawFormat === "png" || rawFormat === "jpeg" || rawFormat === "webp"
      ? rawFormat
      : rawFormat === "jpg"
        ? "jpeg"
        : "webp";

  // JPEG does not carry an alpha channel; coerce to WebP when transparent background is requested.
  if (transparent && outputFormat === "jpeg") {
    outputFormat = "webp";
  }

  if (outputFormat === "png") {
    return { outputFormat, outputCompression: null };
  }

  const rawCompression = process.env.AI_IMAGE_OUTPUT_COMPRESSION?.trim();
  const parsedCompression = rawCompression ? Number.parseInt(rawCompression, 10) : 88;
  const outputCompression =
    Number.isInteger(parsedCompression) && parsedCompression >= 1 && parsedCompression <= 100
      ? parsedCompression
      : 88;
  return { outputFormat, outputCompression };
}

const OFFICIAL_OPENAI_GPT_IMAGE_RE =
  /(?:^|\/)gpt-image-(?:1(?:\.\d+|-mini)?|2(?:\.5-(?:flare|sunburst))?)(?:-\d{4}-\d{2}-\d{2})?$/i;
const OFFICIAL_OPENAI_SQUARE_ONLY_RE = /(?:^|\/)(?:gpt-image-1(?:\.\d+|-mini)?|dall-e-[23])$/i;
const OFFICIAL_OPENAI_FLARE_RE = /(?:^|\/)gpt-image-2\.5-(?:flare|sunburst)(?:-\d{4}-\d{2}-\d{2})?$/i;
const DEFAULT_HD_SQUARE_SIZE = "1536x1536";

function normalizeConfiguredSize(raw?: string): string | null | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === "none") return null;
  if (lower === "2048x2048") {
    console.warn(
      `[openai-relay] AI_IMAGE_SIZE=2048x2048 is no longer supported, normalizing to ${DEFAULT_HD_SQUARE_SIZE}`
    );
    return DEFAULT_HD_SQUARE_SIZE;
  }
  return trimmed;
}

function resolveImageQuality(
  model: string,
  reqQuality?: ImageQualityMode,
  isQuickPreview = false
): string | null {
  const explicit = (reqQuality || process.env.AI_IMAGE_QUALITY?.trim() || "").toLowerCase();
  if (explicit) {
    return explicit === "auto" ? null : explicit;
  }
  // Official OpenAI gpt-image-* models (1, 1.5, 1-mini, 2, 2.5-flare, 2.5-sunburst) default
  // to slow "auto"/"high" quality when omitted. Defaulting to "medium" for packs and "low"
  // for 1K quick look previews cuts latency while preserving crisp sticker quality.
  if (OFFICIAL_OPENAI_GPT_IMAGE_RE.test(model)) {
    return isQuickPreview ? "low" : "medium";
  }
  return null;
}

function summarizeReferences(refs: ReferenceImageInput[]): string {
  if (refs.length === 0) return "0";
  const details = refs.map((ref) => {
    const kb = Math.max(1, Math.round(ref.image.size / 1024));
    return `${ref.image.type || "unknown"},${kb}KB`;
  });
  return `${refs.length}(${details.join(";")})`;
}

class RelayHttpError extends Error {
  readonly status: number;
  readonly responseBody: string;

  constructor(message: string, status: number, responseBody = "") {
    super(message);
    this.name = "RelayHttpError";
    this.status = status;
    this.responseBody = responseBody;
  }
}

function getRelayErrorText(err: unknown): string {
  if (err instanceof RelayHttpError) {
    return err.responseBody || err.message;
  }
  return err instanceof Error ? err.message : "";
}

export function isContentPolicyOrPromptError(errText: string): boolean {
  if (!errText) return false;
  return (
    /\b(content[_\s-]?policy|safety[_\s-]?(?:system|filter|check|policy)?|moderation[_\s-]?(?:blocked|flagged|rejected)?|prohibited[_\s-]?content|policy[_\s-]?violation|nsfw|sexual|violence|hate[_\s-]?speech|self[_\s-]?harm|harassment|copyright)\b/i.test(
      errText
    ) ||
    /\bprompt\b[^.\n]{0,60}\b(too long|exceeds?|maximum|max length|limit|rejected|blocked|flagged|violat|disallowed|inappropriate|unsafe)\b/i.test(
      errText
    ) ||
    /\b(request|image|input|content)\b[^.\n]{0,50}\b(rejected|blocked|flagged)\b[^.\n]{0,40}\b(safety|policy|moderation|guidelines?)\b/i.test(
      errText
    )
  );
}

function isAuthOrBillingError(err: unknown): boolean {
  if (err instanceof RelayHttpError) {
    return err.status === 401 || err.status === 402 || err.status === 403;
  }
  const msg = err instanceof Error ? err.message : "";
  return /\((401|402|403)\)/.test(msg);
}

function isValidationRetryableStatus(err: unknown): boolean {
  if (err instanceof AIProviderError) {
    return false;
  }
  if (err instanceof RelayHttpError) {
    return err.status === 400 || err.status === 422;
  }
  const msg = err instanceof Error ? err.message : "";
  return msg.includes("(400)") || msg.includes("(422)");
}

function isSizeOnlyValidationError(err: unknown): boolean {
  const msg = getRelayErrorText(err);
  if (!msg) return false;
  if (/\b(background|output_format|output_compression|quality|image\[\]|prompt)\b/i.test(msg)) {
    return false;
  }
  return (
    /\b(size|dimensions|width|height|resolution)\b/i.test(msg) ||
    /invalid value[^.\n]*\b\d{3,4}x\d{3,4}\b/i.test(msg)
  );
}

function isQualityValidationError(err: unknown): boolean {
  const msg = getRelayErrorText(err);
  return /\bquality\b/i.test(msg);
}

function isOutputFormatValidationError(err: unknown): boolean {
  const msg = getRelayErrorText(err);
  return /\b(output_format|output_compression|response_format)\b/i.test(msg);
}

function isBackgroundValidationError(err: unknown): boolean {
  const msg = getRelayErrorText(err);
  return /\bbackground\b/i.test(msg);
}

function isImageFieldValidationError(err: unknown): boolean {
  const msg = getRelayErrorText(err);
  if (!msg) return false;
  return (
    /image\[\]/i.test(msg) ||
    /\b(unexpected|unknown|unsupported|unrecognized|invalid)\s+(?:form\s+)?field\b[^.\n]{0,40}\bimage\b/i.test(
      msg
    ) ||
    /\b(missing|required)\b[^.\n]{0,40}\b(?:field|parameter|file)?\s*['"`]?image['"`]?\b/i.test(
      msg
    ) ||
    /\b['"`]image['"`]\s+(?:is\s+)?required\b/i.test(msg) ||
    /\bmultipart\b[^.\n]{0,40}\bimage\b/i.test(msg)
  );
}

function classifyRelayError(err: unknown, apiKey?: string, signal?: AbortSignal): Error {
  if (err instanceof AIProviderError) return err;
  const secrets = apiKey ? [apiKey] : [];

  if (signal?.aborted) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? "Request aborted");
    return new AIProviderError({
      code: "UPSTREAM_TIMEOUT",
      message: sanitizeProviderErrorSnippet(rawMsg, 360, secrets) || "Request timed out or was aborted",
      status: 504,
      retryable: false,
      cause: err,
    });
  }

  if (err instanceof RelayHttpError) {
    const safeMsg = sanitizeProviderErrorSnippet(err.message, 420, secrets);
    if (isContentPolicyOrPromptError(err.responseBody || err.message)) {
      return new AIProviderError({
        code: "UPSTREAM_CONTENT_POLICY",
        message: safeMsg,
        status: 422,
        retryable: false,
        cause: err,
      });
    }
    if (err.status === 429) {
      return new AIProviderError({
        code: "UPSTREAM_RATE_LIMITED",
        message: safeMsg,
        status: 429,
        retryable: true,
        cause: err,
      });
    }
    if (err.status === 408 || err.status === 504 || err.status === 524) {
      return new AIProviderError({
        code: "UPSTREAM_TIMEOUT",
        message: safeMsg,
        status: 504,
        retryable: true,
        cause: err,
      });
    }
    if (err.status === 400 || err.status === 422) {
      return new AIProviderError({
        code: "UPSTREAM_BAD_REQUEST",
        message: safeMsg,
        status: 400,
        retryable: false,
        cause: err,
      });
    }
    if (err.status >= 500) {
      return new AIProviderError({
        code: "UPSTREAM_UNAVAILABLE",
        message: safeMsg,
        status: 503,
        retryable: true,
        cause: err,
      });
    }
    return new AIProviderError({
      code: "UPSTREAM_UNAVAILABLE",
      message: safeMsg,
      status: err.status >= 400 && err.status < 600 ? err.status : 502,
      retryable: false,
      cause: err,
    });
  }

  if (err instanceof Error) {
    const safeMsg = sanitizeProviderErrorSnippet(err.message, 360, secrets);
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return new AIProviderError({
        code: "UPSTREAM_TIMEOUT",
        message: safeMsg || "Request timed out",
        status: 504,
        retryable: false,
        cause: err,
      });
    }
    if (isContentPolicyOrPromptError(err.message)) {
      return new AIProviderError({
        code: "UPSTREAM_CONTENT_POLICY",
        message: safeMsg,
        status: 422,
        retryable: false,
        cause: err,
      });
    }
    if (safeMsg !== err.message) {
      return new AIProviderError({
        code: "UPSTREAM_UNAVAILABLE",
        message: safeMsg,
        status: 502,
        retryable: false,
        cause: err,
      });
    }
    return err;
  }

  return new AIProviderError({
    code: "UPSTREAM_UNAVAILABLE",
    message: sanitizeProviderErrorSnippet(String(err), 360, secrets) || "Upstream image generation failed",
    status: 502,
    retryable: false,
  });
}

/**
 * Parse a `data:image/...;base64,...` URI without regex backtracking over multi-MB strings.
 */
export function parseDataUrl(
  dataUrl: string
): { bytes: Uint8Array; mimeType: RasterMimeType } | null {
  const trimmed = dataUrl.trim();
  if (!trimmed.toLowerCase().startsWith("data:")) return null;
  const marker = ";base64,";
  const markerIdx = trimmed.toLowerCase().indexOf(marker);
  if (markerIdx < 5) return null;
  const mimeHeader = trimmed.slice(5, markerIdx).trim().toLowerCase();
  if (
    mimeHeader !== "image/png" &&
    mimeHeader !== "image/webp" &&
    mimeHeader !== "image/jpeg" &&
    mimeHeader !== "image/jpg"
  ) {
    return null;
  }
  const b64 = trimmed.slice(markerIdx + marker.length);
  if (!b64) return null;
  const bytes = decodeBase64(b64);
  const mimeType = validateAndDetectImageMime(bytes, "data URL", { hintMime: mimeHeader });
  return { bytes, mimeType };
}

function isBlockedRelayDownloadHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").trim().toLowerCase();
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "::1"
  ) {
    return true;
  }
  // Block IPv4 private, loopback, link-local, CGNAT, and unspecified ranges.
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // Block IPv6 ULA (fc00::/7), link-local (fe80::/10), IPv4-mapped loopback/private (::ffff:...).
  if (host.includes(":")) {
    if (
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("::ffff:")
    ) {
      return true;
    }
  }
  return false;
}

function assertSafeRelayImageUrl(imageUrl: string, apiBase?: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new AIProviderError({
      code: "UPSTREAM_INVALID_IMAGE",
      message: "Relay returned a malformed image URL",
      status: 502,
      retryable: false,
    });
  }

  let sameOriginAsApiBase = false;
  if (apiBase) {
    try {
      sameOriginAsApiBase = new URL(apiBase).origin === parsed.origin;
    } catch {
      sameOriginAsApiBase = false;
    }
  }

  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && sameOriginAsApiBase)) {
    throw new AIProviderError({
      code: "UPSTREAM_INVALID_IMAGE",
      message: `Relay returned disallowed image URL protocol (${parsed.protocol})`,
      status: 502,
      retryable: false,
    });
  }

  if (!sameOriginAsApiBase && isBlockedRelayDownloadHost(parsed.hostname)) {
    throw new AIProviderError({
      code: "UPSTREAM_INVALID_IMAGE",
      message: "Relay returned a disallowed private or loopback image URL",
      status: 502,
      retryable: false,
    });
  }

  return parsed;
}

async function readBoundedResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const rawLength = response.headers.get("content-length");
  if (rawLength !== null) {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new AIProviderError({
        code: "UPSTREAM_INVALID_IMAGE",
        message: `Relay image download exceeds ${maxBytes} bytes limit`,
        status: 502,
        retryable: false,
      });
    }
  }

  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new AIProviderError({
        code: "UPSTREAM_INVALID_IMAGE",
        message: `Relay image download exceeds ${maxBytes} bytes limit`,
        status: 502,
        retryable: false,
      });
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new AIProviderError({
          code: "UPSTREAM_INVALID_IMAGE",
          message: `Relay image download exceeds ${maxBytes} bytes limit`,
          status: 502,
          retryable: false,
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function fetchImageFromUrlOrData(
  imageUrl: string,
  providerJobId?: string,
  signal?: AbortSignal,
  apiBase?: string
): Promise<GenerateGridResult> {
  const parsedData = parseDataUrl(imageUrl);
  if (parsedData) {
    return {
      imageBytes: parsedData.bytes,
      mimeType: parsedData.mimeType,
      providerJobId,
    };
  }

  const safeUrl = assertSafeRelayImageUrl(imageUrl, apiBase);
  const imgRes = await fetch(safeUrl.toString(), { signal, redirect: "error" });
  if (!imgRes.ok) {
    // Throw AIProviderError directly (not RelayHttpError) so a 400/422 on image download
    // NEVER re-triggers /images/generations or /images/edits parameter fallback retries!
    throw new AIProviderError({
      code: imgRes.status >= 500 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_INVALID_IMAGE",
      message: `Failed to fetch generated image from relay URL (${imgRes.status})`,
      status: 502,
      retryable: false,
    });
  }
  const maxBytes = typeof MAX_MASTER_BYTES === "number" ? MAX_MASTER_BYTES : 25 * 1024 * 1024;
  const buf = await readBoundedResponseBytes(imgRes, maxBytes);
  const mimeType = validateAndDetectImageMime(buf, "Relay image URL download", {
    requireMagicBytes: true,
  });

  return {
    imageBytes: buf,
    mimeType,
    providerJobId,
  };
}

/**
 * OpenAI-compatible `/images/generations` & `/images/edits` image generation adapter.
 * Sends a single direct upstream request governed only by the caller's signal and
 * upstream timeout (no artificial per-attempt cutoff or transient retry loops),
 * with isolate-level parameter/size capability caching, model-aware fast quality
 * defaults, structured AIProviderError classification, strict magic-byte validation,
 * and automatic WebP + native transparency negotiation.
 */
export class OpenAIRelayImageProvider implements ImageProvider {
  readonly name = "openai-relay";

  get nativeTransparentBackground(): boolean {
    return isOpenAIImagesTransparentEnabled();
  }

  supportsTransparentBackground(options?: { preferFastModel?: boolean; model?: string }): boolean {
    return isOpenAIImagesTransparentEnabled(process.env, options);
  }

  private async callImagesEndpointOnce(
    apiBase: string,
    apiKey: string,
    model: string,
    size: string | null,
    req: OpenAIImageGenInput,
    outputOptions?: {
      outputFormat: OpenAIOutputFormat | null;
      outputCompression: number | null;
      background: ImageBackgroundMode | null;
      quality: string | null;
      useSingularImageField?: boolean;
    }
  ): Promise<GenerateGridResult> {
    const quality = outputOptions?.quality ?? null;
    const outputFormat = outputOptions?.outputFormat ?? null;
    const outputCompression = outputOptions?.outputCompression ?? null;
    const background = outputOptions?.background ?? null;
    const imageFieldName = outputOptions?.useSingularImageField ? "image" : "image[]";
    const isEdits = req.referenceImages.length > 0;
    const endpointPath = isEdits ? "/images/edits" : "/images/generations";
    const startedAt = Date.now();

    let response: Response;

    if (isEdits) {
      const form = new FormData();
      form.append("model", model);
      form.append("prompt", req.prompt);
      if (size) {
        form.append("size", size);
      }
      if (quality) {
        form.append("quality", quality);
      }
      if (background) {
        form.append("background", background);
      }
      if (outputFormat) {
        form.append("output_format", outputFormat);
        if (outputCompression !== null && (outputFormat === "webp" || outputFormat === "jpeg")) {
          form.append("output_compression", String(outputCompression));
        }
      }
      form.append("n", "1");

      for (let i = 0; i < req.referenceImages.length; i++) {
        const ref = req.referenceImages[i];
        const ext =
          ref.image.type === "image/png"
            ? "png"
            : ref.image.type === "image/webp"
              ? "webp"
              : "jpg";
        form.append(imageFieldName, ref.image, `ref_${i + 1}.${ext}`);
      }

      response = await fetch(`${apiBase}/images/edits`, {
        signal: req.signal,
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });
    } else {
      const body: Record<string, unknown> = {
        model,
        prompt: req.prompt,
        n: 1,
      };
      if (size) {
        body.size = size;
      }
      if (quality) {
        body.quality = quality;
      }
      if (background) {
        body.background = background;
      }
      if (outputFormat) {
        body.output_format = outputFormat;
        if (outputCompression !== null && (outputFormat === "webp" || outputFormat === "jpeg")) {
          body.output_compression = outputCompression;
        }
      }
      response = await fetch(`${apiBase}/images/generations`, {
        signal: req.signal,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
    }

    if (!response.ok) {
      const elapsedMs = Date.now() - startedAt;
      const errText = await response.text().catch(() => "");
      const safeSnippet = sanitizeProviderErrorSnippet(errText, 300, [apiKey]);
      const requestId =
        response.headers.get("x-request-id") ||
        response.headers.get("cf-ray") ||
        response.headers.get("x-github-request-id") ||
        response.headers.get("x-amzn-requestid") ||
        "";
      const diagParts = [
        endpointPath,
        `model=${model}`,
        `size=${size ?? "omitted"}`,
        ...(quality ? [`quality=${quality}`] : []),
        ...(background ? [`bg=${background}`] : []),
        ...(outputFormat ? [`fmt=${outputFormat}`] : []),
        ...(isEdits ? [`refs=${summarizeReferences(req.referenceImages)}`] : []),
        `promptChars=${req.prompt.length}`,
        `${elapsedMs}ms`,
        ...(requestId ? [`reqId=${requestId}`] : []),
      ];
      const diagSummary = diagParts.join(" ");
      console.warn(
        `[openai-relay] Request failed (${response.status}) [${diagSummary}]: ${safeSnippet}`
      );
      throw new RelayHttpError(
        `Images endpoint failed (${response.status}) [${diagSummary}]: ${safeSnippet}`,
        response.status,
        errText
      );
    }

    let payload: {
      output_format?: string;
      data?: Array<{ b64_json?: string; url?: string }>;
    };
    try {
      payload = (await response.json()) as {
        output_format?: string;
        data?: Array<{ b64_json?: string; url?: string }>;
      };
    } catch {
      throw new AIProviderError({
        code: "UPSTREAM_INVALID_IMAGE",
        message: `Images endpoint (${endpointPath}) returned malformed JSON`,
        status: 502,
        retryable: false,
      });
    }

    const item = payload.data?.[0];
    if (item?.b64_json) {
      const imageBytes = decodeBase64(item.b64_json);
      const hintMime = payload.output_format
        ? `image/${payload.output_format}`
        : outputFormat
          ? `image/${outputFormat}`
          : "image/png";
      return {
        imageBytes,
        mimeType: validateAndDetectImageMime(imageBytes, "Images endpoint b64_json", {
          hintMime,
        }),
      };
    }
    if (item?.url) {
      return fetchImageFromUrlOrData(item.url, undefined, req.signal, apiBase);
    }

    throw new AIProviderError({
      code: "UPSTREAM_INVALID_IMAGE",
      message: "Images endpoint response did not contain b64_json or url",
      status: 502,
      retryable: false,
    });
  }

  private async tryImagesEndpoint(
    apiBase: string,
    apiKey: string,
    model: string,
    req: OpenAIImageGenInput,
    sizeCandidates?: string[]
  ): Promise<GenerateGridResult> {
    const endpointKind = req.referenceImages.length > 0 ? "edits" : "generations";
    const caps = getRelayCapabilities(apiBase, model, endpointKind);
    // Allow explicit override via AI_IMAGE_SIZE for 1:1 grid requests ("none" omits `size`;
    // deprecated "2048x2048" is automatically normalized to "1536x1536").
    const normalizedConfiguredSize = sizeCandidates
      ? undefined
      : normalizeConfiguredSize(process.env.AI_IMAGE_SIZE);
    // Official OpenAI gpt-image-1* and dall-e-2/3 models only support 1024x1024 for 1:1 squares.
    // GPT-Image-2.5 Flare/Sunburst cap at 8,294,400 px (so 3840x3840 / 4096x4096 are invalid).
    const isStandardSquareOnlyModel = OFFICIAL_OPENAI_SQUARE_ONLY_RE.test(model);
    const isFlareModel = OFFICIAL_OPENAI_FLARE_RE.test(model);
    const defaultGridCandidates: Array<string | null> =
      isStandardSquareOnlyModel || req.resolution === "1K"
        ? ["1024x1024"]
        : req.resolution === "4K" && !isFlareModel
          ? ["3840x3840", "4096x4096", DEFAULT_HD_SQUARE_SIZE, "1024x1024"]
          : [DEFAULT_HD_SQUARE_SIZE, "1024x1024"];
    const rawCandidates: Array<string | null> =
      normalizedConfiguredSize === null
        ? [null]
        : normalizedConfiguredSize !== undefined
          ? [normalizedConfiguredSize]
          : sizeCandidates ?? defaultGridCandidates;
    const filteredCandidates = rawCandidates.filter(
      (size) => size === null || !caps.rejectedSizes.has(size)
    );
    const candidates =
      filteredCandidates.length > 0
        ? filteredCandidates
        : [rawCandidates[rawCandidates.length - 1]];

    const modelSupportsTransparent = isOpenAIModelTransparentCapable(model);
    let requestedBackground: ImageBackgroundMode | null =
      req.background !== undefined
        ? req.background
        : modelSupportsTransparent
          ? "transparent"
          : null;

    // Normalize request if model or cached capabilities cannot support native transparency.
    let normalizedReq = req;
    if (
      requestedBackground === "transparent" &&
      (!modelSupportsTransparent || caps.backgroundUnsupported)
    ) {
      requestedBackground = null;
      if (normalizedReq.opaqueFallbackPrompt) {
        normalizedReq = { ...normalizedReq, prompt: normalizedReq.opaqueFallbackPrompt };
      }
    } else if (caps.backgroundUnsupported && requestedBackground !== null) {
      requestedBackground = null;
    }

    const resolvedFormat = resolveOutputFormatConfig(requestedBackground === "transparent");
    const baseFormat =
      resolvedFormat.outputFormat && caps.rejectedOutputFormats.has(resolvedFormat.outputFormat)
        ? { outputFormat: null, outputCompression: null }
        : resolvedFormat;
    const baseQuality = caps.qualityUnsupported
      ? null
      : resolveImageQuality(model, normalizedReq.quality, Boolean(normalizedReq.isQuickPreview));

    let validationFallbacksUsed = 0;
    let lastErr: unknown;

    for (let i = 0; i < candidates.length; i++) {
      const size = candidates[i];
      const hasSmallerCandidate = i < candidates.length - 1;
      let activeReq = normalizedReq;
      let outputOptions: {
        outputFormat: OpenAIOutputFormat | null;
        outputCompression: number | null;
        background: ImageBackgroundMode | null;
        quality: string | null;
        useSingularImageField: boolean;
      } = {
        ...baseFormat,
        background: requestedBackground,
        quality: baseQuality,
        useSingularImageField: caps.useSingularImageField,
      };

      const callOnce = () =>
        this.callImagesEndpointOnce(apiBase, apiKey, model, size, activeReq, outputOptions);

      const runValidationFallback = async (
        description: string,
        mutate: () => void,
        onSuccess: () => void
      ): Promise<{ ok: true; result: GenerateGridResult } | { ok: false; err: unknown }> => {
        if (validationFallbacksUsed >= MAX_VALIDATION_FALLBACK_ATTEMPTS) {
          return { ok: false, err: lastErr };
        }
        validationFallbacksUsed++;
        console.warn(`[openai-relay] ${description}`);
        mutate();
        try {
          const result = await callOnce();
          onSuccess();
          return { ok: true, result };
        } catch (retryErr) {
          activeReq.signal?.throwIfAborted();
          lastErr = retryErr;
          if (isAuthOrBillingError(retryErr) || isContentPolicyOrPromptError(getRelayErrorText(retryErr))) {
            throw retryErr;
          }
          if (!isValidationRetryableStatus(retryErr)) {
            throw retryErr;
          }
          return { ok: false, err: retryErr };
        }
      };

      try {
        const initialRes = await callOnce();
        if (outputOptions.background !== null) {
          caps.backgroundConfirmedSupported = true;
        }
        return initialRes;
      } catch (err) {
        activeReq.signal?.throwIfAborted();
        lastErr = err;

        // Abort immediately on auth, billing, or content-policy/moderation/prompt errors
        // without poisoning capability caches or wasting retries.
        if (isAuthOrBillingError(err) || isContentPolicyOrPromptError(getRelayErrorText(err))) {
          throw err;
        }

        // Only fall back on 400/422 parameter/size validation errors (never retry 5xx/network errors)
        if (!isValidationRetryableStatus(err)) {
          throw err;
        }

        let currentErr: unknown = err;

        // 1. If the relay rejected the size itself, remember it and move directly to the next size
        //    without stripping background="transparent", output_format, or quality.
        if (hasSmallerCandidate && size !== null && isSizeOnlyValidationError(currentErr)) {
          caps.rejectedSizes.add(size);
          console.warn(
            `[openai-relay] size=${size} unsupported, caching and trying next size while keeping output options...`
          );
          continue;
        }

        // 2. Targeted field-specific fallbacks based on explicit error hints first.
        const canTrySingularImage = () =>
          activeReq.referenceImages.length > 0 && !outputOptions.useSingularImageField;

        if (canTrySingularImage() && isImageFieldValidationError(currentErr)) {
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} rejected image[] field, retrying with singular image field...`,
            () => {
              outputOptions = { ...outputOptions, useSingularImageField: true };
            },
            () => {
              caps.useSingularImageField = true;
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        if (outputOptions.quality !== null && isQualityValidationError(currentErr)) {
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} with quality=${outputOptions.quality} rejected, retrying without quality...`,
            () => {
              outputOptions = { ...outputOptions, quality: null };
            },
            () => {
              caps.qualityUnsupported = true;
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        if (outputOptions.outputFormat !== null && isOutputFormatValidationError(currentErr)) {
          const rejectedFormat = outputOptions.outputFormat;
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} with output_format=${rejectedFormat} rejected, retrying without output_format...`,
            () => {
              outputOptions = { ...outputOptions, outputFormat: null, outputCompression: null };
            },
            () => {
              caps.rejectedOutputFormats.add(rejectedFormat);
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        if (outputOptions.background !== null && isBackgroundValidationError(currentErr)) {
          const wasTransparent = outputOptions.background === "transparent";
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} with background=${outputOptions.background} rejected, retrying without background...`,
            () => {
              outputOptions = { ...outputOptions, background: null };
              if (wasTransparent && activeReq.opaqueFallbackPrompt) {
                activeReq = { ...activeReq, prompt: activeReq.opaqueFallbackPrompt };
              }
            },
            () => {
              if (!caps.backgroundConfirmedSupported) {
                caps.backgroundUnsupported = true;
              }
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        // 3. Generic / ambiguous 400 fallback order:
        //    First try singular `image` for single-reference edits if applicable,
        //    then strip `quality` FIRST,
        //    then strip `output_format`,
        //    and strip `background` LAST so native transparency is preserved whenever possible.
        if (canTrySingularImage() && activeReq.referenceImages.length === 1) {
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} generic 400 on single-ref edit, retrying with singular image field...`,
            () => {
              outputOptions = { ...outputOptions, useSingularImageField: true };
            },
            () => {
              caps.useSingularImageField = true;
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        if (outputOptions.quality !== null) {
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} generic 400, retrying without quality=${outputOptions.quality}...`,
            () => {
              outputOptions = { ...outputOptions, quality: null };
            },
            () => {
              caps.qualityUnsupported = true;
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        if (outputOptions.outputFormat !== null) {
          const rejectedFormat = outputOptions.outputFormat;
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} generic 400, retrying without output_format=${rejectedFormat}...`,
            () => {
              outputOptions = { ...outputOptions, outputFormat: null, outputCompression: null };
            },
            () => {
              caps.rejectedOutputFormats.add(rejectedFormat);
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        if (outputOptions.background !== null) {
          const wasTransparent = outputOptions.background === "transparent";
          const attempt = await runValidationFallback(
            `size=${size ?? "omitted"} generic 400, retrying without background=${outputOptions.background}...`,
            () => {
              outputOptions = { ...outputOptions, background: null };
              if (wasTransparent && activeReq.opaqueFallbackPrompt) {
                activeReq = { ...activeReq, prompt: activeReq.opaqueFallbackPrompt };
              }
            },
            () => {
              if (!caps.backgroundConfirmedSupported) {
                caps.backgroundUnsupported = true;
              }
            }
          );
          if (attempt.ok) return attempt.result;
          currentErr = attempt.err;
        }

        // Only cache a rejected size if the error explicitly indicates size/dimension rejection,
        // preventing generic/reference-image 400s from poisoning HD size selection for 30 minutes.
        if (hasSmallerCandidate && size !== null && isSizeOnlyValidationError(currentErr)) {
          caps.rejectedSizes.add(size);
        }
        console.warn(`[openai-relay] size=${size ?? "omitted"} rejected, trying next size...`);
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error("Images endpoint failed");
  }

  private async executeGeneration(
    req: OpenAIImageGenInput,
    sizeCandidates?: string[]
  ): Promise<GenerateGridResult> {
    const apiBase = (process.env.AI_IMAGE_API_BASE || "https://api.openai.com/v1").replace(
      /\/$/,
      ""
    );
    const apiKey = process.env.AI_IMAGE_API_KEY;
    const configuredModel = process.env.AI_IMAGE_MODEL || "gpt-image-1";
    const fastModel = process.env.AI_IMAGE_FAST_MODEL?.trim();
    const model = req.preferFastModel && fastModel ? fastModel : configuredModel;

    if (!apiKey) {
      throw new AIProviderError({
        code: "UPSTREAM_UNAVAILABLE",
        message: "AI image provider is not configured",
        status: 503,
        retryable: false,
      });
    }

    try {
      return await this.tryImagesEndpoint(apiBase, apiKey, model, req, sizeCandidates);
    } catch (err) {
      throw classifyRelayError(err, apiKey, req.signal);
    }
  }

  async generateGrid(req: GenerateGridRequest): Promise<GenerateGridResult> {
    return this.executeGeneration(req);
  }

  async generateAsset(req: GenerateAssetRequest): Promise<GenerateGridResult> {
    const rasterRefs = req.referenceImages.filter(
      (ref) => ref.image.type && ref.image.type !== "image/svg+xml"
    );
    const sizeCandidates =
      req.aspectRatio === "16:9"
        ? ["1536x1024", "1792x1024", "1024x1024"]
        : req.aspectRatio === "4:3"
          ? ["1536x1024", "1024x1024"]
          : req.resolution === "2K"
            ? [DEFAULT_HD_SQUARE_SIZE, "1024x1024"]
            : ["1024x1024"];
    const preferFastModel = req.resolution === "1K";
    const configuredModel = process.env.AI_IMAGE_MODEL || "gpt-image-1";
    const fastModel = process.env.AI_IMAGE_FAST_MODEL?.trim();
    const targetModel = preferFastModel && fastModel ? fastModel : configuredModel;
    const isOpaqueSceneKind =
      req.kind === "banner" || req.kind === "reward_guide" || req.kind === "reward_thanks";
    const supportsBackgroundParam = isOpenAIModelTransparentCapable(targetModel, {
      ...process.env,
      AI_IMAGE_BACKGROUND: "",
    });
    const background: ImageBackgroundMode | null = isOpaqueSceneKind
      ? req.background === "opaque" && supportsBackgroundParam
        ? "opaque"
        : null
      : req.background !== undefined
        ? req.background === "opaque" && !supportsBackgroundParam
          ? null
          : req.background
        : this.supportsTransparentBackground({ preferFastModel })
          ? "transparent"
          : null;
    return this.executeGeneration(
      { ...req, referenceImages: rasterRefs, background, preferFastModel },
      sizeCandidates
    );
  }

  async generateLook(req: GenerateLookRequest): Promise<GenerateGridResult> {
    const rasterRefs = req.referenceImages.filter(
      (ref) => ref.image.type && ref.image.type !== "image/svg+xml"
    );
    const background: ImageBackgroundMode | null =
      req.background !== undefined
        ? req.background
        : this.supportsTransparentBackground({ preferFastModel: true })
          ? "transparent"
          : null;
    return this.executeGeneration(
      {
        ...req,
        referenceImages: rasterRefs,
        background,
        preferFastModel: true,
        isQuickPreview: true,
      },
      ["1024x1024"]
    );
  }
}
