"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { NavigationLink as Link } from "@/components/NavigationLink";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Coins,
  Eye,
  History,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Wand2,
} from "lucide-react";
import { useCopy } from "@/i18n/useCopy";
import {
  STYLE_PRESETS,
  getStylePresetById,
  type StylePreset,
} from "@/config/styles";
import {
  LOOK_QUICK_TWEAK_IDS,
  LOOK_QUICK_TWEAKS,
  LOOK_VARIANT_RECIPES,
  pickDefaultCompareStyleIds,
} from "@/lib/prompt/look-builder";
import type { LookExploreMode } from "@/lib/ai/types";
import type { SavedLook, SavedLookComparison, SavedLookRefinement } from "@/lib/studio-draft";
import { GenerationProgressCard } from "./GenerationProgressCard";

export interface LookCandidateItem {
  cellIndex: number;
  previewUrl: string;
  blob: Blob;
  mimeType: "image/webp" | "image/png" | "image/jpeg";
  styleId: string;
  label: string;
  hint?: string;
}

export interface LookHistoryEntry extends SavedLook {
  // Runtime only. Undefined candidates need loading, null means the read failed.
  initialUrl?: string;
  candidates?: LookCandidateItem[] | null;
}

export interface LockedCharacterAnchor {
  url: string;
  previewUrl: string;
  mimeType: string;
  styleId: string;
  sourceLookId?: string;
}

interface CharacterLookbookPanelProps {
  isAuthenticated: boolean;
  balance: number | null;
  lookExploreCost: number;
  styleId: string;
  recommendedStyleIds: readonly string[];
  orderedStyles: readonly StylePreset[];
  userPrompt: string;
  hasReferences: boolean;
  anyUploading: boolean;
  lockedAnchor: LockedCharacterAnchor | null;
  rebateLookId: string | null;
  rebateAmount: number;
  history: LookHistoryEntry[];
  comparison?: SavedLookComparison;
  onComparisonChange: (comparison: SavedLookComparison) => void;
  activeLookIndex: number;
  refinement?: SavedLookRefinement;
  onRefinementChange: (edit: SavedLookRefinement) => void;
  onSelectHistoryIndex: (index: number) => void;
  onSelectCandidate: (cellIndex: number) => void;
  onStyleChange: (styleId: string) => void;
  onGenerateLook: (params: {
    mode: LookExploreMode;
    styleId: string;
    candidateStyleIds?: string[];
    baseCandidate?: LookCandidateItem;
    quickTweaks?: string[];
    tweakInstruction?: string;
  }) => Promise<void>;
  onLockCandidate: (candidate: LookCandidateItem, sourceLook: LookHistoryEntry) => Promise<void>;
  onUnlockAnchor: () => void;
  onProceedToStep2: () => void;
  onSkipToStep2: () => void;
  exploring: boolean;
  exploringMode: LookExploreMode;
  locking: boolean;
  lookError: string | null;
  previewRecovery: { unconfirmed: boolean; retry: () => void; dismiss: () => void } | null;
}

const LookElapsedLabel = memo(function LookElapsedLabel({ active }: { active: boolean }) {
  const copy = useCopy();
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    if (!active) {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [active]);
  return <>{copy("Generating ({value0}s)...", { value0: elapsedSec })}</>;
});

const LookProgressCardWithTimer = memo(function LookProgressCardWithTimer({
  lookMode,
}: {
  lookMode: LookExploreMode;
}) {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <GenerationProgressCard
      variant="look"
      elapsedSec={elapsedSec}
      lookMode={lookMode}
    />
  );
});

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timeout = window.setTimeout(() => {
      img.removeAttribute("src");
      reject(new Error("Look preview timed out"));
    }, 30_000);
    img.onload = () => {
      clearTimeout(timeout);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("Failed to load look preview image"));
    };
    img.src = src;
  });
}

/**
 * Losslessly slices a 2x2 look sheet (or converts a 1x1 single refined look)
 * into square candidate preview cards + uploadable raster Blobs on the client.
 */
