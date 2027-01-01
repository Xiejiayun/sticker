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
    <label className="relative flex shrink-0 items-center justify-center" title={`${t("language")}: ${getLocaleLabel(locale)}`}>
      <Globe aria-hidden="true" className="pointer-events-none absolute size-[16px] text-[#1E1B2E] @xs:size-3.5 @min-[40rem]:start-2.5" />
      <select
        aria-label={t("language")}
        autoComplete="off"
        disabled={disabled}
        value={locale}
        onChange={(event) => handleSwitch(event.target.value)}
        className="size-[36px] cursor-pointer appearance-none rounded-full border-2 border-[#1E1B2E] bg-white text-xs font-bold text-transparent enabled:hover:bg-[#FFF3C4] disabled:cursor-wait disabled:opacity-60 @xs:size-9 @min-[40rem]:w-36 @min-[40rem]:ps-8 @min-[40rem]:pe-2 @min-[40rem]:text-[#1E1B2E]"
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
