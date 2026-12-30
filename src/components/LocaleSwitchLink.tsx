"use client";

import { Globe } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { extractLocalePrefix, getLocaleDirection, getLocaleLabel, isAppLocale, supportedLocales } from "@/i18n/locales";

export function LocaleSelector({ disabled }: { disabled: boolean }) {
  const locale = useLocale();
  const t = useTranslations("nav");

  function handleSwitch(value: string) {
    if (!isAppLocale(value) || value === locale) return;
    document.cookie = `NEXT_LOCALE=${value}; path=/; max-age=31536000; samesite=lax`;
    const url = new URL(window.location.href);
    // A copied locale-prefixed URL must not override this new preference on reload.
    const prefix = extractLocalePrefix(url.pathname);
    if (prefix) {
      url.pathname = prefix.pathname;
      window.location.assign(url.href);
    } else {
      // Assigning an unchanged URL with a hash can be a same-document navigation.
      window.location.reload();
    }
  }

  return (
    <label className="relative flex shrink-0 items-center" title={`${t("language")}: ${getLocaleLabel(locale)}`}>
      <Globe aria-hidden="true" className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-[#1E1B2E]" />
      <select
        aria-label={t("language")}
        autoComplete="off"
        disabled={disabled}
        value={locale}
        onChange={(event) => handleSwitch(event.target.value)}
        className="h-9 w-9 cursor-pointer appearance-none rounded-full border-2 border-[#1E1B2E] bg-white ps-8 pe-2 text-xs font-bold text-transparent enabled:hover:bg-[#FFF3C4] disabled:cursor-wait disabled:opacity-60 sm:w-36 sm:text-[#1E1B2E]"
      >
        {supportedLocales.map((value) => (
          <option key={value} value={value} lang={value} dir={getLocaleDirection(value)} className="text-[#1E1B2E]">
            {getLocaleLabel(value)}
          </option>
        ))}
      </select>
    </label>
  );
}
