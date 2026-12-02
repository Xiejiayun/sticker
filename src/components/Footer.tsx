"use client";
import { useCopy } from "@/i18n/useCopy";


import Link from "next/link";
import { useTranslations } from "next-intl";
import { Mail, ShieldCheck } from "lucide-react";
import { BRAND } from "@/config/brand";

export function Footer() {
  const copy = useCopy();
  const brand = useTranslations("brand");

  return (
    <footer className="mt-16 border-t-2 border-[#1E1B2E] bg-[#FFFDF7]">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <Link href="/" className="inline-flex items-center gap-2 font-extrabold tracking-tight">
              <img src="/brand-icon.svg" alt="" width={28} height={28} className="h-7 w-7 shrink-0" />
              <span className="font-display text-lg font-bold text-[#1E1B2E]">
                {brand("name")}
              </span>
            </Link>
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[#0F766E]">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>
                {copy("🔒 Photos are only used for your generation—never public or used for model training")}
              </span>
            </p>
            <p className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#645E78]">
              <Mail className="h-3.5 w-3.5 shrink-0 text-[#1E1B2E]" />
              <span>{copy("Contact:")}</span>
              <a
                href={`mailto:${BRAND.contactEmail}`}
                className="font-bold text-[#1E1B2E] underline decoration-[#1E1B2E]/30 underline-offset-2 transition-colors hover:text-[#E04848] hover:decoration-[#E04848]"
              >
                {BRAND.contactEmail}
              </a>
            </p>
          </div>

          <nav
            aria-label={copy("Footer")}
            className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-bold text-[#645E78]"
          >
            <Link href="/studio" className="hover:text-[#1E1B2E]">
              {copy("Studio")}
            </Link>
            <Link href="/packs" className="hover:text-[#1E1B2E]">
              {copy("My Packs")}
            </Link>
            <Link href="/pricing" className="hover:text-[#1E1B2E]">
              {copy("Pricing")}
            </Link>
            <Link href="/privacy" className="hover:text-[#1E1B2E]">
              {copy("Privacy Policy")}
            </Link>
            <Link href="/terms" className="hover:text-[#1E1B2E]">
              {copy("Terms of Service")}
            </Link>
          </nav>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-[#1E1B2E]/10 pt-4 text-[11px] font-medium text-[#645E78]">
          <span>
            © {new Date().getFullYear()} {BRAND.name} ({BRAND.nameZh}).{" "}
            {copy("All rights reserved.")}
          </span>
          <span>
            {copy("Client-side lossless slicing · Auto credit refund on failure")}
          </span>
        </div>
      </div>
    </footer>
  );
}
