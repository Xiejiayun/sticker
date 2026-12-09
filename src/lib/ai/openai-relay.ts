import { Buffer } from "node:buffer";
import { detectImageMimeType } from "../storage/media";
import type {
  GenerateAssetRequest,
  GenerateGridRequest,
  GenerateGridResult,
  GenerateLookRequest,
  ImageBackgroundMode,
  ImageProvider,
  ImageQualityMode,
  ReferenceImageInput,
} from "./types";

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

export function isOpenAIImagesTransparentEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  const background = (env.AI_IMAGE_BACKGROUND || "").trim().toLowerCase();
  if (background && background !== "transparent") return false;
  const provider = (env.AI_IMAGE_PROVIDER || "").trim().toLowerCase();
  const model = (env.AI_IMAGE_MODEL || "google/gemini-3-pro-image-preview").trim();
  const usesImagesApi = provider === "openai" || /^gpt-image/i.test(model);
  return usesImagesApi && !/^dall-e/i.test(model);
}

type OpenAIOutputFormat = "webp" | "png" | "jpeg";
type RasterMimeType = "image/png" | "image/webp" | "image/jpeg";

interface RelayCapabilities {
  updatedAt: number;
  rejectedSizes: Set<string>;
  rejectedOutputFormats: Set<string>;
  qualityUnsupported: boolean;
  reasoningUnsupported: boolean;
}

const CAPABILITY_CACHE_MAX_ENTRIES = 64;
const CAPABILITY_CACHE_TTL_MS = 30 * 60 * 1000;
const relayCapabilityCache = new Map<string, RelayCapabilities>();

export function clearRelayCapabilityCache(): void {
  relayCapabilityCache.clear();
}

function getRelayCapabilities(apiBase: string, model: string): RelayCapabilities {
  const key = `${apiBase}::${model}`;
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
    reasoningUnsupported: false,
  };
  relayCapabilityCache.set(key, fresh);
  return fresh;
}

function isOfficialOpenAIBase(apiBase: string): boolean {
  return /^https:\/\/api\.openai\.com(\/|$)/i.test(apiBase.trim());
}

function decodeBase64(b64: string): Uint8Array {
  const buf = Buffer.from(b64, "base64");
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

function resolveImageMimeType(bytes: Uint8Array, hint?: string | null): RasterMimeType {
  return detectImageMimeType(bytes) ?? normalizeRasterMime(hint) ?? "image/png";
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

function resolveImageQuality(
  model: string,
  reqQuality?: ImageQualityMode,
  isQuickPreview = false
): string | null {
  const explicit = (reqQuality || process.env.AI_IMAGE_QUALITY?.trim() || "").toLowerCase();
  if (explicit) {
    return explicit === "auto" ? null : explicit;
  }
  // OpenAI gpt-image-* defaults to "high" quality when omitted (~60-120s per image).
  // Defaulting to "medium" for packs (~12-25s) and "low" for 1K quick look previews (~5-8s)
  // delivers a 3x-10x speedup while preserving crisp sticker quality.
  if (/^gpt-image/i.test(model)) {
    return isQuickPreview ? "low" : "medium";
  }
  return null;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524]);
const CHAT_FALLBACK_STATUSES = new Set([400, 404, 405, 422, 501]);
const DEFAULT_TRANSIENT_RETRIES = 1;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;
const MAX_RETRY_DELAY_MS = 10_000;
const DEFAULT_ATTEMPT_TIMEOUT_1K_MS = 40_000;
const DEFAULT_ATTEMPT_TIMEOUT_HD_MS = 55_000;
const MIN_ATTEMPT_TIMEOUT_MS = 100;
const MAX_ATTEMPT_TIMEOUT_MS = 180_000;

class RelayHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = "RelayHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

class AttemptTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = "AttemptTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

function resolveAttemptTimeoutMs(resolution: string): number {
  const raw = process.env.AI_IMAGE_ATTEMPT_TIMEOUT_MS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (
      Number.isInteger(parsed) &&
      parsed >= MIN_ATTEMPT_TIMEOUT_MS &&
      parsed <= MAX_ATTEMPT_TIMEOUT_MS
    ) {
      return parsed;
    }
  }
  return resolution === "1K" ? DEFAULT_ATTEMPT_TIMEOUT_1K_MS : DEFAULT_ATTEMPT_TIMEOUT_HD_MS;
}

