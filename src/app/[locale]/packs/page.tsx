import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { PacksGallery } from "@/components/packs/PacksGallery";
import { pickRouteMessages } from "@/i18n/route-messages";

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
      <PacksGallery />
    </NextIntlClientProvider>
  );
}
