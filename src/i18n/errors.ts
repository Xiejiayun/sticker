import type { Copy, CopyValues } from "./copy";

/** An app-authored message, with values kept separate from the translation key. */
export class DisplayError extends Error {
  readonly values?: CopyValues;

  constructor(message: string, values?: CopyValues) {
    super(message);
    this.values = values;
  }
}

export type StructuredApiErrorCode =
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_RATE_LIMITED"
  | "UPSTREAM_CONTENT_POLICY"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_INVALID_IMAGE"
  | "UPSTREAM_BAD_REQUEST"
  | "REFERENCE_MISSING"
  | "ORIGIN_MISMATCH"
  | "DUPLICATE_REQUEST"
  | "INSUFFICIENT_CREDITS"
  | "UNAUTHORIZED";

const PUBLIC_ERROR_CODES: Record<string, string> = {
  UPSTREAM_TIMEOUT: "Generation timed out. Please try again; held credits are auto-refunded.",
  UPSTREAM_RATE_LIMITED: "The image service is busy right now. Please wait a moment and try again.",
  UPSTREAM_CONTENT_POLICY: "Your prompt or reference photo was flagged by the safety filter. Please adjust it and try again.",
  UPSTREAM_UNAVAILABLE: "The image service is temporarily unavailable. Please try again shortly.",
  UPSTREAM_INVALID_IMAGE: "The AI provider returned an unreadable image. Please try again.",
  UPSTREAM_BAD_REQUEST: "Please check your settings and try again.",
  REFERENCE_MISSING: "A reference image is unavailable. Please upload it again.",
  ORIGIN_MISMATCH: "Your session origin did not match. Please reload the page and try again.",
  DUPLICATE_REQUEST: "This generation request is already in progress.",
  INSUFFICIENT_CREDITS: "Not enough credits. Please top up and try again.",
  UNAUTHORIZED: "Please sign in to continue.",
};

const PUBLIC_ERRORS: Record<string, string> = {
  Unauthorized: "Please sign in to continue.",
  "Pack not found": "Sticker pack not found",
  "Sticker pack not found": "Sticker pack not found",
  "Image storage is not configured": "Image storage is not configured",
  "Insufficient credits": "Not enough credits. Please top up and try again.",
  "Invalid request payload": "Please check your settings and try again.",
  "Invalid checkout request": "Please check your settings and try again.",
  "Credit package not found": "This credit pack is unavailable. Please refresh and try again.",
  "Invalid or unavailable reference image": "A reference image is unavailable. Please upload it again.",
  "Sticker pack must be completed before generating store assets": "Wait for your sticker pack to finish before generating store assets.",
  "Missing master image": "The original sticker sheet is unavailable. Please reload and try again.",
  "Cross-origin request not allowed": "Your session origin did not match. Please reload the page and try again.",
  "WebP export is not supported in this browser": "WebP export is not supported in this browser. Please save as PNG or try Chrome/Edge.",
  "Generation timed out and credits were refunded": "Generation timed out. Please try again; held credits are auto-refunded.",
  "Generation timed out": "Generation timed out. Please try again; held credits are auto-refunded.",
  "Generation timed out or the connection was closed. Please try again.": "Generation timed out. Please try again; held credits are auto-refunded.",
  "Image generation timed out while waiting for the AI service. Please try again.": "Generation timed out. Please try again; held credits are auto-refunded.",
  "The AI image service is temporarily rate-limited. Please wait a moment and try again.": "The image service is busy right now. Please wait a moment and try again.",
  "The request was blocked by the AI safety filter. Please adjust your prompt or reference image and try again.": "Your prompt or reference photo was flagged by the safety filter. Please adjust it and try again.",
  "The AI service returned an invalid or unreadable image response. Please try again.": "The AI provider returned an unreadable image. Please try again.",
  "The AI service rejected the generation parameters. Please try again or adjust your settings.": "Please check your settings and try again.",
  "The AI image service is temporarily unavailable. Please try again shortly.": "The image service is temporarily unavailable. Please try again shortly.",
  "Duplicate request": "This generation request is already in progress.",
};

export const PUBLIC_ERROR_MESSAGES: readonly string[] = [
  ...new Set([
    ...Object.values(PUBLIC_ERROR_CODES),
    ...Object.values(PUBLIC_ERRORS),
  ]),
];

function extractCode(error: unknown, explicitCode?: string | null): string {
  if (typeof explicitCode === "string" && explicitCode.length > 0) {
    return explicitCode;
  }
  if (error && typeof error === "object" && "code" in error) {
    const candidate = (error as { code?: unknown }).code;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return "";
}

/** Provider diagnostics stay in server logs; UI shows a localized actionable error. */
export function errorCopy(
  copy: Copy,
  error: unknown,
  fallback: string,
  code?: string | null
): string {
  if (error instanceof DisplayError) return copy(error.message, error.values);
  const resolvedCode = extractCode(error, code);
  if (resolvedCode && Object.hasOwn(PUBLIC_ERROR_CODES, resolvedCode)) {
    return copy(PUBLIC_ERROR_CODES[resolvedCode]);
  }
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : error && typeof error === "object" && "error" in error && typeof (error as { error?: unknown }).error === "string"
          ? (error as { error: string }).error
          : "";
  if (message && Object.hasOwn(PUBLIC_ERROR_CODES, message)) {
    return copy(PUBLIC_ERROR_CODES[message]);
  }
  return copy(Object.hasOwn(PUBLIC_ERRORS, message) ? PUBLIC_ERRORS[message] : fallback);
}

export const localizeApiError = errorCopy;