async function runWithAttemptTimeout<T>(
  fn: (attemptSignal: AbortSignal) => Promise<T>,
  label: string,
  timeoutMs: number,
  outerSignal?: AbortSignal
): Promise<T> {
  outerSignal?.throwIfAborted();
  const attemptController = new AbortController();
  const timer = setTimeout(() => {
    attemptController.abort(new AttemptTimeoutError(label, timeoutMs));
  }, timeoutMs);
  const combinedSignal = outerSignal
    ? AbortSignal.any([outerSignal, attemptController.signal])
    : attemptController.signal;

  try {
    return await fn(combinedSignal);
  } catch (err) {
    if (outerSignal?.aborted) {
      throw err;
    }
    if (attemptController.signal.aborted) {
      throw new AttemptTimeoutError(label, timeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Math.max(Number.parseInt(trimmed, 10) * 1000, 0), MAX_RETRY_DELAY_MS);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.min(Math.max(timestamp - Date.now(), 0), MAX_RETRY_DELAY_MS);
  }
  return null;
}

function isValidationRetryableStatus(err: unknown): boolean {
  if (err instanceof RelayHttpError) {
    return err.status === 400 || err.status === 422;
  }
  const msg = err instanceof Error ? err.message : "";
  return msg.includes("(400)") || msg.includes("(422)");
}

function isSizeOnlyValidationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : "";
  if (!msg) return false;
  if (/\b(background|output_format|output_compression|quality)\b/i.test(msg)) {
    return false;
  }
  return (
    /\b(size|dimensions|width|height|resolution)\b/i.test(msg) ||
    /invalid value[^.\n]*\b\d{3,4}x\d{3,4}\b/i.test(msg)
  );
}

function isQualityValidationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : "";
  return /\bquality\b/i.test(msg);
}

function shouldFallbackFromChatToImages(err: unknown): boolean {
  if (err instanceof AttemptTimeoutError) return false;
  if (err instanceof RelayHttpError) {
    return CHAT_FALLBACK_STATUSES.has(err.status);
  }
  const msg = err instanceof Error ? err.message : "";
  return (
    msg.includes("did not contain a generated image") ||
    /\((400|404|405|422|501)\)/.test(msg)
  );
}

export function isTransientRelayError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  if (err instanceof AttemptTimeoutError) return true;
  if (err instanceof RelayHttpError) {
    return TRANSIENT_HTTP_STATUSES.has(err.status);
  }
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError" || err.name === "TimeoutError") return false;
  const statusMatch = err.message.match(/\((\d{3})\)/);
  if (statusMatch) {
    return TRANSIENT_HTTP_STATUSES.has(Number.parseInt(statusMatch[1], 10));
  }
  return /fetch failed|network|econnreset|etimedout|econnrefused|socket|connection closed|terminated/i.test(
    err.message
  );
}

