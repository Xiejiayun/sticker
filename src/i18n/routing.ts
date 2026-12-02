import { defineRouting } from "next-intl/routing";
import { defaultLocale, supportedLocales } from "./locales";

export const routing = defineRouting({
  locales: supportedLocales,
  defaultLocale,
  localePrefix: "never",
  localeDetection: true,
  localeCookie: { maxAge: 31536000, sameSite: "lax" },
});

export type { AppLocale } from "./locales";
