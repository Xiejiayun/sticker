import { Buffer } from "node:buffer";
import { detectImageMimeType } from "../storage/media";
import type {
  GenerateAssetRequest,
  GenerateGridRequest,
  GenerateGridResult,
  GenerateLookRequest,
  ImageProvider,
  ReferenceImageInput,
} from "./types";

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524]);
const DEFAULT_TRANSIENT_RETRIES = 1;
const DEFAULT_RETRY_BASE_DELAY_MS = 400;
const MAX_RETRY_DELAY_MS = 10_000;
const DEFAULT_ATTEMPT_TIMEOUT_1K_MS = 40_000;
const DEFAULT_ATTEMPT_TIMEOUT_HD_MS = 55_000;

class GeminiRelayHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = "GeminiRelayHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

class GeminiAttemptTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Gemini relay timed out after ${timeoutMs}ms`);
    this.name = "GeminiAttemptTimeoutError";
  }
}

function decodeBase64(b64: string): Uint8Array {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function normalizeGeminiMime(raw?: string | null): "image/png" | "image/webp" | "image/jpeg" | null {
  if (!raw) return null;
  const normalized = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "image/webp") return "image/webp";
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "image/jpeg";
  if (normalized === "image/png") return "image/png";
  return null;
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

function resolveAttemptTimeoutMs(resolution: string): number {
  const raw = process.env.AI_IMAGE_ATTEMPT_TIMEOUT_MS?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 180_000) {
      return parsed;
    }
  }
  return resolution === "1K" ? DEFAULT_ATTEMPT_TIMEOUT_1K_MS : DEFAULT_ATTEMPT_TIMEOUT_HD_MS;
}

function resolveRetryConfig(): { maxRetries: number; baseDelayMs: number } {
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

function isTransientGeminiError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  if (err instanceof GeminiAttemptTimeoutError) return true;
  if (err instanceof GeminiRelayHttpError) {
    return TRANSIENT_HTTP_STATUSES.has(err.status);
  }
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError" || err.name === "TimeoutError") return false;
  return /fetch failed|network|econnreset|etimedout|econnrefused|socket|connection closed|terminated/i.test(
    err.message
  );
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

/**
 * Native Google Gemini Image Generation API (or compatible Gemini relay) adapter.
 * Supports 1K/2K/4K 1:1 native generation, per-attempt deadlines, fast transient retries,
 * optional fast/fallback model routing, and multi-image references via inlineData.
 */
export class GeminiRelayImageProvider implements ImageProvider {
  readonly name = "gemini-relay";

  private async invokeModel(params: {
    apiBase: string;
    apiKey: string;
    model: string;
    parts: Array<Record<string, unknown>>;
    aspectRatio: string;
    resolution: string;
    signal?: AbortSignal;
  }): Promise<GenerateGridResult> {
    const attemptTimeoutMs = resolveAttemptTimeoutMs(params.resolution);
    const { maxRetries, baseDelayMs } = resolveRetryConfig();
    const rawThinkingBudget = process.env.AI_IMAGE_THINKING_BUDGET?.trim();
    const parsedThinkingBudget = rawThinkingBudget ? Number.parseInt(rawThinkingBudget, 10) : null;
    let includeThinkingBudget =
      parsedThinkingBudget !== null &&
      Number.isInteger(parsedThinkingBudget) &&
      parsedThinkingBudget >= 0;

    const endpoint = `${params.apiBase}/models/${params.model}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

    const runOnce = async (): Promise<GenerateGridResult> => {
      const generationConfig: Record<string, unknown> = {
        responseModalities: ["IMAGE"],
        imageConfig: {
          aspectRatio: params.aspectRatio,
          imageSize: params.resolution,
        },
      };
      if (includeThinkingBudget && parsedThinkingBudget !== null) {
        generationConfig.thinkingConfig = { thinkingBudget: parsedThinkingBudget };
      }
      const bodyJson = JSON.stringify({
        contents: [{ role: "user", parts: params.parts }],
        generationConfig,
      });

      const attemptController = new AbortController();
      const timer = setTimeout(() => {
        attemptController.abort(new GeminiAttemptTimeoutError(attemptTimeoutMs));
      }, attemptTimeoutMs);
      const combinedSignal = params.signal
        ? AbortSignal.any([params.signal, attemptController.signal])
        : attemptController.signal;

      try {
        const response = await fetch(endpoint, {
          signal: combinedSignal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: bodyJson,
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          throw new GeminiRelayHttpError(
            `Gemini relay failed (${response.status}): ${errText.slice(0, 300)}`,
            response.status,
            parseRetryAfterMs(response.headers.get("retry-after"))
          );
        }

        const payload = (await response.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                inlineData?: { mimeType?: string; data?: string };
              }>;
            };
          }>;
        };

        const imagePart = payload.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!imagePart?.inlineData?.data) {
          throw new Error("Gemini relay did not return image inlineData");
        }

        const imageBytes = decodeBase64(imagePart.inlineData.data);
        const mime =
          detectImageMimeType(imageBytes) ??
          normalizeGeminiMime(imagePart.inlineData.mimeType) ??
          "image/png";
        return {
          imageBytes,
          mimeType: mime,
        };
      } catch (err) {
        if (params.signal?.aborted) {
          throw err;
        }
        if (attemptController.signal.aborted) {
          throw new GeminiAttemptTimeoutError(attemptTimeoutMs);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    let attempt = 0;
    while (true) {
      try {
        return await runOnce();
      } catch (err) {
        params.signal?.throwIfAborted();
        if (
          includeThinkingBudget &&
          err instanceof GeminiRelayHttpError &&
          (err.status === 400 || err.status === 422)
        ) {
          includeThinkingBudget = false;
          continue;
        }
        if (attempt >= maxRetries || !isTransientGeminiError(err, params.signal)) {
          throw err;
        }
        const retryAfterMs = err instanceof GeminiRelayHttpError ? err.retryAfterMs : null;
        const computedBackoff =
          baseDelayMs > 0
            ? Math.min(
                Math.round(baseDelayMs * Math.pow(2, attempt) * (0.9 + Math.random() * 0.2)),
                MAX_RETRY_DELAY_MS
              )
            : 0;
        const delayMs = retryAfterMs !== null ? retryAfterMs : computedBackoff;
        console.warn(
          `[gemini-relay] model=${params.model} hit transient error (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delayMs}ms`
        );
        attempt++;
        await abortableDelay(delayMs, params.signal);
      }
    }
  }

  private async generateWithConfig(params: {
    signal?: AbortSignal;
    prompt: string;
    aspectRatio: string;
    resolution: string;
    referenceImages: ReferenceImageInput[];
    preferFastModel?: boolean;
  }): Promise<GenerateGridResult> {
    const apiBase = (
      process.env.AI_IMAGE_API_BASE || "https://generativelanguage.googleapis.com/v1beta"
    ).replace(/\/$/, "");
    const apiKey = process.env.AI_IMAGE_API_KEY;
    const configuredModel = process.env.AI_IMAGE_MODEL || "gemini-3-pro-image-preview";
    const fastModel = process.env.AI_IMAGE_FAST_MODEL?.trim();
    const fallbackModel = process.env.AI_IMAGE_FALLBACK_MODEL?.trim();
    const model = params.preferFastModel && fastModel ? fastModel : configuredModel;

    if (!apiKey) {
      throw new Error("AI_IMAGE_API_KEY is not configured for gemini-relay provider");
    }

    const rasterRefs = params.referenceImages.filter(
      (ref) => ref.image.type && ref.image.type !== "image/svg+xml"
    );
    const refParts = await Promise.all(
      rasterRefs.map(async (ref) => ({
        inlineData: {
          mimeType: ref.image.type,
          data: Buffer.from(await ref.image.arrayBuffer()).toString("base64"),
        },
      }))
    );
    const parts: Array<Record<string, unknown>> = [{ text: params.prompt }, ...refParts];

    try {
      return await this.invokeModel({
        apiBase,
        apiKey,
        model,
        parts,
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        signal: params.signal,
      });
    } catch (err) {
      params.signal?.throwIfAborted();
      if (fallbackModel && fallbackModel !== model && isTransientGeminiError(err, params.signal)) {
        console.warn(
          `[gemini-relay] Primary model "${model}" failed transiently, failing over to "${fallbackModel}"...`
        );
        return this.invokeModel({
          apiBase,
          apiKey,
          model: fallbackModel,
          parts,
          aspectRatio: params.aspectRatio,
          resolution: params.resolution,
          signal: params.signal,
        });
      }
      throw err;
    }
  }

  async generateGrid(req: GenerateGridRequest): Promise<GenerateGridResult> {
    return this.generateWithConfig(req);
  }

  async generateAsset(req: GenerateAssetRequest): Promise<GenerateGridResult> {
    return this.generateWithConfig({ ...req, preferFastModel: req.resolution === "1K" });
  }

  async generateLook(req: GenerateLookRequest): Promise<GenerateGridResult> {
    return this.generateWithConfig({ ...req, preferFastModel: true });
  }
}
