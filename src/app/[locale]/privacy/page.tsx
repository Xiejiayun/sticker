import { createCopy } from "@/i18n/copy";
import { getMessages } from "next-intl/server";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { setRequestLocale } from "next-intl/server";
import { ArrowLeft, Mail, ShieldCheck } from "lucide-react";
import { BRAND } from "@/config/brand";

export default async function PrivacyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const copy = createCopy(await getMessages());
  const isZh = locale === "zh";

  const sections = [
{ title: copy("1. How Your Reference Photos Are Used"), body: copy("Reference photos of yourself, loved ones, or pets are stored in private object storage and used strictly to generate your requested sticker sheet. We never publish your uploads or use your photos to train public AI models.") },
{ title: copy("2. Local Browser Slicing & Export"), body: copy("Grid slicing, optional background removal, die-cut borders, and PNG/ZIP packaging run locally inside your browser Canvas—no extra image copies are sent to third-party slicing servers.") },
{ title: copy("3. Deletion & Data Retention"), body: copy("You can delete any completed sticker pack from My Packs at any time. Cloud storage cleanup (generated sheet, store companion assets, and reference photos used exclusively by that pack) runs before the database record is removed, so failed cleanups can be retried; reference photos shared across multiple packs remain available until all referencing packs are deleted. You may also email {value0} from your registered address to purge uncommitted uploads or your account.", { value0: BRAND.contactEmail }) },
{ title: copy("4. Cookies & Payment Security"), body: copy("We only use essential authentication session cookies and your language preference cookie (NEXT_LOCALE). All payments are processed securely via Stripe Checkout; we never store raw card details.") },
{ title: copy("5. Google Sign-In & Bot Protection"), body: copy("Authentication is provided via Google OAuth. When bot protection is enabled, initiating Google sign-in loads Cloudflare Turnstile. Neither service receives your reference photos.") }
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
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#0F766E]/30 bg-[#E8FAF8] px-3 py-1 text-xs font-extrabold text-[#0F766E]">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{copy("Privacy & Data Protection")}</span>
          </span>
          <h1 className="font-display text-3xl font-bold text-[#1E1B2E]">
            {copy("Privacy Policy")}
          </h1>
          <p className="text-xs font-semibold text-[#645E78]">
            {copy("Last updated: November 23, 2026")}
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
              {copy("6. Contact Us")}
            </h2>
            <p className="text-sm leading-relaxed text-[#645E78]">
              {copy("If you have questions about this privacy policy, data deletion, or account support, email us at ")}{" "}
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
