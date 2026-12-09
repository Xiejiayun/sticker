export type StoreAssetKind = "cover" | "banner" | "icon" | "reward_guide" | "reward_thanks";
export type ImageBackgroundMode = "transparent" | "opaque";
export type ImageQualityMode = "low" | "medium" | "high" | "auto";
export type LookExploreMode = "style_grid_2x2" | "variant_grid_2x2" | "single_refine";

export interface ReferenceImageInput {
  // Loaded from private storage for this request; only stable URLs are persisted.
  image: Blob;
  role: "character_anchor" | "character" | "pet" | "outfit" | "prop";
}

export interface GenerateGridRequest {
  signal?: AbortSignal;
  prompt: string;
  aspectRatio: "1:1";
  resolution: "1K" | "2K" | "4K";
  gridSize: "3x3" | "4x4";
  referenceImages: ReferenceImageInput[];
  slotsPreview?: Array<{ index: number; caption: string }>;
  background?: ImageBackgroundMode;
  quality?: ImageQualityMode;
  opaqueFallbackPrompt?: string;
}

export interface GenerateAssetRequest {
  signal?: AbortSignal;
  kind: StoreAssetKind;
  prompt: string;
  aspectRatio: "1:1" | "16:9" | "4:3";
  resolution: "1K" | "2K";
  referenceImages: ReferenceImageInput[];
  background?: ImageBackgroundMode;
  quality?: ImageQualityMode;
  opaqueFallbackPrompt?: string;
}

export interface GenerateLookRequest {
  signal?: AbortSignal;
  mode: LookExploreMode;
  prompt: string;
  aspectRatio: "1:1";
  resolution: "1K";
  referenceImages: ReferenceImageInput[];
  candidateLabels?: string[];
  background?: ImageBackgroundMode;
  quality?: ImageQualityMode;
  opaqueFallbackPrompt?: string;
}

export interface GenerateGridResult {
  imageBytes: Uint8Array;
  mimeType: "image/png" | "image/webp" | "image/jpeg" | "image/svg+xml";
  providerJobId?: string;
  rawMeta?: Record<string, unknown>;
}

export type AIProviderErrorCode =
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_RATE_LIMITED"
  | "UPSTREAM_CONTENT_POLICY"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_INVALID_IMAGE"
  | "UPSTREAM_BAD_REQUEST";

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

export function isAIProviderError(err: unknown): err is AIProviderError {
  return (
    err instanceof AIProviderError ||
    (err instanceof Error &&
      err.name === "AIProviderError" &&
      typeof (err as { code?: unknown }).code === "string")
  );
}

export function sanitizeProviderErrorSnippet(raw: string, maxLen = 240, secrets: string[] = []): string {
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

export interface ImageProvider {
  readonly name: string;
  readonly nativeTransparentBackground?: boolean;
  supportsTransparentBackground?(options?: { preferFastModel?: boolean; model?: string }): boolean;
  generateGrid(req: GenerateGridRequest): Promise<GenerateGridResult>;
  generateAsset(req: GenerateAssetRequest): Promise<GenerateGridResult>;
  generateLook(req: GenerateLookRequest): Promise<GenerateGridResult>;
}
