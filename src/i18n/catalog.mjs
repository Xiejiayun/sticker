import { defaultLocale, isAppLocale } from "./locales.ts";

/** Load only registered catalogs, including when a locale comes from an API query. */
export async function loadMessages(locale) {
  const resolved = typeof locale === "string" && isAppLocale(locale) ? locale : defaultLocale;
  return (await import(`../messages/${resolved}.json`, { with: { type: "json" } })).default;
}
