import config from "./locales.json" with { type: "json" };

export type AppLocale = keyof typeof config.languages;
export const supportedLocales = Object.keys(config.languages) as AppLocale[];
export const defaultLocale = config.defaultLocale as AppLocale;

export function isAppLocale(value: string): value is AppLocale {
  return Object.hasOwn(config.languages, value);
}

export function getLocaleLabel(locale: string): string {
  return config.languages[isAppLocale(locale) ? locale : defaultLocale].name;
}

export function getLocaleDirection(locale: string): "ltr" | "rtl" {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Regional browser preferences resolve to the supported language/script. */
export function matchLocale(value: string): AppLocale | undefined {
  let language: Intl.Locale;
  try {
    language = new Intl.Locale(value.trim());
  } catch {
    return undefined;
  }
  if (language.language === "zh") {
    // Explicit script wins over region (for example zh-Hans-HK).
    return language.maximize().script === "Hant" ? "zh-TW" : "zh";
  }
  return isAppLocale(language.language) ? language.language : undefined;
}

/** Shared by Next middleware and the static Worker so navigation cannot change language. */
export function preferredLocale(request: Request): AppLocale {
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)NEXT_LOCALE=([^;]*)(?:;|$)/)?.[1];
  if (cookie && isAppLocale(cookie)) return cookie;

  const languages = (request.headers.get("accept-language") ?? "").split(",")
    .map((part, index) => {
      const [language, ...parameters] = part.trim().split(";");
      const quality = parameters.find((value) => /^\s*q=/i.test(value));
      const weight = quality ? Number(quality.trim().slice(2)) : 1;
      return { locale: matchLocale(language), weight, index };
    })
    .filter(({ locale, weight }) => locale && Number.isFinite(weight) && weight > 0 && weight <= 1)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  return languages[0]?.locale ?? defaultLocale;
}

/** Only registered locale prefixes are removed; arbitrary path segments are untouched. */
export function extractLocalePrefix(pathname: string): { locale: AppLocale; pathname: string } | undefined {
  const match = pathname.match(/^\/([^/]+)(\/.*)?$/);
  if (!match) return undefined;
  const locale = supportedLocales.find((value) => value.toLowerCase() === match[1].toLowerCase());
  return locale ? { locale, pathname: match[2] || "/" } : undefined;
}
