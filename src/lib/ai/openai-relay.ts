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
  const model = (env.AI_IMAGE_MODEL || "gpt-image-1").trim();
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

const OFFICIAL_OPENAI_GPT_IMAGE_RE = /^gpt-image-1(?:\.\d+|-mini)?$/i;
const OFFICIAL_OPENAI_SQUARE_ONLY_RE = /^(?:gpt-image-1(?:\.\d+|-mini)?|dall-e-[23])$/i;

function resolveImageQuality(
  model: string,
  reqQuality?: ImageQualityMode,
  isQuickPreview = false
): string | null {
  const explicit = (reqQuality || process.env.AI_IMAGE_QUALITY?.trim() || "").toLowerCase();
  if (explicit) {
    return explicit === "auto" ? null : explicit;
  }
  // Only official OpenAI gpt-image-1* models default to slow "high" quality when omitted.
  // Never inject synthetic `quality` into custom relay aliases (e.g. gpt-image-2.5-flare).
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
    return err.responseBody;
  }
  return err instanceof Error ? err.message : "";
}

function isValidationRetryableStatus(err: unknown): boolean {
  if (err instanceof RelayHttpError) {
    return err.status === 400 || err.status === 422;
  }
  const msg = err instanceof Error ? err.message : "";
  return msg.includes("(400)") || msg.includes("(422)");
}

function isSizeOnlyValidationError(err: unknown): boolean {
  const msg = getRelayErrorText(err);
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
  const msg = getRelayErrorText(err);
  return /\bquality\b/i.test(msg);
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

  const imgRes = await fetch(imageUrl, { signal });
  if (!imgRes.ok) {
    throw new RelayHttpError(
      `Failed to fetch generated image from relay URL (${imgRes.status})`,
      imgRes.status
    );
  }
  const contentType = imgRes.headers.get("content-type");
  const buf = new Uint8Array(await imgRes.arrayBuffer());

  return {
    imageBytes: buf,
    mimeType: resolveImageMimeType(buf, contentType),
    providerJobId,
  };
}

/**
 * OpenAI-compatible `/images/generations` & `/images/edits` image generation adapter.
 * Sends a single direct upstream request governed only by the caller's signal and
 * upstream timeout (no artificial per-attempt cutoff or transient retry loops),
 * with isolate-level parameter/size capability caching, model-aware fast quality
 * defaults, and automatic WebP + native transparency negotiation.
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
    size: string | null,
    req: OpenAIImageGenInput,
    outputOptions?: {
      outputFormat: OpenAIOutputFormat | null;
      outputCompression: number | null;
      background: ImageBackgroundMode | null;
      quality: string | null;
    }
  ): Promise<GenerateGridResult> {
    const quality = outputOptions?.quality ?? null;
    const outputFormat = outputOptions?.outputFormat ?? null;
    const outputCompression = outputOptions?.outputCompression ?? null;
    const background = outputOptions?.background ?? null;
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
        form.append("image[]", ref.image, `ref_${i + 1}.${ext}`);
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
      const requestId =
        response.headers.get("x-request-id") ||
        response.headers.get("cf-ray") ||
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
        `[openai-relay] Request failed (${response.status}) [${diagSummary}]: ${errText.slice(0, 300)}`
      );
      throw new RelayHttpError(
        `Images endpoint failed (${response.status}) [${diagSummary}]: ${errText.slice(0, 300)}`,
        response.status,
        errText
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
  }

  private async tryImagesEndpoint(
    apiBase: string,
    apiKey: string,
    model: string,
    req: OpenAIImageGenInput,
    sizeCandidates?: string[]
  ): Promise<GenerateGridResult> {
    const caps = getRelayCapabilities(apiBase, model);
    // Allow explicit override via AI_IMAGE_SIZE for 1:1 grid requests (use "none" to omit `size`)
    const configuredSize = sizeCandidates ? undefined : process.env.AI_IMAGE_SIZE?.trim();
    const omitSize = configuredSize?.toLowerCase() === "none";
    // Official OpenAI gpt-image-1* and dall-e-2/3 models only support 1024x1024 for 1:1 squares
    // regardless of whether they are called directly or through an OpenAI-compatible relay.
    // Sending 2048x2048 first wastes a full multipart upload roundtrip on every cold isolate.
    const isStandardSquareOnlyModel =
      isOfficialOpenAIBase(apiBase) || OFFICIAL_OPENAI_SQUARE_ONLY_RE.test(model);
    const defaultGridCandidates: Array<string | null> =
      isStandardSquareOnlyModel || req.resolution === "1K"
        ? ["1024x1024"]
        : req.resolution === "4K"
          ? ["3840x3840", "4096x4096", "2048x2048", "1024x1024"]
          : ["2048x2048", "1024x1024"];
    const rawCandidates: Array<string | null> = omitSize
      ? [null]
      : configuredSize
        ? [configuredSize]
        : sizeCandidates ?? defaultGridCandidates;
    const filteredCandidates = rawCandidates.filter(
      (size) => size === null || !caps.rejectedSizes.has(size)
    );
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

      const callOnce = () =>
        this.callImagesEndpointOnce(apiBase, apiKey, model, size, activeReq, outputOptions);

      try {
        return await callOnce();
      } catch (err) {
        activeReq.signal?.throwIfAborted();
        lastErr = err;
        // Only fall back on 400/422 parameter/size validation errors (never retry 5xx/network errors)
        if (!isValidationRetryableStatus(err)) {
          throw err;
        }
        // If the relay rejected the size itself, remember it and move directly to the next size
        // without stripping background="transparent", output_format, or quality.
        if (hasSmallerCandidate && size !== null && isSizeOnlyValidationError(err)) {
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
            const res = await callOnce();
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
            return await callOnce();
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
            const res = await callOnce();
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
            const res = await callOnce();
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
        if (hasSmallerCandidate && size !== null) {
          caps.rejectedSizes.add(size);
        }
        console.warn(`[openai-relay] size=${size} rejected, trying next size...`);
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
      throw new Error("AI_IMAGE_API_KEY is not configured for openai-relay provider");
    }

    return this.tryImagesEndpoint(apiBase, apiKey, model, req, sizeCandidates);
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
