import { createCopy } from "@/i18n/copy";
import { getMessages } from "next-intl/server";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { setRequestLocale } from "next-intl/server";
import { ArrowLeft, FileText, Mail } from "lucide-react";
import { BRAND } from "@/config/brand";

export default async function TermsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const copy = createCopy(await getMessages());
  const isZh = locale === "zh";

  const sections = [
{ title: copy("1. Service & Output Specifications"), body: copy("StickerJam provides AI custom sticker sheet generation and client-side slicing tools. Standard generation outputs a high-resolution 1:1 master sheet sliced into individual stickers. Generative artwork varies naturally by model output.") },
{ title: copy("2. Credits, Expiration & Auto-Refunds"), body: copy("Purchased credit packs never expire. Credits are held when generation starts (10 credits for 3×3, 15 credits for 4×4). If a generation fails or times out due to upstream provider errors, held credits are automatically refunded in full to your wallet.") },
{ title: copy("3. Content Ownership & Acceptable Use"), body: copy("You may use sticker packs generated with paid credits for personal messaging, creator channels, and compliant commercial projects. You confirm that you own or have permission to use all uploaded reference photos and will not submit unlawful or infringing content.") },
{ title: copy("4. Billing Support"), body: copy("If you encounter duplicate charges or checkout issues for unused credit packs, email {value0} with your order ID for prompt resolution.", { value0: BRAND.contactEmail }) }
];

  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 space-y-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#645E78] hover:text-[#1E1B2E]"
      >
        <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
        <span>{copy("Back to Home")}</span>
      </Link>

      <div className="sticker-card p-7 sm:p-9 space-y-6">
        <div className="space-y-2 border-b border-[#1E1B2E]/10 pb-5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#1E1B2E]/20 bg-[#FFF3C4] px-3 py-1 text-xs font-extrabold text-[#1E1B2E]">
            <FileText className="h-3.5 w-3.5" />
            <span>{copy("Terms & Credit Policy")}</span>
          </span>
          <h1 className="font-display text-3xl font-bold text-[#1E1B2E]">
            {copy("Terms of Service")}
          </h1>
          <p className="text-xs font-semibold text-[#645E78]">
            {copy("Last updated: November 22, 2026")}
          </p>
        </div>

        <div className="space-y-5">
          {sections.map((item) => (
            <section key={item.title} className="space-y-1.5">
              <h2 className="text-base font-black text-[#1E1B2E]">{item.title}</h2>
              <p className="text-sm leading-relaxed text-[#645E78]">{item.body}</p>
            </section>
          ))}

          <section className="space-y-1.5 border-t border-[#1E1B2E]/10 pt-5">
            <h2 className="text-base font-black text-[#1E1B2E]">
              {copy("5. Contact Us")}
            </h2>
            <p className="text-sm leading-relaxed text-[#645E78]">
              {copy("For product feedback, billing inquiries, or partnerships, reach us at ")}{" "}
              <a
                href={`mailto:${BRAND.contactEmail}`}
                className="inline-flex items-center gap-1 font-bold text-[#1E1B2E] underline decoration-[#1E1B2E]/30 underline-offset-2 hover:text-[#E04848] hover:decoration-[#E04848]"
              >
                <Mail className="h-3.5 w-3.5 shrink-0" />
                <span>{BRAND.contactEmail}</span>
              </a>
              {copy(".")}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