function resolveTransientRetryConfig(): { maxRetries: number; baseDelayMs: number } {
  const rawRetries = process.env.AI_IMAGE_TRANSIENT_RETRIES?.trim();
  const parsedRetries = rawRetries ? Number.parseInt(rawRetries, 10) : DEFAULT_TRANSIENT_RETRIES;
  const maxRetries =
    Number.isInteger(parsedRetries) && parsedRetries >= 0 && parsedRetries <= 4
      ? parsedRetries
      : DEFAULT_TRANSIENT_RETRIES;

  const rawDelay = process.env.AI_IMAGE_RETRY_BASE_DELAY_MS?.trim();
  const parsedDelay = rawDelay ? Number.parseInt(rawDelay, 10) : DEFAULT_RETRY_BASE_DELAY_MS;
  const baseDelayMs =
    Number.isInteger(parsedDelay) && parsedDelay >= 0 && parsedDelay <= MAX_RETRY_DELAY_MS
      ? parsedDelay
      : DEFAULT_RETRY_BASE_DELAY_MS;

  return { maxRetries, baseDelayMs };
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

async function withTransientRetry<T>(
  fn: () => Promise<T>,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  const { maxRetries, baseDelayMs } = resolveTransientRetryConfig();
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      signal?.throwIfAborted();
      if (attempt >= maxRetries || !isTransientRelayError(err, signal)) {
        throw err;
      }
      const retryAfterMs = err instanceof RelayHttpError ? err.retryAfterMs : null;
      const computedBackoff =
        baseDelayMs > 0
          ? Math.min(
              Math.round(baseDelayMs * Math.pow(2, attempt) * (0.9 + Math.random() * 0.2)),
              MAX_RETRY_DELAY_MS
            )
          : 0;
      const delayMs = retryAfterMs !== null ? retryAfterMs : computedBackoff;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[openai-relay] ${label} hit transient error (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delayMs}ms: ${msg}`
      );
      attempt++;
      await abortableDelay(delayMs, signal);
    }
  }
}

function parseDataUrl(
  dataUrl: string
): { bytes: Uint8Array; mimeType: RasterMimeType } | null {
  const match = dataUrl.match(/^data:(image\/(?:png|webp|jpeg|jpg));base64,(.+)$/i);
  if (!match) return null;
  const bytes = decodeBase64(match[2]);
  return { bytes, mimeType: resolveImageMimeType(bytes, match[1]) };
}

async function fetchImageFromUrlOrData(
  imageUrl: string,
  providerJobId?: string,
  signal?: AbortSignal
): Promise<GenerateGridResult> {
  const parsedData = parseDataUrl(imageUrl);
  if (parsedData) {
    return {
      imageBytes: parsedData.bytes,
      mimeType: parsedData.mimeType,
      providerJobId,
    };
  }

  return withTransientRetry(
    async () =>
      runWithAttemptTimeout(
        async (attemptSignal) => {
          const imgRes = await fetch(imageUrl, { signal: attemptSignal });
          if (!imgRes.ok) {
            throw new RelayHttpError(
              `Failed to fetch generated image from relay URL (${imgRes.status})`,
              imgRes.status,
              parseRetryAfterMs(imgRes.headers.get("retry-after"))
            );
          }
          const contentType = imgRes.headers.get("content-type");
          const buf = new Uint8Array(await imgRes.arrayBuffer());

          return {
            imageBytes: buf,
            mimeType: resolveImageMimeType(buf, contentType),
            providerJobId,
          };
        },
        "image URL download",
        25_000,
        signal
      ),
    "image URL download",
    signal
  );
}

/**
 * OpenAI-compatible & OpenRouter multimodal image generation relay adapter.
 * Features per-attempt deadlines, isolate-level relay capability caching,
 * model-aware fast quality defaults, optional fast/fallback model routing,
 * and automatic WebP + native transparency negotiation.
 */
export class OpenAIRelayImageProvider implements ImageProvider {
  readonly name = "openai-relay";

  get nativeTransparentBackground(): boolean {
    return isOpenAIImagesTransparentEnabled();
  }

  private async callImagesEndpointOnce(
    apiBase: string,
    apiKey: string,
    model: string,
    size: string,
    req: OpenAIImageGenInput,
    outputOptions?: {
      outputFormat: OpenAIOutputFormat | null;
      outputCompression: number | null;
      background: ImageBackgroundMode | null;
      quality: string | null;
    }
  ): Promise<GenerateGridResult> {
    const attemptTimeoutMs = resolveAttemptTimeoutMs(req.resolution);
    const quality = outputOptions?.quality ?? null;
    const outputFormat = outputOptions?.outputFormat ?? null;
    const outputCompression = outputOptions?.outputCompression ?? null;
    const background = outputOptions?.background ?? null;

    return runWithAttemptTimeout(
      async (attemptSignal) => {
        let response: Response;

        if (req.referenceImages.length > 0) {
          const form = new FormData();
          form.append("model", model);
          form.append("prompt", req.prompt);
          form.append("size", size);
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
            form.append("image[]", ref.image, `ref_${i + 1}.${ext}`);
          }

          response = await fetch(`${apiBase}/images/edits`, {
            signal: attemptSignal,
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}` },
            body: form,
          });
        } else {
          const body: Record<string, unknown> = {
            model,
            prompt: req.prompt,
            size,
            n: 1,
          };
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
            signal: attemptSignal,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(body),
          });
        }

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          throw new RelayHttpError(
            `Images endpoint failed (${response.status}): ${errText.slice(0, 300)}`,
            response.status,
            parseRetryAfterMs(response.headers.get("retry-after"))
          );
        }

        const payload = (await response.json()) as {
          output_format?: string;
          data?: Array<{ b64_json?: string; url?: string }>;
        };

        const item = payload.data?.[0];
        if (item?.b64_json) {
          const imageBytes = decodeBase64(item.b64_json);
          const hintMime = payload.output_format ? `image/${payload.output_format}` : null;
          return {
            imageBytes,
            mimeType: resolveImageMimeType(imageBytes, hintMime),
          };
        }
        if (item?.url) {
          return fetchImageFromUrlOrData(item.url, undefined, req.signal);
        }

        throw new Error("Images endpoint response did not contain b64_json or url");
      },
      `/images (${size})`,
      attemptTimeoutMs,
      req.signal
    );
  }

  private async tryImagesEndpoint(
    apiBase: string,
    apiKey: string,
    model: string,
    req: OpenAIImageGenInput,
    sizeCandidates?: string[]
  ): Promise<GenerateGridResult> {
    const caps = getRelayCapabilities(apiBase, model);
    // Allow explicit override via AI_IMAGE_SIZE for 1:1 grid requests
    const configuredSize = sizeCandidates ? undefined : process.env.AI_IMAGE_SIZE?.trim();
    // Official OpenAI gpt-image-1* and dall-e-2/3 models only support 1024x1024 for 1:1 squares
    // regardless of whether they are called directly or through an OpenAI-compatible relay.
    // Sending 2048x2048 first wastes a full multipart upload roundtrip on every cold isolate.
    const isStandardSquareOnlyModel =
      isOfficialOpenAIBase(apiBase) || /^(?:gpt-image-1(?:\.\d+|-mini)?|dall-e-[23])$/i.test(model);
    const defaultGridCandidates =
      isStandardSquareOnlyModel || req.resolution === "1K"
        ? ["1024x1024"]
        : req.resolution === "4K"
          ? ["3840x3840", "4096x4096", "2048x2048", "1024x1024"]
          : ["2048x2048", "1024x1024"];
    const rawCandidates = configuredSize
      ? [configuredSize]
      : sizeCandidates ?? defaultGridCandidates;
    const filteredCandidates = rawCandidates.filter((size) => !caps.rejectedSizes.has(size));
    const candidates =
      filteredCandidates.length > 0
        ? filteredCandidates
        : [rawCandidates[rawCandidates.length - 1]];

    const requestedBackground: ImageBackgroundMode | null =
      req.background !== undefined
        ? req.background
        : this.nativeTransparentBackground
          ? "transparent"
          : null;
    const resolvedFormat = resolveOutputFormatConfig(requestedBackground === "transparent");
    const baseFormat =
      resolvedFormat.outputFormat && caps.rejectedOutputFormats.has(resolvedFormat.outputFormat)
        ? { outputFormat: null, outputCompression: null }
        : resolvedFormat;
    const baseQuality = caps.qualityUnsupported
      ? null
      : resolveImageQuality(model, req.quality, Boolean(req.isQuickPreview));

    let lastErr: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const size = candidates[i];
      const hasSmallerCandidate = i < candidates.length - 1;
      let activeReq = req;
      let outputOptions: {
        outputFormat: OpenAIOutputFormat | null;
        outputCompression: number | null;
        background: ImageBackgroundMode | null;
        quality: string | null;
      } = {
        ...baseFormat,
        background: requestedBackground,
        quality: baseQuality,
      };

      const callWithRetry = () =>
        withTransientRetry(
          () => this.callImagesEndpointOnce(apiBase, apiKey, model, size, activeReq, outputOptions),
          `/images (${size})`,
          activeReq.signal
        );

      try {
        return await callWithRetry();
      } catch (err) {
        activeReq.signal?.throwIfAborted();
        lastErr = err;
        // Only retry validation fallbacks on 400/422 errors
        if (!isValidationRetryableStatus(err)) {
          throw err;
        }
        // If the relay rejected the size itself, remember it and move directly to the next size
        // without stripping background="transparent", output_format, or quality.
        if (hasSmallerCandidate && isSizeOnlyValidationError(err)) {
          caps.rejectedSizes.add(size);
          console.warn(
            `[openai-relay] size=${size} unsupported, caching and trying next size while keeping output options...`
          );
          continue;
        }
        // If quality was rejected explicitly, retry once at the same size WITHOUT quality.
        if (outputOptions.quality !== null && isQualityValidationError(err)) {
          console.warn(
            `[openai-relay] size=${size} with quality=${outputOptions.quality} rejected, retrying without quality...`
          );
          outputOptions = { ...outputOptions, quality: null };
          try {
            const res = await callWithRetry();
            caps.qualityUnsupported = true;
            return res;
          } catch (retryErr) {
            activeReq.signal?.throwIfAborted();
            lastErr = retryErr;
            if (!isValidationRetryableStatus(retryErr)) {
              throw retryErr;
            }
          }
        }
        // If background was sent, retry once at the same size WITHOUT background (some relays/models reject it).
        if (outputOptions.background !== null) {
          console.warn(
            `[openai-relay] size=${size} with background=${outputOptions.background} rejected, retrying without background...`
          );
          const wasTransparent = outputOptions.background === "transparent";
          outputOptions = { ...outputOptions, background: null };
          if (wasTransparent && activeReq.opaqueFallbackPrompt) {
            activeReq = { ...activeReq, prompt: activeReq.opaqueFallbackPrompt };
          }
          try {
            return await callWithRetry();
          } catch (retryErr) {
            activeReq.signal?.throwIfAborted();
            lastErr = retryErr;
            if (!isValidationRetryableStatus(retryErr)) {
              throw retryErr;
            }
          }
        }
        // If output_format was sent, retry once at the same size WITHOUT output_format/output_compression
        // before falling back to smaller dimensions (some third-party relays reject newer OpenAI params).
        if (outputOptions.outputFormat !== null) {
          const rejectedFormat = outputOptions.outputFormat;
          console.warn(
            `[openai-relay] size=${size} with output_format=${rejectedFormat} rejected, retrying without output_format...`
          );
          outputOptions = { ...outputOptions, outputFormat: null, outputCompression: null };
          try {
            const res = await callWithRetry();
            caps.rejectedOutputFormats.add(rejectedFormat);
            return res;
          } catch (retryErr) {
            activeReq.signal?.throwIfAborted();
            lastErr = retryErr;
            if (!isValidationRetryableStatus(retryErr)) {
              throw retryErr;
            }
          }
        }
        // If quality was still set and not explicitly named in the error, try stripping it before giving up on size.
        if (outputOptions.quality !== null) {
          outputOptions = { ...outputOptions, quality: null };
          try {
            const res = await callWithRetry();
            caps.qualityUnsupported = true;
            return res;
          } catch (retryErr) {
            activeReq.signal?.throwIfAborted();
            lastErr = retryErr;
            if (!isValidationRetryableStatus(retryErr)) {
              throw retryErr;
            }
          }
        }
        if (hasSmallerCandidate) {
          caps.rejectedSizes.add(size);
        }
        console.warn(`[openai-relay] size=${size} rejected, trying next size...`);
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error("Images endpoint failed");
  }

  private async tryChatCompletionsEndpoint(
    apiBase: string,
    apiKey: string,
    model: string,
    req: OpenAIImageGenInput
  ): Promise<GenerateGridResult> {
    const caps = getRelayCapabilities(apiBase, model);
    const attemptTimeoutMs = resolveAttemptTimeoutMs(req.resolution);
    const refParts = await Promise.all(
      req.referenceImages.map(async (ref) => ({
        type: "image_url",
        image_url: {
          url: `data:${ref.image.type};base64,${Buffer.from(await ref.image.arrayBuffer()).toString("base64")}`,
        },
      }))
    );
    const contentParts: Array<Record<string, unknown>> = [
      { type: "text", text: req.prompt },
      ...refParts,
    ];

    const configuredReasoningEffort = caps.reasoningUnsupported
      ? ""
      : process.env.AI_IMAGE_REASONING_EFFORT?.trim() || "";

    const invokeChat = async (includeReasoning: boolean) => {
      const requestBody: Record<string, unknown> = {
        model,
        modalities: ["image", "text"],
        image_config: {
          aspect_ratio: req.aspectRatio,
          image_size: req.resolution,
        },
        messages: [
          {
            role: "user",
            content: contentParts,
          },
        ],
      };
      if (includeReasoning && configuredReasoningEffort) {
        requestBody.reasoning = { effort: configuredReasoningEffort };
      }

      const bodyJson = JSON.stringify(requestBody);

      return withTransientRetry(
        async () =>
          runWithAttemptTimeout(
            async (attemptSignal) => {
              const res = await fetch(`${apiBase}/chat/completions`, {
                signal: attemptSignal,
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${apiKey}`,
                },
                body: bodyJson,
              });
              if (!res.ok) {
                const errText = await res.text().catch(() => "");
                throw new RelayHttpError(
                  `Chat completions failed (${res.status}): ${errText.slice(0, 300)}`,
                  res.status,
                  parseRetryAfterMs(res.headers.get("retry-after"))
                );
              }
              return (await res.json()) as {
                id?: string;
                choices?: Array<{
                  message?: {
                    images?: Array<{ image_url?: { url?: string } }>;
                    content?: string | Array<{ type?: string; image_url?: { url?: string } }>;
                  };
                }>;
              };
            },
            "/chat/completions",
            attemptTimeoutMs,
            req.signal
          ),
        "/chat/completions",
        req.signal
      );
    };

    let payload;
    try {
      payload = await invokeChat(Boolean(configuredReasoningEffort));
    } catch (err) {
      if (configuredReasoningEffort && isValidationRetryableStatus(err)) {
        caps.reasoningUnsupported = true;
        payload = await invokeChat(false);
      } else {
        throw err;
      }
    }

    const message = payload.choices?.[0]?.message;
    let imageUrl: string | undefined = message?.images?.[0]?.image_url?.url;

    if (!imageUrl && Array.isArray(message?.content)) {
      const imgPart = message.content.find((p) => p.image_url?.url);
      imageUrl = imgPart?.image_url?.url;
    }

    if (!imageUrl && typeof message?.content === "string") {
      const dataMatch = message.content.match(
        /data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/=]+/
      );
      if (dataMatch) {
        imageUrl = dataMatch[0];
      } else {
        const urlMatch = message.content.match(/https?:\/\/[^\s)"']+/);
        if (urlMatch) imageUrl = urlMatch[0];
      }
    }

    if (!imageUrl) {
      throw new Error("Chat completions response did not contain a generated image");
    }

    return fetchImageFromUrlOrData(imageUrl, payload.id, req.signal);
  }

  private async executeForModel(
    apiBase: string,
    apiKey: string,
    model: string,
    req: OpenAIImageGenInput,
    sizeCandidates?: string[]
  ): Promise<GenerateGridResult> {
    const provider = (process.env.AI_IMAGE_PROVIDER || "").trim().toLowerCase();
    const forcedEndpoint = (process.env.AI_IMAGE_ENDPOINT || "").trim().toLowerCase();
    const strictImagesOnly = forcedEndpoint === "images";
    const preferImagesApi =
      strictImagesOnly ||
      (forcedEndpoint !== "chat" &&
        (provider === "openai" || /^(gpt-image|dall-e)/i.test(model)));

    if (preferImagesApi) {
      try {
        return await this.tryImagesEndpoint(apiBase, apiKey, model, req, sizeCandidates);
      } catch (primaryErr) {
        req.signal?.throwIfAborted();
        if (strictImagesOnly) {
          throw primaryErr;
        }
        const msg = primaryErr instanceof Error ? primaryErr.message : "";
        // Only fall back to /chat/completions if the /images endpoint itself is unsupported (404/405)
        if (msg.includes("(404)") || msg.includes("(405)")) {
          console.warn("[openai-relay] /images endpoint unsupported, falling back to /chat/completions");
          const chatReq = req.opaqueFallbackPrompt
            ? { ...req, prompt: req.opaqueFallbackPrompt }
            : req;
          return this.tryChatCompletionsEndpoint(apiBase, apiKey, model, chatReq);
        }
        throw primaryErr;
      }
    }

    try {
      return await this.tryChatCompletionsEndpoint(apiBase, apiKey, model, req);
    } catch (primaryErr) {
      req.signal?.throwIfAborted();
      if (!shouldFallbackFromChatToImages(primaryErr)) {
        throw primaryErr;
      }
      console.warn(
        "[openai-relay] /chat/completions incompatible, falling back to /images:",
        primaryErr
      );
      return this.tryImagesEndpoint(apiBase, apiKey, model, req, sizeCandidates);
    }
  }

  private async executeGeneration(
    req: OpenAIImageGenInput,
    sizeCandidates?: string[]
  ): Promise<GenerateGridResult> {
    const apiBase = (process.env.AI_IMAGE_API_BASE || "https://openrouter.ai/api/v1").replace(
      /\/$/,
      ""
    );
    const apiKey = process.env.AI_IMAGE_API_KEY;
    const configuredModel = process.env.AI_IMAGE_MODEL || "google/gemini-3-pro-image-preview";
    const fastModel = process.env.AI_IMAGE_FAST_MODEL?.trim();
    const fallbackModel = process.env.AI_IMAGE_FALLBACK_MODEL?.trim();
    const model = req.preferFastModel && fastModel ? fastModel : configuredModel;

    if (!apiKey) {
      throw new Error("AI_IMAGE_API_KEY is not configured for openai-relay provider");
    }

    try {
      return await this.executeForModel(apiBase, apiKey, model, req, sizeCandidates);
    } catch (err) {
      req.signal?.throwIfAborted();
      if (fallbackModel && fallbackModel !== model && isTransientRelayError(err, req.signal)) {
        console.warn(
          `[openai-relay] Primary model "${model}" failed transiently, failing over to "${fallbackModel}"...`
        );
        return this.executeForModel(apiBase, apiKey, fallbackModel, req, sizeCandidates);
      }
      throw err;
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
        : req.resolution === "2K"
          ? ["2048x2048", "1024x1024"]
          : ["1024x1024"];
    const background: ImageBackgroundMode | null =
      req.background !== undefined
        ? req.background
        : req.kind === "banner"
          ? null
          : this.nativeTransparentBackground
            ? "transparent"
            : null;
    return this.executeGeneration(
      { ...req, referenceImages: rasterRefs, background, preferFastModel: req.resolution === "1K" },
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
        : this.nativeTransparentBackground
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
