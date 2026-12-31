"use client";

import { EditorDialog } from "@/components/EditorDialog";
import { truncateCaption } from "@/config/captions.mjs";
import { useCopy } from "@/i18n/useCopy";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  RotateCcw,
  Share2,
  Sparkles,
  Type,
  X,
} from "lucide-react";
import type { GridSize } from "@/db/schema";
import {
  CELL_OFFSET_RANGE,
  CELL_ZOOM_RANGE,
  discardCachedPreviewUrl,
  hasCellAdjustment,
  revokePreviewUrl,
  sliceStickerPreviewCells,
  type StickerPreviewTarget,
  type CellAdjustment,
  type SliceOptions,
} from "@/lib/slicer/sticker-processor";
import { PreviewError } from "./PreviewError";
import { PreviewBackgroundPicker, type PreviewBg } from "./PreviewBackgroundPicker";

interface StickerPolishModalProps {
  isZh: boolean;
  stickerIndex: number | null;
  totalCount: number;
  masterImageUrl: string;
  gridSize: GridSize;
  sliceOptions: SliceOptions;
  previewTarget: StickerPreviewTarget;
  onRetryGrid: () => void;
  renderDownload: (index: number) => Promise<{ blob: Blob }>;
  downloadLabel: string;
  actionError: { id: number; message: string } | null;
  nativeAlternative: React.ReactNode;
  caption: string;
  overlayEnabled: boolean;
  previewBg: PreviewBg;
  chatDark: boolean;
  downloading: boolean;
  downloaded: boolean;
  copied: boolean;
  canShare: boolean;
  /**
   * 0-based export position (0..totalCount-1) displayed in header badge and navigation.
   * Defaults to `stickerIndex` when no custom ordering is active.
   */
  displayPosition?: number;
  /** Optional custom navigation callbacks (e.g. step through user-reordered stickers). */
  onPrevious?: () => void;
  onNext?: () => void;
  isCover?: boolean;
  isIcon?: boolean;
  onClose: () => void;
  onSelectIndex: (idx: number) => void;
  onChangePreviewBg: (bg: PreviewBg) => void;
  onToggleChatDark: () => void;
  onUpdateAdjustment: (idx: number, patch: CellAdjustment | null) => void;
  onUpdateCaption: (idx: number, val: string) => void;
  onEnableOverlay: () => void;
  onDownloadSingle: (idx: number) => void;
  onCopySticker: (idx: number) => void;
  onShareSticker: (idx: number) => void;
  onSetAsCover: (idx: number) => void;
  onSetAsIcon: (idx: number) => void;
}

function revealActionError(alert: HTMLParagraphElement | null) {
  alert?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const CHECKER_STYLE: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg, #e5e5e5 25%, transparent 25%), linear-gradient(-45deg, #e5e5e5 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e5e5 75%), linear-gradient(-45deg, transparent 75%, #e5e5e5 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
  backgroundColor: "#ffffff",
};

