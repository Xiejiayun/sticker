"use client";

import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { useCopy } from "@/i18n/useCopy";
import type { GridSize } from "@/db/schema";

interface GenerationProgressCardProps {
  variant: "look" | "pack";
  elapsedSec: number;
  gridSize?: GridSize;
  lookMode?: "style_grid_2x2" | "variant_grid_2x2" | "single_refine";
  lockedAnchorPreviewUrl?: string | null;
  styleName?: string;
}

export function GenerationProgressCard({
  variant,
  elapsedSec,
  gridSize = "3x3",
  lookMode = "style_grid_2x2",
  lockedAnchorPreviewUrl,
  styleName,
}: GenerationProgressCardProps) {
  const copy = useCopy();

  const stages =
    variant === "look"
      ? [
          {
            label: copy("Preparing subject & references"),
            doneAt: 3,
          },
          {
            label:
              lookMode === "single_refine"
                ? copy("Applying your targeted edits (1K)")
                : copy("Rendering 4 visual look candidates (1K)"),
            doneAt: 18,
          },
          {
            label: copy("Slicing candidates for review"),
            doneAt: 999,
          },
        ]
      : [
          {
            label: lockedAnchorPreviewUrl
              ? copy("Locking character anchor & references")
              : copy("Preparing references and HD prompt..."),
            doneAt: 5,
          },
          {
            label: copy("Generating your HD sticker sheet..."),
            doneAt: 32,
          },
          {
            label: copy("Refining details and saving full-resolution sheet..."),
            doneAt: 999,
          },
        ];

  const activeStageIndex = stages.findIndex((stage) => elapsedSec < stage.doneAt);
  const currentStage = activeStageIndex === -1 ? stages.length - 1 : activeStageIndex;
  const approxPercent =
    variant === "look"
      ? Math.min(92, Math.round(14 + (1 - Math.exp(-elapsedSec / 10)) * 78))
      : Math.min(94, Math.round(10 + (1 - Math.exp(-elapsedSec / 26)) * 84));

  const cellCount =
    variant === "look"
      ? lookMode === "single_refine"
        ? 1
        : 4
      : gridSize === "4x4"
        ? 16
        : 9;
  const gridColsClass =
    cellCount === 1
      ? "grid-cols-1"
      : cellCount === 4
        ? "grid-cols-2"
        : cellCount === 9
          ? "grid-cols-3"
          : "grid-cols-4";

  return (
    <section
      className="sticker-card bg-[#FFFDF7] p-5 sm:p-6 space-y-4"
      aria-live="polite"
      data-testid={variant === "look" ? "look-progress-card" : "pack-progress-card"}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4]">
            <Loader2 className="h-5 w-5 animate-spin text-[#E04848]" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-black text-[#1E1B2E]">
              {stages[currentStage]?.label}
            </h3>
            <p className="text-xs sm:text-sm font-medium text-[#645E78]">
              {variant === "look"
                ? copy("Usually takes 10–25s. You can review & tweak before spending full pack credits.")
                : copy("Keep this page open; the exporter will open automatically once finished.")}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1 text-xs font-black text-[#1E1B2E] tabular-nums">
            {copy("{value0}s", { value0: elapsedSec })}
          </span>
        </div>
      </div>

      {/* Smooth indeterminate-bounded progress bar */}
      <div className="h-2.5 w-full overflow-hidden rounded-full border border-[#1E1B2E]/20 bg-[#F4EFE6]">
        <div
          className="h-full rounded-full bg-gradient-to-r from-[#E04848] via-[#FB5607] to-[#FFB703] transition-all duration-700"
          style={{ width: `${approxPercent}%` }}
        />
      </div>

      {/* Live pipeline milestones + visual cell preview */}
      <div className="grid gap-4 sm:grid-cols-[1fr_auto] items-center">
        <ol className="space-y-2">
          {stages.map((stage, idx) => {
            const isDone = idx < currentStage;
            const isCurrent = idx === currentStage;
            return (
              <li
                key={stage.label}
                className={`flex items-center gap-2.5 text-xs font-bold ${
                  isDone
                    ? "text-[#0F766E]"
                    : isCurrent
                      ? "text-[#1E1B2E]"
                      : "text-[#645E78]/65"
                }`}
              >
                {isDone ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0F766E]" />
                ) : isCurrent ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#E04848]" />
                ) : (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#1E1B2E]/25 text-[10px]">
                    {idx + 1}
                  </span>
                )}
                <span>{stage.label}</span>
              </li>
            );
          })}
        </ol>

        <div className="flex items-center gap-3 justify-self-start sm:justify-self-end">
          {lockedAnchorPreviewUrl && variant === "pack" && (
            <div className="flex flex-col items-center gap-1">
              <div className="h-14 w-14 overflow-hidden rounded-xl border-2 border-[#0F766E] bg-white shadow-xs">
                <img
                  src={lockedAnchorPreviewUrl}
                  alt={copy("Locked character look")}
                  className="h-full w-full object-cover"
                />
              </div>
              {styleName && (
                <span className="max-w-[72px] truncate text-[10px] font-extrabold text-[#0F766E]">
                  {styleName}
                </span>
              )}
            </div>
          )}

          <div
            aria-hidden="true"
            className={`grid ${gridColsClass} gap-1 rounded-xl border border-[#1E1B2E]/15 bg-white p-1.5`}
          >
            {Array.from({ length: cellCount }).map((_, idx) => {
              const lit =
                idx <= Math.floor((approxPercent / 100) * cellCount);
              return (
                <div
                  key={idx}
                  className={`h-4 w-4 sm:h-5 sm:w-5 rounded-md border transition-colors ${
                    lit
                      ? "border-[#E04848]/40 bg-[#FFF3C4] animate-pulse"
                      : "border-[#1E1B2E]/10 bg-[#F4EFE6]"
                  }`}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0F766E]">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        <span>{copy("Auto-refund if generation fails or times out")}</span>
      </div>
    </section>
  );
}