export async function sliceLookSheetToCells(params: {
  sheetImageUrl: string;
  mode: LookExploreMode;
  styleId: string;
  candidateStyleIds: string[];
  copy: (text: string) => string;
}): Promise<LookCandidateItem[]> {
  const img = await loadImageElement(params.sheetImageUrl);
  const naturalW = img.naturalWidth || 1024;
  const naturalH = img.naturalHeight || 1024;

  const isSingle = params.mode === "single_refine";
  const dims = isSingle ? 1 : 2;
  const cellW = naturalW / dims;
  const cellH = naturalH / dims;
  const outSize = isSingle ? Math.min(1024, Math.max(512, naturalW)) : 512;

  const results: Omit<LookCandidateItem, "previewUrl">[] = [];
  for (let idx = 0; idx < dims * dims; idx++) {
    const row = Math.floor(idx / dims);
    const col = idx % dims;
    const canvas = document.createElement("canvas");
    canvas.width = outSize;
    canvas.height = outSize;
    let blob: Blob | null = null;
    let mimeType: "image/webp" | "image/png" | "image/jpeg" = "image/webp";
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable");

      ctx.drawImage(
        img,
        col * cellW,
        row * cellH,
        cellW,
        cellH,
        0,
        0,
        outSize,
        outSize
      );

      blob = await canvasToBlob(canvas, "image/webp", 0.9);
      if (!blob || blob.type !== "image/webp") {
        blob = await canvasToBlob(canvas, "image/png", 1.0);
        mimeType = "image/png";
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
    if (!blob) throw new Error("Failed to extract look preview cell");

    const cellStyleId =
      params.mode === "style_grid_2x2"
        ? params.candidateStyleIds[idx] ?? params.styleId
        : params.styleId;
    const stylePreset = getStylePresetById(cellStyleId);
    const recipe = LOOK_VARIANT_RECIPES[idx];

    const label =
      params.mode === "style_grid_2x2"
        ? stylePreset
          ? params.copy(stylePreset.nameEn)
          : cellStyleId
        : params.mode === "variant_grid_2x2"
          ? recipe
            ? params.copy(recipe.labelEn)
            : `#${idx + 1}`
          : params.copy("Refined Look");

    const hint =
      params.mode === "variant_grid_2x2" && recipe
        ? params.copy(recipe.hintEn)
        : stylePreset
          ? params.copy(stylePreset.taglineEn)
          : undefined;

    results.push({
      cellIndex: idx,
      blob,
      mimeType,
      styleId: cellStyleId,
      label,
      hint,
    });
  }

  // Do not allocate object URLs until every cell was extracted successfully.
  return results.map((item) => ({ ...item, previewUrl: URL.createObjectURL(item.blob) }));
}

const previewActionClass = "sticker-btn max-w-full px-5 text-center text-xs font-black [overflow-wrap:anywhere] @max-[18rem]:w-full @max-[18rem]:rounded-[16px]! @max-[18rem]:px-[6px] [&_svg]:me-[6px] [&_svg]:inline-block [&_svg]:size-4";

export function CharacterLookbookPanel({
  isAuthenticated,
  balance,
  lookExploreCost,
  styleId,
  recommendedStyleIds,
  orderedStyles,
  userPrompt,
  hasReferences,
  anyUploading,
  lockedAnchor,
  rebateLookId,
  rebateAmount,
  history,
  comparison,
  onComparisonChange,
  activeLookIndex,
  refinement,
  onRefinementChange,
  onSelectHistoryIndex,
  onSelectCandidate,
  onStyleChange,
  onGenerateLook,
  onLockCandidate,
  onUnlockAnchor,
  onProceedToStep2,
  onSkipToStep2,
  exploring,
  exploringMode,
  locking,
  lookError,
  previewRecovery,
}: CharacterLookbookPanelProps) {
  const copy = useCopy();
  const lookErrorRef = useRef<HTMLDivElement>(null);
  const previewFailed = Boolean(previewRecovery && !exploring);

  useEffect(() => {
    if ((lookError || previewFailed) && document.activeElement === document.body) lookErrorRef.current?.focus();
  }, [lookError, previewFailed]);

  const exploreTab = comparison?.mode ?? "style_grid_2x2";
  // Recommendations follow the primary style only until the author edits the list.
  const compareStyleIds = useMemo(
    () => comparison?.styleIds ?? pickDefaultCompareStyleIds(styleId, recommendedStyleIds),
    [comparison?.styleIds, styleId, recommendedStyleIds]
  );
  const showComparePicker = comparison?.pickerOpen ?? false;
  const showRefinePanel = refinement?.expanded ?? false;
  const selectedTweaks = refinement?.quickTweaks.filter((id) => LOOK_QUICK_TWEAK_IDS.includes(id)) ?? [];
  const tweakInstruction = refinement?.tweakInstruction ?? "";
  const showExplorerControls = Boolean(comparison?.editing || (lockedAnchor && showRefinePanel));

  const activeEntry = history[activeLookIndex] ?? null;
  const activeCandidates = activeEntry?.candidates ?? [];
  const selectedCandidate =
    activeCandidates.find((c) => c.cellIndex === activeEntry?.selectedCellIndex) ??
    activeCandidates[0] ??
    null;

  const activeStyle = useMemo(
    () => getStylePresetById(styleId) ?? STYLE_PRESETS[0],
    [styleId]
  );

  const incompleteComparison = exploreTab === "style_grid_2x2" && compareStyleIds.length !== 4;
  const canRunLook = Boolean(userPrompt.trim() || hasReferences) && !incompleteComparison;
  const insufficientLookCredits =
    isAuthenticated && balance !== null && balance < lookExploreCost;
  const hasCandidates = Boolean(activeEntry && activeCandidates.length > 0);
  const showGeneratorCard =
    !exploring &&
    !previewRecovery &&
    (showExplorerControls || (!lockedAnchor && !hasCandidates));

  function toggleCompareStyle(targetStyleId: string) {
    const styleIds = compareStyleIds.includes(targetStyleId)
      ? compareStyleIds.filter((id) => id !== targetStyleId)
      : [...compareStyleIds.slice(0, 3), targetStyleId];
    if (styleIds.length) onComparisonChange({ ...comparison, styleIds });
  }

  function changeRefinement(changes: Partial<Pick<SavedLookRefinement, "expanded" | "quickTweaks" | "tweakInstruction">>) {
    if (!activeEntry || !selectedCandidate) return;
    onRefinementChange({
      lookId: activeEntry.lookId,
      cellIndex: selectedCandidate.cellIndex,
      expanded: showRefinePanel,
      quickTweaks: selectedTweaks,
      tweakInstruction,
      ...changes,
    });
  }

  function toggleQuickTweak(id: string) {
    if (selectedTweaks.includes(id)) {
      changeRefinement({ quickTweaks: selectedTweaks.filter((item) => item !== id) });
    } else if (selectedTweaks.length < 6) {
      changeRefinement({ quickTweaks: [...selectedTweaks, id] });
    }
  }

  async function handleRunExplore() {
    if (!canRunLook) return;
    await onGenerateLook({
      mode: exploreTab,
      styleId,
      ...(exploreTab === "style_grid_2x2"
        ? { candidateStyleIds: compareStyleIds }
        : {}),
    });
  }

  async function handleRunRefine() {
    if (
      !selectedCandidate ||
      exploring ||
      insufficientLookCredits ||
      (selectedTweaks.length === 0 && !tweakInstruction.trim())
    ) {
      return;
    }
    await onGenerateLook({
      mode: "single_refine",
      styleId: selectedCandidate.styleId,
      baseCandidate: selectedCandidate,
      quickTweaks: selectedTweaks,
      tweakInstruction: tweakInstruction.trim(),
    });
  }

  return (
    <section
      className="sticker-card @container space-y-5 bg-gradient-to-b from-[#FFFDF7] to-[#FFF9EC] p-[8px] @min-[18rem]:p-4 @min-[30rem]:p-6"
      data-testid="character-lookbook-panel"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#B8F2E6] text-xs font-black">
              2
            </span>
            <h2 className="text-base font-black text-[#1E1B2E] @min-[16rem]:text-lg">
              {copy("Character Lookbook — Preview & Lock First")}
            </h2>
            <span className="rounded-full border border-[#0F766E]/40 bg-[#E8FAF8] px-2.5 py-0.5 text-[11px] font-extrabold text-[#0F766E]">
              {copy("{value0} cr · Auto-rebated on pack", { value0: lookExploreCost })}
            </span>
          </div>
          <p className="text-xs font-medium text-[#645E78]">
            {copy("See how your character actually looks before spending full pack credits. Your first look cost is automatically deducted from the full pack.")}
          </p>
        </div>

        {!lockedAnchor && (
          <button
            type="button"
            onClick={onSkipToStep2}
            data-testid="skip-lookbook-btn"
            className="rounded-full border border-[#1E1B2E]/25 bg-white px-3.5 py-1.5 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] transition-colors cursor-pointer @max-[18rem]:rounded-[16px] @max-[18rem]:px-[8px]"
          >
            <span>{copy("Skip Lookbook · Direct Generate")}</span>
            <ArrowRight className="ms-[6px] inline-block size-3.5 rtl:-scale-x-100" />
          </button>
        )}
      </div>

      {/* Already Locked Anchor Banner */}
      {lockedAnchor && (
        <div
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-[#0F766E] bg-[#E8FAF8] p-4 sm:p-5 shadow-[3px_3px_0px_#0F766E]"
          data-testid="locked-anchor-summary"
        >
          <div className="flex items-center gap-4 min-w-0">
            <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border-2 border-[#1E1B2E] bg-white shadow-[2px_2px_0px_#1E1B2E]">
              <img
                src={lockedAnchor.previewUrl}
                alt={copy("Locked character look")}
                className="h-full w-full object-cover"
              />
              <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#0F766E] text-white">
                <Check className="h-3.5 w-3.5" />
              </span>
            </div>
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-black text-[#0F766E]">
                  {copy("Character Look Locked")}
                </span>
                <span className="rounded-full border border-[#1E1B2E]/20 bg-white px-2.5 py-0.5 text-[11px] font-extrabold text-[#1E1B2E]">
                  {copy(
                    getStylePresetById(lockedAnchor.styleId)?.nameEn ??
                      activeStyle.nameEn
                  )}
                </span>
                {rebateLookId && rebateAmount > 0 && (
                  <span className="rounded-full bg-[#FFF3C4] border border-[#1E1B2E]/25 px-2.5 py-0.5 text-[11px] font-black text-[#1E1B2E]">
                    {copy("-{value0} cr rebate ready", { value0: rebateAmount })}
                  </span>
                )}
              </div>
              <p className="text-xs font-medium text-[#0F766E]/90">
                {copy("This exact look will anchor all expressions in your sticker pack for maximum consistency.")}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-expanded={showExplorerControls}
              onClick={() => {
                if (showExplorerControls && showRefinePanel) changeRefinement({ expanded: false });
                onComparisonChange({ ...comparison, editing: !showExplorerControls });
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#0F766E]/35 bg-white px-3.5 py-2 text-xs font-extrabold text-[#0F766E] hover:border-[#0F766E] hover:bg-[#FFFDF7] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>
                {showExplorerControls
                  ? copy("Done")
                  : copy("Try Another Look")}
              </span>
            </button>
            <button
              type="button"
              onClick={onUnlockAnchor}
              className="rounded-full border border-[#1E1B2E]/25 bg-white px-3 py-2 text-xs font-bold text-[#645E78] hover:border-[#E04848] hover:text-[#E04848] cursor-pointer"
            >
              {copy("Clear Lock")}
            </button>
            <button
              type="button"
              onClick={onProceedToStep2}
              data-testid="lookbook-continue-btn"
              className="sticker-btn inline-flex items-center gap-1.5 bg-[#0F766E] px-5 py-2.5 text-xs sm:text-sm font-black text-white cursor-pointer"
            >
              <span>{copy("Next: Direct Expressions")}</span>
              <ArrowRight className="h-4 w-4 rtl:-scale-x-100" />
            </button>
          </div>
        </div>
      )}

      {/* Compact Re-Explore Bar when candidates exist and generator is collapsed */}
      {!lockedAnchor && hasCandidates && !showGeneratorCard && !exploring && !previewRecovery && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E1B2E]/15 bg-white px-4 py-2.5">
          <span className="text-xs font-bold text-[#645E78]">
            {copy("Want to compare other art styles or roll a fresh batch?")}
          </span>
          <button
            type="button"
            onClick={() => onComparisonChange({ ...comparison, editing: true })}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#1E1B2E]/25 bg-[#FFFDF7] px-3 py-1 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{copy("Try Another Look")}</span>
          </button>
        </div>
      )}

      {/* Mode Switcher + Trigger Controls (focused: hidden once locked or reviewing unless toggled open) */}
      {showGeneratorCard && (
      <div className="space-y-4 rounded-2xl border-2 border-[#1E1B2E]/15 bg-white p-[8px] [overflow-wrap:anywhere] @min-[18rem]:p-4">
        <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-2">
          <button
            type="button"
            onClick={() => onComparisonChange({ ...comparison, mode: "style_grid_2x2" })}
            aria-pressed={exploreTab === "style_grid_2x2"}
            data-testid="look-mode-style-compare"
            className={`sticker-panel p-[8px] text-start transition-all cursor-pointer @min-[18rem]:p-3.5 ${
              exploreTab === "style_grid_2x2"
                ? "sticker-panel-active bg-[#FFF3C4]/65"
                : "bg-[#FFFDF7] hover:bg-white"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-black text-[#1E1B2E]">
                {copy("4-Style Compare (2×2)")}
              </span>
              <span className="rounded-full bg-[#1E1B2E] px-2 py-0.5 text-[10px] font-black text-white">
                {copy("4 looks / 1 run")}
              </span>
            </div>
            <p className="mt-1 text-[11px] font-medium text-[#645E78]">
              {copy("Not sure which art style fits best? Preview your character in 4 styles side by side.")}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onComparisonChange({ ...comparison, mode: "variant_grid_2x2" })}
            aria-pressed={exploreTab === "variant_grid_2x2"}
            data-testid="look-mode-variant-takes"
            className={`sticker-panel p-[8px] text-start transition-all cursor-pointer @min-[18rem]:p-3.5 ${
              exploreTab === "variant_grid_2x2"
                ? "sticker-panel-active bg-[#FFF3C4]/65"
                : "bg-[#FFFDF7] hover:bg-white"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-black text-[#1E1B2E]">
                {copy("4 Design Takes (2×2)")}
              </span>
              <span className="rounded-full bg-[#0F766E] px-2 py-0.5 text-[10px] font-black text-white">
                {copy(activeStyle.nameEn)}
              </span>
            </div>
            <p className="mt-1 text-[11px] font-medium text-[#645E78]">
              {copy("Already love this style? Compare 4 proportion & likeness variations and lock the best face.")}
            </p>
          </button>
        </div>

        {/* 4-Style Compare Pills */}
        {exploreTab === "style_grid_2x2" && (
          <div className="space-y-2 rounded-xl border border-[#1E1B2E]/12 bg-[#FAF8F3] p-[8px] @min-[18rem]:p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-[#1E1B2E]">
                {copy("Comparing 4 styles ({value0}/4):", { value0: compareStyleIds.length })}
              </span>
              <button
                type="button"
                onClick={() => onComparisonChange({ ...comparison, pickerOpen: !showComparePicker })}
                aria-expanded={showComparePicker}
                className="inline-flex items-center gap-[4px] rounded-full border border-[#1E1B2E]/25 bg-white px-[10px] py-0.5 text-[11px] font-extrabold text-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
              >
                <SlidersHorizontal className="size-[12px] shrink-0" />
                <span>{showComparePicker ? copy("Done") : copy("Customize 4 Styles")}</span>
              </button>
            </div>

            <ol className="flex flex-wrap gap-1.5">
              {compareStyleIds.map((sid, i) => {
                const preset = getStylePresetById(sid);
                if (!preset) return null;
                return (
                  <li
                    key={sid}
                    className="inline-flex items-center gap-[4px] rounded-full border border-[#1E1B2E]/25 bg-white px-[10px] py-1 text-[11px] font-extrabold text-[#1E1B2E]"
                  >
                    <span className="text-[10px] text-[#645E78]">#{i + 1}</span>
                    <span>{preset.badgeEmoji}</span>
                    <span>{copy(preset.nameEn)}</span>
                  </li>
                );
              })}
            </ol>

            {incompleteComparison && (
              <p id="look-compare-help" role="status" className="text-xs font-bold text-[#92400E]">
                {copy("Select 4 styles to start the preview.")}
              </p>
            )}

            {showComparePicker && (
              <div className="flex flex-wrap gap-1.5 pt-2 border-t border-[#1E1B2E]/10">
                {orderedStyles.map((preset) => {
                  const chosen = compareStyleIds.includes(preset.id);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => toggleCompareStyle(preset.id)}
                      className={`rounded-full px-[10px] py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                        chosen
                          ? "border-2 border-[#1E1B2E] bg-[#FFF3C4] text-[#1E1B2E]"
                          : "border border-[#1E1B2E]/15 bg-white text-[#645E78] hover:border-[#1E1B2E]"
                      }`}
                    >
                      {preset.badgeEmoji} {copy(preset.nameEn)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] font-semibold text-[#645E78]">
            {rebateLookId
              ? copy("Rebate already earned (-{value0} cr on your next pack). Additional looks cost {value1} cr.", {
                  value0: rebateAmount,
                  value1: lookExploreCost,
                })
              : copy("Your first look preview ({value0} cr) is 100% rebated when you generate your sticker pack.", {
                  value0: lookExploreCost,
                })}
          </div>

          {!isAuthenticated ? (
            <Link
              href="/auth"
              className={`${previewActionClass} bg-[#E04848] py-2 text-white`}
            >
              <Eye />
              <span>{copy("Sign In to Preview Look")}</span>
            </Link>
          ) : insufficientLookCredits ? (
            <button
              type="button"
              disabled
              className={`${previewActionClass} bg-[#FFF3C4] py-2 text-[#1E1B2E] opacity-75 cursor-not-allowed`}
            >
              <Coins className="text-[#FB5607]" />
              <span>
                {copy("Insufficient credits (needs {value0}).", {
                  value0: lookExploreCost,
                })}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunExplore}
              disabled={exploring || locking || anyUploading || !canRunLook}
              aria-describedby={incompleteComparison ? "look-compare-help" : undefined}
              data-testid="generate-look-btn"
              className={`${previewActionClass} bg-[#E04848] py-2.5 text-white cursor-pointer disabled:opacity-55 @min-[32rem]:text-sm`}
            >
              {exploring ? (
                <>
                  <Loader2 className="animate-spin" />
                  <span><LookElapsedLabel active={exploring} /></span>
                </>
              ) : (
                <>
                  <Sparkles />
                  <span>
                    {exploreTab === "style_grid_2x2"
                      ? copy("Preview 4 Styles ({value0} Credits)", { value0: lookExploreCost })
                      : copy("Preview 4 Looks ({value0} Credits)", { value0: lookExploreCost })}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
      )}

      {/* Look Error */}
      {(lookError || previewFailed) && (
        <div
          ref={lookErrorRef}
          tabIndex={-1}
          role="alert"
          className="flex items-start gap-2 rounded-2xl border-2 border-[#C93636] bg-[#FFF0F0] px-4 py-3 text-xs sm:text-sm font-bold text-[#C93636]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          {previewRecovery ? (
            <div className="space-y-3">
              <p>{previewRecovery.unconfirmed
                ? copy("Generation and credit status are unconfirmed. Check again without resubmitting.")
                : copy("Your character was generated, but the preview could not load. Retry without using more credits.")}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="sticker-btn bg-[#FFE066] px-4 py-2 text-[#1E1B2E]"
                  onClick={() => {
                    if (lockedAnchor) onComparisonChange({ ...comparison, editing: true });
                    previewRecovery.retry();
                  }}
                >
                  {copy("Retry")}
                </button>
                <button type="button" className="px-3 py-2 text-[#1E1B2E] underline" onClick={previewRecovery.dismiss}>
                  {copy("Dismiss")}
                </button>
              </div>
            </div>
          ) : <span>{lookError}</span>}
        </div>
      )}

      {/* Live Look Generation Progress */}
      {exploring && (previewRecovery
        ? <p role="status" className="py-6 text-center font-bold">{copy("Loading...")}</p>
        : <LookProgressCardWithTimer lookMode={exploringMode} />)}

      {/* Interactive Candidate Review Stage (focused: collapses once locked unless user clicks Try Another Look) */}
      {activeEntry && activeCandidates.length > 0 && !exploring && !previewRecovery && (!lockedAnchor || showExplorerControls) && (
        <div
          className="@container space-y-4 rounded-2xl border-2 border-[#1E1B2E] bg-white p-[8px] shadow-[4px_4px_0px_#1E1B2E] @min-[20rem]:p-4 @min-[32rem]:p-5"
          data-testid="look-review-stage"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm sm:text-base font-black text-[#1E1B2E]">
                {activeEntry.mode === "single_refine"
                  ? copy("Review Your Refined Look")
                  : copy("Pick Your Favorite Look (Click to Select)")}
              </h3>
              <p className="text-xs font-medium text-[#645E78]">
                {copy("Lock the winner as your visual anchor, or refine it with one click before spending full pack credits.")}
              </p>
            </div>

            {/* Look History Switcher */}
            {history.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#645E78]">
                  <History className="h-3.5 w-3.5" />
                  <span>{copy("History:")}</span>
                </span>
                {history.map((entry, idx) => (
                  <button
                    key={entry.lookId}
                    type="button"
                    aria-pressed={idx === activeLookIndex}
                    onClick={() => onSelectHistoryIndex(idx)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold cursor-pointer ${
                      idx === activeLookIndex
                        ? "bg-[#1E1B2E] text-white"
                        : "bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                    }`}
                  >
                    #{idx + 1}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Candidate Cards */}
          <div
            className={`grid grid-cols-1 gap-3 ${
              activeCandidates.length === 1
                ? "mx-auto max-w-xs"
                : "@min-[16rem]:grid-cols-2 @min-[38rem]:grid-cols-4"
            }`}
          >
            {activeCandidates.map((cand) => {
              const selected = selectedCandidate?.cellIndex === cand.cellIndex;
              return (
                <button
                  key={`${activeEntry.lookId}-${cand.cellIndex}`}
                  type="button"
                  aria-pressed={selected}
                  aria-label={cand.label}
                  aria-describedby={cand.hint ? `look-hint-${cand.cellIndex}` : undefined}
                  data-testid={`look-candidate-${cand.cellIndex}`}
                  onClick={() => {
                    onSelectCandidate(cand.cellIndex);
                    if (activeEntry.mode === "style_grid_2x2") {
                      onStyleChange(cand.styleId);
                    }
                  }}
                  className={`sticker-panel group flex flex-col overflow-hidden text-start transition-all cursor-pointer ${
                    selected
                      ? "sticker-panel-active -translate-y-0.5 ring-2 ring-[#E04848]"
                      : "bg-[#FFFDF7] hover:bg-white"
                  }`}
                >
                  <div className="w-full overflow-hidden border-b border-[#1E1B2E]/15 bg-white p-[3%]">
                    <img
                      src={cand.previewUrl}
                      alt={cand.label}
                      className="aspect-square w-full object-contain transition-transform duration-200 group-hover:scale-105"
                    />
                  </div>
                  <div className="flex w-full flex-1 flex-col gap-[4px] p-[8px]">
                    <div className="text-xs font-black text-[#1E1B2E]">
                      {cand.label}
                    </div>
                    {cand.hint && (
                      <div id={`look-hint-${cand.cellIndex}`} className="text-[10px] font-medium text-[#645E78]">
                        {cand.hint}
                      </div>
                    )}
                    <div aria-hidden="true" className="mt-auto flex flex-wrap items-center justify-between gap-[4px] pt-[4px]">
                      <bdi dir="ltr" className="text-[11px] font-black text-[#645E78]">#{cand.cellIndex + 1}</bdi>
                      {/* Reserve the same space on every card so changing the selection never moves a row. */}
                      <span className={`inline-flex items-center gap-[4px] rounded-full bg-coral-dark px-[7px] py-[3px] text-[10px] font-black text-white ${selected ? "" : "invisible"}`}>
                        <Check className="size-[12px] shrink-0" />
                        {copy("Selected")}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Primary Actions for Selected Candidate */}
          {selectedCandidate && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1E1B2E]/10 pt-4">
              <button
                type="button"
                aria-expanded={showRefinePanel}
                onClick={() => changeRefinement({ expanded: !showRefinePanel })}
                data-testid="toggle-refine-look-btn"
                className="max-w-full rounded-full border-2 border-[#1E1B2E]/25 bg-[#FFFDF7] px-4 py-2 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer @max-[18rem]:w-full @max-[18rem]:rounded-[16px] @max-[18rem]:px-[6px]"
              >
                <Wand2 className="me-[6px] inline-block size-3.5 text-[#FB5607]" />
                <span>
                  {copy("Refine Selected Look ({value0} Credits)", {
                    value0: lookExploreCost,
                  })}
                </span>
              </button>

              <button
                type="button"
                disabled={locking}
                data-testid="lock-look-btn"
                onClick={() =>
                  onLockCandidate(selectedCandidate, activeEntry)
                }
                className={`${previewActionClass} bg-[#0F766E] py-2.5 text-white cursor-pointer disabled:opacity-60 @min-[32rem]:text-sm`}
              >
                {locking ? (
                  <>
                    <Loader2 className="animate-spin" />
                    <span>{copy("Locking Character Look...")}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 />
                    <span>{copy("Lock This Look & Continue")}</span>
                    <ArrowRight className="ms-[6px] rtl:-scale-x-100" />
                  </>
                )}
              </button>
            </div>
          )}

          {/* Inline Targeted Refinement Panel */}
          {showRefinePanel && selectedCandidate && (
            <div
              className="@container space-y-3 rounded-xl border-2 border-[#FB5607]/35 bg-[#FFF9EC] p-[8px] [overflow-wrap:anywhere] @min-[20rem]:p-4"
              data-testid="look-refine-panel"
            >
              <div className="text-xs font-black text-[#1E1B2E]">
                {copy("Quick Adjustments (optional — click to combine):")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {LOOK_QUICK_TWEAKS.map((tweak) => {
                  const active = selectedTweaks.includes(tweak.id);
                  return (
                    <button
                      key={tweak.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleQuickTweak(tweak.id)}
                      className={`rounded-full px-[10px] py-1 text-[11px] font-extrabold transition-colors cursor-pointer ${
                        active
                          ? "border-2 border-[#1E1B2E] bg-[#FB5607] text-white"
                          : "border border-[#1E1B2E]/20 bg-white text-[#1E1B2E] hover:bg-[#FFF3C4]"
                      }`}
                    >
                      {copy(tweak.labelEn)}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  dir="auto"
                  maxLength={300}
                  value={tweakInstruction}
                  onChange={(e) => changeRefinement({ tweakInstruction: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                      e.preventDefault();
                      if (
                        !exploring &&
                        !insufficientLookCredits &&
                        (selectedTweaks.length > 0 || Boolean(tweakInstruction.trim()))
                      ) {
                        handleRunRefine();
                      }
                    }
                  }}
                  placeholder={copy(
                    "Or describe exact tweak, e.g., remove glasses, change scarf to mint green, keep everything else..."
                  )}
                  className="min-w-0 flex-[1_1_16rem] rounded-xl border-2 border-[#1E1B2E]/20 bg-white px-3.5 py-2 text-xs font-bold text-[#1E1B2E] outline-none focus:border-[#1E1B2E] @max-[18rem]:px-[8px]"
                />
                <button
                  type="button"
                  disabled={
                    exploring ||
                    insufficientLookCredits ||
                    (selectedTweaks.length === 0 && !tweakInstruction.trim())
                  }
                  onClick={handleRunRefine}
                  data-testid="submit-refine-look-btn"
                  className={`${previewActionClass} bg-[#FB5607] py-2 text-white cursor-pointer disabled:opacity-55 @max-[28rem]:w-full`}
                >
                  <Sparkles />
                  <span>
                    {copy("Apply Tweak ({value0} cr)", {
                      value0: lookExploreCost,
                    })}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