export function StickerPolishModal(props: StickerPolishModalProps) {
  const copy = useCopy();
  const {
    isZh,
    stickerIndex,
    totalCount,
    masterImageUrl,
    sliceOptions,
    previewTarget,
    onRetryGrid,
    renderDownload,
    downloadLabel,
    actionError,
    nativeAlternative,
    caption,
    overlayEnabled,
    previewBg,
    chatDark,
    downloading,
    downloaded,
    copied,
    canShare,
    displayPosition,
    onPrevious,
    onNext,
    isCover,
    isIcon,
    onClose,
    onSelectIndex,
    onChangePreviewBg,
    onToggleChatDark,
    onUpdateAdjustment,
    onUpdateCaption,
    onEnableOverlay,
    onDownloadSingle,
    onCopySticker,
    onShareSticker,
    onSetAsCover,
    onSetAsIcon,
  } = props;

  const [actual, setActual] = useState(false);
  const [dimensions, setDimensions] = useState<{ url: string; width: number; height: number } | null>(null);
  const [backdrop, setBackdrop] = useState('#161616');
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ actual, stickerIndex, masterImageUrl, sliceOptions, previewTarget, renderDownload, attempt }),
    [actual, stickerIndex, masterImageUrl, sliceOptions, previewTarget, renderDownload, attempt]);
  const [result, setResult] = useState<{ request: typeof request; url: string | null } | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const current = result?.request === request ? result : null;
  // Keep previous rendered frame visible while sliders debounce-rerender for the same sticker & mode
  // so dragging Zoom/Offset/Tolerance/Border never flashes an empty box.
  const sameSurface =
    result !== null &&
    result.request.stickerIndex === request.stickerIndex &&
    result.request.actual === request.actual &&
    result.request.previewTarget === request.previewTarget &&
    result.request.masterImageUrl === request.masterImageUrl;
  const previewUrl = sameSurface ? result.url : undefined;
  const rendering = !current;

  function handlePreviewError() {
    if (!previewUrl || activeUrlRef.current !== previewUrl) return;
    if (!actual) discardCachedPreviewUrl(previewUrl);
    activeUrlRef.current = null;
    revokePreviewUrl(previewUrl);
    setResult((prev) => prev?.url === previewUrl ? { ...prev, url: null } : prev);
  }

  function retryPreview() {
    setAttempt((n) => n + 1);
    if (!actual) onRetryGrid();
  }

  useEffect(() => {
    return () => {
      if (activeUrlRef.current) {
        revokePreviewUrl(activeUrlRef.current);
        activeUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const { actual, stickerIndex, masterImageUrl, sliceOptions, previewTarget, renderDownload } = request;
    if (stickerIndex === null) {
      revokePreviewUrl(activeUrlRef.current);
      activeUrlRef.current = null;
      setResult(null);
      return;
    }
    let cancelled = false;
    const commitUrl = (nextUrl: string | null) => {
      const prevUrl = activeUrlRef.current;
      activeUrlRef.current = nextUrl;
      setResult({ request, url: nextUrl });
      // Each cache hit owns another reference, even if the URL is unchanged.
      revokePreviewUrl(prevUrl);
    };
    const timer = setTimeout(async () => {
      try {
        if (actual) {
          const { blob } = await renderDownload(stickerIndex);
          if (cancelled) return;
          const nextUrl = URL.createObjectURL(blob);
          commitUrl(nextUrl);
          return;
        }
        const [preview] = await sliceStickerPreviewCells(masterImageUrl, sliceOptions, [stickerIndex], previewTarget);
        if (cancelled) {
          revokePreviewUrl(preview.dataUrl);
          return;
        }
        commitUrl(preview.dataUrl);
      } catch {
        if (!cancelled) commitUrl(null);
      }
    }, 60);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [request]);

  if (stickerIndex === null) return null;

  const showPrevious = onPrevious ?? (() => onSelectIndex((stickerIndex - 1 + totalCount) % totalCount));
  const showNext = onNext ?? (() => onSelectIndex((stickerIndex + 1) % totalCount));

  const displayNumber = (displayPosition ?? stickerIndex) + 1;
  const captionLabel = copy("Caption for #{value0}", { value0: displayNumber });
  const adj: CellAdjustment = sliceOptions.cellAdjustments?.[stickerIndex] ?? {};
  const zoom = adj.zoom ?? 1;
  const offsetX = adj.offsetX ?? 0;
  const offsetY = adj.offsetY ?? 0;
  const zoomText = `${Math.round(zoom * 100)}%`;
  const offsetXText = `${Math.round(offsetX * 100)}%`;
  const offsetYText = `${Math.round(offsetY * 100)}%`;
  const hasCellOverride =
    adj.removeBackground !== undefined ||
    adj.tolerance !== undefined ||
    adj.whiteBorderPx !== undefined;
  const cellRemoveBg = adj.removeBackground ?? sliceOptions.removeBackground;
  const cellTolerance = adj.tolerance ?? sliceOptions.tolerance;
  const cellWhiteBorder = adj.whiteBorderPx ?? sliceOptions.whiteBorderPx;
  const hasAnyAdjustment = hasCellAdjustment(adj);

  const surfaceStyle: React.CSSProperties =
    previewBg === "checker"
      ? CHECKER_STYLE
      : previewBg === "dark"
        ? { backgroundColor: "#1E1B2E" }
        : previewBg === "chat"
          ? { backgroundColor: chatDark ? "#171923" : "#EDEDED" }
          : { backgroundColor: "#EDEDED" };

  return (
    <EditorDialog
      className="bg-[#1E1B2E]/65 p-3 sm:p-6"
      aria-label={copy("Polish sticker #{value0}", { value0: displayNumber })}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // Keep native arrows in form controls and scrollable file previews.
        if (event.target !== event.currentTarget && !(event.target instanceof HTMLButtonElement)) return;
        event.preventDefault();
        if (event.key === "ArrowLeft") showPrevious();
        else showNext();
      }}
    >
      <div className="sticker-card relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden bg-[#FFFDF7]">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center gap-1 border-b-2 border-[#1E1B2E] bg-white px-2 py-2 sm:gap-x-2.5 sm:px-5 sm:py-3">
          <span dir="ltr" className="shrink-0 whitespace-nowrap rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-1.5 py-0.5 text-xs font-black sm:px-2.5">
            #{displayNumber} / {totalCount}
          </span>
          <h3 className="order-last basis-full text-sm font-black sm:order-none sm:flex-1 sm:text-base">
            {copy("Sticker Quick Polish")}
          </h3>

          <div className="ms-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
            <div dir="ltr" className="flex items-center gap-1 sm:gap-1.5">
              <button
                type="button"
                onClick={showPrevious}
                className="flex h-8 w-8 items-center justify-center rounded-lg border-2 border-[#1E1B2E] bg-white hover:bg-[#FFF3C4] cursor-pointer"
                aria-label={copy("Previous sticker")}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={showNext}
                className="flex h-8 w-8 items-center justify-center rounded-lg border-2 border-[#1E1B2E] bg-white hover:bg-[#FFF3C4] cursor-pointer"
                aria-label={copy("Next sticker")}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              data-initial-focus
              onClick={onClose}
              className="ms-1 flex h-8 w-8 items-center justify-center rounded-lg border-2 border-[#1E1B2E] bg-[#FFF0F0] text-[#E04848] hover:bg-[#FFE1E1] cursor-pointer"
              aria-label={copy("Close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid grid-cols-1 gap-4 overflow-y-auto p-3 wrap-anywhere sm:grid-cols-[min(290px,48%)_minmax(0,1fr)] sm:p-4 md:gap-5 md:p-5">
          {/* Left Preview Column */}
          <div className="space-y-3">
            <div
              className={`relative aspect-square w-full overflow-hidden rounded-2xl border-2 border-[#1E1B2E] ${
                actual ? "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink" : ""
              }`}
              style={surfaceStyle}
            >
              {current?.url === null ? (
                <div className="absolute inset-0 grid items-center overflow-auto p-3">
                  <PreviewError onRetry={retryPreview} />
                </div>
              ) : actual ? <div
                role="region"
                aria-label={copy("Encoded file")}
                tabIndex={0}
                className="absolute inset-0 overflow-auto"
                style={{ backgroundColor: backdrop }}
              >
                {previewUrl && <img key={previewUrl} src={previewUrl} onError={handlePreviewError} className="max-w-none" alt={copy("Encoded file")} onLoad={event => {
                  const image = event.currentTarget;
                  setDimensions({ url: image.src, width: image.naturalWidth, height: image.naturalHeight });
                }} />}
              </div> : previewBg === "chat" ? (
                <div className="absolute inset-0 flex flex-col gap-2 p-3 wrap-anywhere">
                  <div className="flex shrink-0 items-center justify-between gap-1">
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-extrabold ${
                        chatDark ? "text-white/75" : "text-[#645E78]"
                      }`}
                    >
                      <MessageCircle className="h-3.5 w-3.5 text-[#0F766E]" />
                      {copy("Chat Preview")}
                    </span>
                    <button
                      type="button"
                      onClick={onToggleChatDark}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                        chatDark
                          ? "border-white/25 bg-white/10 text-white"
                          : "border-[#1E1B2E]/25 bg-white text-[#1E1B2E]"
                      }`}
                    >
                      {chatDark ? copy("Light Mode") : copy("Dark Mode")}
                    </button>
                  </div>

                  <div
                    className={`mt-auto shrink-0 self-start rounded-2xl rounded-ss-sm px-3 py-1.5 text-[11px] font-semibold shadow-sm ${
                      chatDark ? "bg-[#262B3D] text-white/90" : "bg-white text-[#1E1B2E]"
                    }`}
                  >
                    {copy("Send that sticker!")}
                  </div>
                  <div className="h-36 min-h-0 w-36 max-w-full self-end p-1">
                    {previewUrl && (
                      <img
                        key={previewUrl}
                        src={previewUrl}
                        onError={handlePreviewError}
                        alt={copy("Sticker {value0}", { value0: displayNumber })}
                        className="h-full w-full object-contain object-right rtl:object-left"
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center p-4">
                  {previewUrl && (
                    <img
                      key={previewUrl}
                      src={previewUrl}
                      onError={handlePreviewError}
                      alt={copy("Sticker {value0}", { value0: displayNumber })}
                      className="h-full w-full object-contain"
                    />
                  )}
                </div>
              )}

              {rendering && (
                <div className="absolute end-2.5 top-2.5 rounded-full bg-white/90 p-1 shadow">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF6B6B]" />
                </div>
              )}
            </div>

            {/* Surface Selector */}
            <label className="flex gap-2 text-xs font-bold"><input type="checkbox" checked={actual} onChange={event => setActual(event.target.checked)} />{copy("Inspect encoded file (1:1)")}</label>
            {actual && dimensions && dimensions.url === previewUrl && <p className="text-xs font-bold">{copy("File size")}: {dimensions.width}×{dimensions.height} px</p>}
            {actual ? (
              <select aria-label={copy("File backdrop")} value={backdrop} onChange={event => setBackdrop(event.target.value)}>
                <option value="#161616">{copy("Black")}</option>
                <option value="#ffffff">{copy("White")}</option>
                <option value="#317eaf">{copy("Blue")}</option>
              </select>
            ) : (
              <PreviewBackgroundPicker layout="dialog" value={previewBg} onChange={onChangePreviewBg} />
            )}

            {/* Quick Export Buttons */}
            <div className="flex items-center gap-2 pt-1">
              <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onCopySticker(stickerIndex)}
                  className={`sticker-btn flex min-w-0 grow basis-24 items-center justify-center gap-1.5 px-2 py-2 text-xs font-black cursor-pointer ${
                    copied ? "bg-[#0F766E] text-white" : "bg-white text-[#1E1B2E]"
                  }`}
                >
                  {copied ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Copy className="h-3.5 w-3.5 shrink-0" />}
                  <span className="text-balance">{copied ? (copy("Copied")) : (copy("Copy"))}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onDownloadSingle(stickerIndex)}
                  disabled={downloading}
                  className={`sticker-btn flex min-w-0 grow basis-30 items-center justify-center gap-1.5 px-2 py-2 text-xs font-black tabular-nums cursor-pointer ${
                    downloaded ? "bg-[#0F766E] text-white" : "bg-[#FF6B6B] text-white"
                  }`}
                >
                  {downloading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : downloaded ? (
                    <Check className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Download className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="text-balance">{downloaded ? (copy("Saved")) : downloadLabel}</span>
                </button>
              </div>

              {canShare && (
                <button
                  type="button"
                  onClick={() => onShareSticker(stickerIndex)}
                  className="sticker-btn flex h-9 w-9 shrink-0 items-center justify-center bg-white cursor-pointer"
                  aria-label={copy("Share")}
                >
                  <Share2 className="h-3.5 w-3.5 shrink-0" />
                </button>
              )}
            </div>
            {nativeAlternative}
            {actionError && (
              <p
                key={actionError.id}
                ref={revealActionError}
                role="alert"
                className="scroll-my-2 rounded-xl border-2 border-[#EE5253] bg-[#FFF0F0] p-2 text-xs font-bold text-[#991B1B]"
              >
                {actionError.message}
              </p>
            )}
          </div>

          {/* Right Controls Column */}
          <div className="space-y-4">
            {/* 1. Crop & Nudge */}
            <div className="rounded-2xl border-2 border-[#1E1B2E]/15 bg-white p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-black">
                  {copy("Crop & Position Nudge")}
                </span>
                {hasAnyAdjustment && (
                  <button
                    type="button"
                    onClick={() => onUpdateAdjustment(stickerIndex, null)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#1E1B2E]/25 px-2 py-0.5 text-[11px] font-extrabold text-[#645E78] hover:bg-[#F4EFE6] cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{copy("Reset")}</span>
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-bold">
                  <span>{copy("Zoom")}</span>
                  <span className="whitespace-nowrap tabular-nums text-[#645E78]">{zoomText}</span>
                </div>
                <input
                  type="range"
                  dir="ltr"
                  {...CELL_ZOOM_RANGE}
                  aria-label={copy("Zoom")}
                  aria-valuetext={zoomText}
                  value={zoom}
                  onChange={(e) =>
                    onUpdateAdjustment(stickerIndex, { ...adj, zoom: Number(e.target.value) })
                  }
                  className="w-full accent-[#FF6B6B] cursor-pointer"
                />

                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,105px),1fr))] gap-3 pt-1">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-bold">
                      <span>{copy("Shift X")}</span>
                      <span className="whitespace-nowrap tabular-nums text-[#645E78]">
                        {offsetXText}
                      </span>
                    </div>
                    <input
                      type="range"
                      dir="ltr"
                      {...CELL_OFFSET_RANGE}
                      aria-label={copy("Shift X")}
                      aria-valuetext={offsetXText}
                      value={offsetX}
                      onChange={(e) =>
                        onUpdateAdjustment(stickerIndex, { ...adj, offsetX: Number(e.target.value) })
                      }
                      className="w-full accent-[#FF6B6B] cursor-pointer"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-bold">
                      <span>{copy("Shift Y")}</span>
                      <span className="whitespace-nowrap tabular-nums text-[#645E78]">
                        {offsetYText}
                      </span>
                    </div>
                    <input
                      type="range"
                      dir="ltr"
                      {...CELL_OFFSET_RANGE}
                      aria-label={copy("Shift Y")}
                      aria-valuetext={offsetYText}
                      value={offsetY}
                      onChange={(e) =>
                        onUpdateAdjustment(stickerIndex, { ...adj, offsetY: Number(e.target.value) })
                      }
                      className="w-full accent-[#FF6B6B] cursor-pointer"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 2. Per-Cell Cutout Override */}
            <div className="rounded-2xl border-2 border-[#1E1B2E]/15 bg-white p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-black">
                  {copy("Per-Sticker Cutout Override")}
                </span>
                <label className="flex items-center gap-1.5 text-[11px] font-extrabold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasCellOverride}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onUpdateAdjustment(stickerIndex, {
                          ...adj,
                          removeBackground: sliceOptions.removeBackground,
                          tolerance: sliceOptions.tolerance,
                          whiteBorderPx: sliceOptions.whiteBorderPx,
                        });
                      } else {
                        onUpdateAdjustment(stickerIndex, {
                          offsetX: adj.offsetX,
                          offsetY: adj.offsetY,
                          zoom: adj.zoom,
                        });
                      }
                    }}
                    className="h-3.5 w-3.5 accent-[#FF6B6B]"
                  />
                  <span>{copy("Override")}</span>
                </label>
              </div>

              {hasCellOverride ? (
                <div className="space-y-2.5 border-t border-[#1E1B2E]/10 pt-2.5">
                  <label className="flex items-center justify-between gap-2 text-xs font-bold cursor-pointer">
                    <span>{copy("Remove Solid Background")}</span>
                    <input
                      type="checkbox"
                      checked={cellRemoveBg}
                      onChange={(e) =>
                        onUpdateAdjustment(stickerIndex, {
                          ...adj,
                          removeBackground: e.target.checked,
                        })
                      }
                      className="h-4 w-4 shrink-0 accent-[#FF6B6B]"
                    />
                  </label>
                  {cellRemoveBg && (
                    <>
                      <div className="space-y-1">
                        <div className="flex justify-between gap-1 text-[11px] font-bold">
                          <span>{copy("Tolerance")}</span>
                          <span className="whitespace-nowrap tabular-nums text-[#645E78]">{cellTolerance}</span>
                        </div>
                        <input
                          type="range"
                          dir="ltr"
                          min={0}
                          max={80}
                          aria-label={copy("Tolerance")}
                          value={cellTolerance}
                          onChange={(e) =>
                            onUpdateAdjustment(stickerIndex, {
                              ...adj,
                              tolerance: Number(e.target.value),
                            })
                          }
                          className="w-full accent-[#FF6B6B] cursor-pointer"
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between gap-1 text-[11px] font-bold">
                          <span>{copy("White Border")}</span>
                          <span className="whitespace-nowrap tabular-nums text-[#645E78]">{cellWhiteBorder}px</span>
                        </div>
                        <input
                          type="range"
                          dir="ltr"
                          min={0}
                          max={24}
                          aria-label={copy("White Border")}
                          aria-valuetext={`${cellWhiteBorder}px`}
                          value={cellWhiteBorder}
                          onChange={(e) =>
                            onUpdateAdjustment(stickerIndex, {
                              ...adj,
                              whiteBorderPx: Number(e.target.value),
                            })
                          }
                          className="w-full accent-[#FF6B6B] cursor-pointer"
                        />
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-[#645E78]">
                  {copy("Inherits global cutout settings. Enable override if this specific sticker needs a different tolerance.")}
                </p>
              )}
            </div>

            {/* 3. Per-Cell Caption Overlay */}
            <div className="rounded-2xl border-2 border-[#1E1B2E]/15 bg-white p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-black">
                  <Type className="h-3.5 w-3.5 shrink-0 text-[#E04848]" />
                  <span>{copy("Sticker Text Overlay")}</span>
                </span>
                {!overlayEnabled && (
                  <button
                    type="button"
                    onClick={onEnableOverlay}
                    className="rounded-full border border-[#1E1B2E] bg-[#FFF3C4] px-2.5 py-0.5 text-[11px] font-extrabold cursor-pointer"
                  >
                    {copy("Enable")}
                  </button>
                )}
              </div>
              <input
                type="text"
                dir="auto"
                value={caption}
                onChange={(e) => {
                  if (!overlayEnabled && e.target.value.trim()) onEnableOverlay();
                  onUpdateCaption(stickerIndex, truncateCaption(e.target.value));
                }}
                aria-label={captionLabel}
                placeholder={captionLabel}
                className="w-full rounded-xl border-2 border-[#1E1B2E]/20 bg-[#FFFDF7] px-3 py-1.5 text-xs font-bold outline-none focus:border-[#1E1B2E]"
              />
            </div>

            {/* 4. Store Companion Shortcuts */}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onSetAsCover(stickerIndex)}
                className={`flex items-center gap-1.5 rounded-xl border-2 border-[#1E1B2E] px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
                  isCover ? "bg-[#B8F2E6]" : "bg-white hover:bg-[#FFF3C4]"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{isCover ? (copy("Store Cover ✓")) : (copy("Use as Cover"))}</span>
              </button>
              <button
                type="button"
                onClick={() => onSetAsIcon(stickerIndex)}
                className={`flex items-center gap-1.5 rounded-xl border-2 border-[#1E1B2E] px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
                  isIcon ? "bg-[#B8F2E6]" : "bg-white hover:bg-[#FFF3C4]"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>{isIcon ? (copy("Panel Icon ✓")) : (copy("Use as Icon"))}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </EditorDialog>
  );
}
