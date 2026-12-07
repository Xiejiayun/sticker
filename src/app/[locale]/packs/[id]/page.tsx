import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { PackExporter } from "@/components/exporter/PackExporter";
import { pickRouteMessages } from "@/i18n/route-messages";

export default async function PackDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const messages = pickRouteMessages(await getMessages(), "packView", locale);
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <PackExporter packId={id} />
    </NextIntlClientProvider>
  );
}
