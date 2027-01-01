"use client";

import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { EditorDialog } from "@/components/EditorDialog";
import { useCopy } from "@/i18n/useCopy";
import {
  THEME_PACKS,
  getDefaultSlotCaption,
  type ThemePack,
  type ThemeSlotPreset,
} from "@/config/themes";
import type { CaptionMode } from "@/db/schema";

export interface ActionPickerSelection {
  sourceThemeId: string;
  sourceSlotIndex: number;
  pose: string;
  poseZh: string;
  caption: string;
  applyCaption: boolean;
}

interface ActionLibraryEntry {
  theme: ThemePack;
  slotIndex: number;
  slot: ThemeSlotPreset;
}

const ALL_ACTION_ENTRIES: ActionLibraryEntry[] = THEME_PACKS.flatMap((theme) =>
  theme.slots.map((slot, slotIndex) => ({
    theme,
    slotIndex,
    slot,
  }))
);

export function SlotActionPickerModal({
  open,
  targetSlotIndex,
  currentThemeId,
  captionMode,
  isZh,
  onClose,
  onSelect,
}: {
  open: boolean;
  targetSlotIndex: number | null;
  currentThemeId: string;
  captionMode: CaptionMode;
  isZh: boolean;
  onClose: () => void;
  onSelect: (pick: ActionPickerSelection) => void;
}) {
  const copy = useCopy();
  const [searchQuery, setSearchQuery] = useState("");
  const [themeFilter, setThemeFilter] = useState<string>("all");
  const [applyCaption, setApplyCaption] = useState(true);

  const filteredEntries = useMemo(() => {
    if (!open || targetSlotIndex === null) return [];
    const q = searchQuery.trim().toLowerCase();
    return ALL_ACTION_ENTRIES.filter((entry) => {
      if (themeFilter !== "all" && entry.theme.id !== themeFilter) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        copy(entry.slot.captionEn),
        copy(entry.slot.pose),
        copy(entry.theme.nameEn),
        getDefaultSlotCaption(entry.slot, captionMode),
        entry.slot.captionZh,
        entry.slot.captionEn,
        entry.slot.poseZh,
        entry.slot.pose,
        entry.theme.nameZh,
        entry.theme.nameEn,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [open, targetSlotIndex, searchQuery, themeFilter, copy, captionMode]);

  if (!open || targetSlotIndex === null) return null;

  const searchLabel = copy("Search poses, captions, or themes (e.g., coffee, hug, meme...)");

  return (
    <EditorDialog
      className="bg-black/50 p-[min(1rem,3vmin)]"
      aria-labelledby="action-picker-title"
      onClose={onClose}
    >
      <div className="sticker-card @container flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-y-auto overscroll-contain bg-[#FFFDF7] [overflow-wrap:anywhere]">
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-[8px] border-b-2 border-[#1E1B2E] bg-[#FFF3C4] px-[min(1.25rem,3vw)] py-[min(0.875rem,2vh)]">
          <div className="min-w-0">
            <h3 id="action-picker-title" className="text-sm font-black leading-tight text-[#1E1B2E] @min-[30rem]:text-lg">
              {copy("Replace Slot #{value0} from Action Library", { value0: targetSlotIndex + 1 })}
            </h3>
            <p className="text-[11px] font-bold text-[#645E78]">
              {copy("Browse {value0} curated poses across all {value1} themes", { value0: ALL_ACTION_ENTRIES.length, value1: THEME_PACKS.length })}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy("Close action library")}
            className="flex size-[min(2rem,44px)] shrink-0 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-white text-[#1E1B2E] hover:bg-[#E04848] hover:text-white cursor-pointer transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search, Caption Toggle & Theme Filters */}
        <div className="shrink-0 space-y-[10px] border-b border-[#1E1B2E]/15 bg-white px-[min(1.25rem,3vw)] py-[min(0.875rem,2vh)]">
          <div className="flex flex-wrap items-center gap-[10px]">
            <div className="flex min-w-0 flex-auto basis-56 items-center gap-[8px] rounded-xl border-2 border-[#1E1B2E]/20 bg-[#FFFDF7] px-[10px] py-2 focus-within:border-[#1E1B2E] focus-within:bg-white">
              <Search className="h-4 w-4 shrink-0 text-[#645E78]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label={searchLabel}
                placeholder={searchLabel}
                className="min-w-0 flex-1 bg-transparent text-xs font-bold text-[#1E1B2E] outline-none"
                data-initial-focus
              />
            </div>

            {captionMode !== "none" && (
              <label className="flex min-w-0 items-center gap-[8px] rounded-xl border border-[#1E1B2E]/20 bg-[#E8FAF8] px-[10px] py-2 text-xs font-extrabold text-[#0F766E] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyCaption}
                  onChange={(e) => setApplyCaption(e.target.checked)}
                  className="h-3.5 w-3.5 shrink-0 accent-[#0F766E] cursor-pointer"
                />
                <span>
                  {copy("Also update caption")}
                </span>
              </label>
            )}
          </div>

          <div className="flex max-h-[min(6rem,25dvh)] flex-wrap gap-1.5 overflow-y-auto p-[4px]">
            <button
              type="button"
              aria-pressed={themeFilter === "all"}
              onClick={() => setThemeFilter("all")}
              className={`rounded-full px-3 py-1 text-[11px] font-extrabold transition-colors cursor-pointer ${
                themeFilter === "all"
                  ? "border-2 border-[#1E1B2E] bg-[#1E1B2E] text-white"
                  : "border border-[#1E1B2E]/20 bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
              }`}
            >
              {copy("All ({value0})", { value0: ALL_ACTION_ENTRIES.length })}
            </button>
            {THEME_PACKS.map((theme) => {
              const active = themeFilter === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setThemeFilter(theme.id)}
                  className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-extrabold transition-colors cursor-pointer ${
                    active
                      ? "border-2 border-[#1E1B2E] bg-[#1E1B2E] text-white"
                      : "border border-[#1E1B2E]/20 bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                  }`}
                >
                  <span>{theme.emoji}</span>
                  <span>{copy(theme.nameEn)}</span>
                  {theme.id === currentThemeId && (
                    <span className="opacity-70">{copy("·Current")}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Keep results reachable by scrolling the card when the filters fill a short viewport. */}
        <div className="min-h-[min(14rem,48dvh)] flex-1 overflow-y-auto p-[min(1.25rem,3vw)]">
          {filteredEntries.length === 0 ? (
            <div className="py-12 text-center text-sm font-bold text-[#645E78]">
              {copy("No matching poses found. Try another keyword.")}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2 @min-[52rem]:grid-cols-3">
              {filteredEntries.map((entry) => {
                const displayCaption = captionMode === "none"
                  ? copy(entry.slot.captionEn)
                  : getDefaultSlotCaption(entry.slot, captionMode);
                const displayPose = copy(entry.slot.pose);
                return (
                  <button
                    key={`${entry.theme.id}-${entry.slotIndex}`}
                    type="button"
                    onClick={() => {
                      onSelect({
                        sourceThemeId: entry.theme.id,
                        sourceSlotIndex: entry.slotIndex,
                        pose: entry.slot.pose,
                        poseZh: entry.slot.poseZh,
                        caption: getDefaultSlotCaption(entry.slot, captionMode),
                        applyCaption: captionMode !== "none" && applyCaption,
                      });
                      onClose();
                    }}
                    className="sticker-panel flex min-w-0 flex-col justify-between gap-2 bg-white p-[min(0.75rem,3vw)] text-start transition-all hover:-translate-y-0.5 hover:border-[#0F766E] hover:bg-[#E8FAF8]/40 cursor-pointer"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#F4EFE6] px-2 py-0.5 text-[10px] font-extrabold text-[#1E1B2E]">
                        <span>{entry.theme.emoji}</span>
                        <span>{copy(entry.theme.nameEn)}</span>
                      </span>
                      <span dir="auto" className="rounded-md bg-[#FFF3C4] px-2 py-0.5 text-[11px] font-black text-[#1E1B2E]">
                        {displayCaption}
                      </span>
                    </div>
                    <p className="text-xs font-semibold leading-snug text-[#645E78]">
                      {displayPose}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </EditorDialog>
  );
}
