import type { Copy, CopyValues } from "./copy";

/** An app-authored message, with values kept separate from the translation key. */
export class DisplayError extends Error {
  readonly values?: CopyValues;

  constructor(message: string, values?: CopyValues) {
    super(message);
    this.values = values;
  }
}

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
};

/** Provider diagnostics stay in server logs; UI shows a localized actionable error. */
export function errorCopy(copy: Copy, error: unknown, fallback: string): string {
  if (error instanceof DisplayError) return copy(error.message, error.values);
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return copy(Object.hasOwn(PUBLIC_ERRORS, message) ? PUBLIC_ERRORS[message] : fallback);
}
