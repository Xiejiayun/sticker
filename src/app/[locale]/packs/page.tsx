import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { PacksGallery } from "@/components/packs/PacksGallery";
import { STYLE_PRESETS } from "@/config/styles";
import { CUSTOM_THEME_ID, THEME_PACKS } from "@/config/themes";
import { pickRouteMessages } from "@/i18n/route-messages";

const styleNames = Object.fromEntries(STYLE_PRESETS.map((style) => [style.id, style.nameEn]));
const themeNames = Object.fromEntries([
  ...THEME_PACKS.map((theme) => [theme.id, theme.nameEn]),
  [CUSTOM_THEME_ID, "Custom"],
]);

export default async function PacksPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const messages = pickRouteMessages(await getMessages(), "packs", locale);
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <PacksGallery styleNames={styleNames} themeNames={themeNames} />
    </NextIntlClientProvider>
  );
}
