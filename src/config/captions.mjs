import presetCaptions from "./preset-captions.json" with { type: "json" };

// Kept independent of React/Next so validation, prompts, and the editor share one contract.
export const CAPTION_LANGUAGE_NAMES = /** @type {const} */ ({
  en: "English",
  zh: "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  ja: "Japanese",
  ko: "Korean",
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
  ar: "Arabic",
  hi: "Hindi",
  id: "Indonesian",
});

/** @typedef {keyof typeof CAPTION_LANGUAGE_NAMES} CaptionLanguage */
/** @typedef {"none" | CaptionLanguage} CaptionMode */

export const CAPTION_LANGUAGES = /** @type {[CaptionLanguage, ...CaptionLanguage[]]} */ (Object.keys(CAPTION_LANGUAGE_NAMES));
export const CAPTION_MODES = /** @type {["none", ...CaptionLanguage[]]} */ (
  ["none", ...Object.keys(CAPTION_LANGUAGE_NAMES)]
);
export const MAX_CAPTION_LENGTH = 24;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** @param {unknown} value @returns {value is CaptionMode} */
export function isCaptionMode(value) {
  return typeof value === "string" && CAPTION_MODES.includes(/** @type {CaptionMode} */ (value));
}

/** @param {string} locale @returns {CaptionLanguage} */
export function getDefaultCaptionMode(locale) {
  return Object.hasOwn(CAPTION_LANGUAGE_NAMES, locale)
    ? /** @type {CaptionLanguage} */ (locale)
    : "en";
}

/** @param {string} value */
export function captionLength(value) {
  return Array.from(graphemes.segment(value)).length;
}

/** Limit visible characters without splitting emoji, combining marks, or Indic syllables.
 * @param {string} value
 * @param {number} [maxLength]
 */
export function truncateCaption(value, maxLength = MAX_CAPTION_LENGTH) {
  return Array.from(graphemes.segment(value.normalize("NFC")))
    .slice(0, maxLength)
    .map(({ segment }) => segment)
    .join("");
}

/** @param {{captionZh: string, captionEn: string}} slot @param {CaptionMode} mode */
export function getPresetCaption(slot, mode) {
  if (mode === "none") return "";
  if (mode === "zh") return slot.captionZh;
  if (mode === "en") return slot.captionEn;
  const translations = /** @type {Record<string, Record<string, string>>} */ (presetCaptions);
  const caption = translations[mode]?.[slot.captionEn];
  if (typeof caption !== "string") {
    throw new Error(`Missing ${mode} preset caption: ${slot.captionEn}`);
  }
  return caption;
}
