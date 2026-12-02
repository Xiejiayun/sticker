"use client";
import { useCopy } from "@/i18n/useCopy";


import { useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Plus, Scissors } from "lucide-react";
import type { GridSize } from "@/db/schema";

export function GenerationComplete({ pack, locale, onStartNew }: {
  pack: { id: string; gridSize: GridSize; masterImageUrl: string | null };
  locale: string;
  onStartNew: () => void;
}) {
  const copy = useCopy();
  const isZh = locale === "zh";
  const count = pack.gridSize === "4x4" ? 16 : 9;
  const heading = useRef<HTMLHeadingElement>(null);
  const exportUrl = `/packs/view?id=${encodeURIComponent(pack.id)}`;

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14" data-testid="generation-complete">
      <div className="mb-7 flex items-center gap-2 text-sm font-extrabold text-[#178875]" role="status">
        <CheckCircle2 className="h-5 w-5" />
        {copy("Your sheet is ready · Next, slice & download")}
      </div>
      <div className="grid items-center gap-8 md:grid-cols-2 md:gap-12">
        <div className="sticker-card overflow-hidden bg-white p-3">
          {pack.masterImageUrl ? (
            <img src={pack.masterImageUrl} alt={copy("Your finished sticker sheet")} className="aspect-square w-full rounded-xl object-contain" />
          ) : (
            <div className="flex aspect-square items-center justify-center bg-[#FFF3C4] text-[#1E1B2E]">
              <Scissors className="h-16 w-16" />
            </div>
          )}
        </div>
        <div className="space-y-6">
          <span className="inline-flex rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1 text-xs font-extrabold">
            {pack.gridSize} · {copy("{value0} expressions", { value0: count })}
          </span>
          <h1 ref={heading} tabIndex={-1} className="text-3xl font-black leading-tight tracking-tight outline-none sm:text-4xl">
            {copy("Your expressions are ready to go.")}
          </h1>
          <p className="text-base leading-relaxed text-[#645E78]">
            {copy("Preview every expression from your finished sheet. Save individual PNGs or take the whole pack as a ZIP.")}
          </p>
          <Link href={exportUrl} className="sticker-btn flex items-center justify-center gap-3 bg-[#FF6B6B] px-6 py-4 text-base font-black text-white" data-testid="open-exporter">
            <Scissors className="h-5 w-5" />
            {copy("Slice & Download")}
            <ArrowRight className="h-5 w-5" />
          </Link>
          <p className="text-center text-xs font-medium text-[#645E78]">
            {copy("Slicing and downloads are free. Your sheet is saved in My Packs.")}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3 border-t border-[#1E1B2E]/15 pt-5 text-sm font-bold">
            <Link href="/packs" className="hover:text-[#EE5253]">{copy("My Packs")}</Link>
            <button type="button" onClick={onStartNew} className="inline-flex cursor-pointer items-center gap-1.5 text-[#645E78] hover:text-[#EE5253]">
              <Plus className="h-4 w-4" />{copy("Create another pack")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
