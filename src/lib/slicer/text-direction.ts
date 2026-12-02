/** Canvas has no dir="auto"; use the first letter so punctuation/numbers do not flip captions. */
export function textDirection(text: string): "ltr" | "rtl" {
  const firstLetter = text.match(/\p{Letter}/u)?.[0] ?? "";
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(firstLetter) ? "rtl" : "ltr";
}
