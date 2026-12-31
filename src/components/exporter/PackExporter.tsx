"use client";
import { useCopy } from "@/i18n/useCopy";
import { DisplayError, errorCopy } from "@/i18n/errors";


import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { useLocale } from "next-intl";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  GripVertical,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Plus,
  RotateCcw,
  Scissors,
  Share2,
  SlidersHorizontal,
  Store,
  ToggleLeft,
  ToggleRight,
} from "lucide-react";
import { BRAND } from "@/config/brand";
import { isValidUuid } from "@/lib/pack-request-id";
import {
  CAPTION_FONT_PRESETS,
  DEFAULT_CAPTION_FONT_ID,
  resolveEffectiveCaptionFont,
  type CaptionFontId,
} from "@/config/fonts";
import { getMarketProfile, getOrderedPlatformsForLocale } from "@/config/markets";
import { getStylePresetById } from "@/config/styles";
import { getThemeDisplayName, getThemePackById, isCustomThemeId } from "@/config/themes";
import { parsePackDetail, type PackDetail } from "@/lib/pack-detail";
import type { StoreAssetKind } from "@/lib/ai/types";
import { useSession } from "@/lib/auth-client";
import { fetchCreditsBalanceSummary } from "@/lib/credits-client";
import {
  STORE_PLATFORM_SPECS,
  type DiscordMode,
  type StorePlatformId,
} from "@/lib/slicer/platform-specs";
import {
  computeDirtyPreviewCells,
  discardCachedPreviewUrl,
  exportSingleStickerFile,
  exportSingleStickerPng,
  exportStickerPackZip,
  hasCellAdjustment,
  loadStickerImage,
  revokePreviewUrl,
  revokeStickerPreviews,
  sliceStickerPreview,
  sliceStickerPreviewCells,
  type CaptionOverlayOptions,
  type CellAdjustment,
  type ExportPreset,
  type ProcessedSticker,
  type SliceOptions,
} from "@/lib/slicer/sticker-processor";
import {
  exportStoreSubmissionZip,
  getStoreStickerTarget,
  renderStoreStickerFile,
  type BannerTemplateId,
  type StoreExportResult,
} from "@/lib/slicer/store-assets";
import {
  defaultStickerOrder,
  displayPositionOfCell,
  isDefaultStickerOrder,
  moveStickerInOrder,
  normalizeStickerOrder,
} from "@/lib/slicer/order";
import { PreviewBackgroundPicker, type PreviewBg } from "./PreviewBackgroundPicker";
import { ExportActionError, revealExportError } from "./ExportActionError";
import { PreviewError } from "./PreviewError";
import { StickerPolishModal } from "./StickerPolishModal";
import { StoryWorkshop } from "./StoryWorkshop";

const StoreAssetWorkshop = dynamic(
  () => import("./StoreAssetWorkshop").then((m) => m.StoreAssetWorkshop),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-[#E04848]" />
      </div>
    ),
  }
);

type ExportMode = "chat" | "store";
type OpenPopover = "cutout" | "caption" | null;
type StickerSuccess = { kind: "copied"; index: number } | { kind: "saved"; key: string };
type StickerActionTarget = { row: "zip" } | { row: "tools"; index: number };
type DownloadError = { id: number; message: string; reveal: boolean };
type StickerFeedback = StickerSuccess | (StickerActionTarget & { kind: "error"; id: number; message: string });

function ToggleIndicator({ active }: { active: boolean }) {
  return active ? (
    <ToggleRight className="h-5 w-5 shrink-0 text-[#0F766E] rtl:-scale-x-100" aria-hidden="true" />
  ) : (
    <ToggleLeft className="h-5 w-5 shrink-0 text-[#645E78] rtl:-scale-x-100" aria-hidden="true" />
  );
}

// Anchor to the whole toolbar until the canvas has room below each button.
const SETTINGS_PANEL = "sticker-card absolute start-0 top-full z-30 w-72 max-w-full space-y-3 bg-white p-3.5 wrap-anywhere @lg:mt-2 @lg:max-w-none";

function canWriteClipboardItems(): boolean {
  try {
    return typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function";
  } catch (error) {
    // A restricted context can deny access to the API itself, before any write.
    if (error instanceof DOMException && (error.name === "SecurityError" || error.name === "NotAllowedError")) return false;
    throw error;
  }
}

// One byte over a whole KB must still appear larger than the limit.
function displayFileSizeKb(bytes: number): number {
  return Number((bytes / 1024).toFixed(3));
}

function masterSheetFileExtension(masterImageUrl: string): "png" | "webp" | "jpg" | "svg" {
  try {
    const pathname = new URL(masterImageUrl, "https://sticker.local").pathname.toLowerCase();
    if (pathname.endsWith(".webp")) return "webp";
    if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) return "jpg";
    if (pathname.endsWith(".svg")) return "svg";
  } catch {
    // Fall back to png if URL cannot be parsed
  }
  return "png";
}

const THUMB_MAX_BYTES = 256 * 1024;
const THUMB_SIZE = 480;

async function uploadPackThumbFromImage(packId: string, img: HTMLImageElement, signal: AbortSignal): Promise<void> {
  try {
    if (!img.naturalWidth || !img.naturalHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = THUMB_SIZE;
    canvas.height = THUMB_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingQuality = "high";
    const scale = Math.min(THUMB_SIZE / img.naturalWidth, THUMB_SIZE / img.naturalHeight);
    const dw = Math.round(img.naturalWidth * scale);
    const dh = Math.round(img.naturalHeight * scale);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, THUMB_SIZE, THUMB_SIZE);
    ctx.drawImage(img, Math.round((THUMB_SIZE - dw) / 2), Math.round((THUMB_SIZE - dh) / 2), dw, dh);
    let blob: Blob | null;
    try {
      blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, "image/webp", 0.78);
      });
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
    // Canvas encoding can finish after the author has left this pack.
    if (signal.aborted || !blob || blob.type !== "image/webp" || blob.size === 0 || blob.size > THUMB_MAX_BYTES) {
      return;
    }
    await fetch(`/api/packs/${encodeURIComponent(packId)}/thumb`, {
      method: "POST",
      headers: { "Content-Type": "image/webp" },
      body: blob,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
  } catch {
    // The gallery can still display the sheet and repair a missing thumbnail.
  }
}

interface PackExporterProps {
  packId: string;
  initialPack?: Partial<PackDetail> | null;
  justCompleted?: boolean;
  onStartNew?: () => void;
}

function PackLoading() {
  const copy = useCopy();
  return (
    <div role="status" className="mx-auto flex min-h-[60vh] max-w-5xl items-center justify-center px-4">
      <div className="flex items-center gap-2 text-sm font-extrabold text-[#645E78]">
        <Loader2 className="h-5 w-5 animate-spin text-[#FF6B6B]" />
        <span>{copy("Loading sticker pack...")}</span>
      </div>
    </div>
  );
}

export function PackExporter(props: PackExporterProps) {
  const copy = useCopy();
  const { data: session, isPending } = useSession();
  const owner = session?.user?.id;
  if (!owner) {
    if (isPending) return <PackLoading />;
    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
        <div className="sticker-card space-y-4 p-10 text-center">
          <h1 className="text-2xl font-black">{copy("Sign in to view your Sticker Packs")}</h1>
          <Link href="/auth" className="sticker-btn inline-flex bg-[#FF6B6B] px-6 py-2.5 text-sm font-extrabold">
            {copy("Sign In")}
          </Link>
        </div>
      </div>
    );
  }
  // PostgreSQL returns UUIDs in lowercase for both path and query-string links.
  const packId = isValidUuid(props.packId) ? props.packId.toLowerCase() : props.packId;
  return <PackWorkspace key={owner} {...props} packId={packId} assetOwner={owner} />;
}

function PackWorkspace({
  packId,
  initialPack,
  justCompleted = false,
  onStartNew,
  assetOwner,
}: PackExporterProps & { assetOwner: string }) {
  const copy = useCopy();
  const locale = useLocale();
  const isZh = locale === "zh";
  // Local encoders can finish after sign-out, even when the network requests were aborted.
  const viewerActive = useRef(false);
  useLayoutEffect(() => {
    viewerActive.current = true;
    return () => { viewerActive.current = false; };
  }, []);

  const triggerDownload = useCallback((blob: Blob, filename: string) => {
    if (!viewerActive.current) return;
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    try {
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
    } finally {
      a.remove();
      // Give the browser time to start reading the file before releasing it.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }, []);

  const matchingInitialPack = useMemo(
    () => parsePackDetail(initialPack, packId, assetOwner),
    [initialPack, packId, assetOwner]
  );
  const initialPackRef = useRef<PackDetail | null>(matchingInitialPack);
  initialPackRef.current = matchingInitialPack;
  const initialPackKey = matchingInitialPack
    ? `${matchingInitialPack.id}:${matchingInitialPack.status}:${matchingInitialPack.masterImageUrl ?? ""}`
    : null;

  const [pack, setPack] = useState<PackDetail | null>(() => matchingInitialPack);
  const [loading, setLoading] = useState(() => matchingInitialPack === null);
  const [loadError, setLoadError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [failedSheetUrl, setFailedSheetUrl] = useState<string | null>(null);

  // Canvas & slicing controls
  const [removeBackground, setRemoveBackground] = useState(false);
  const [softMatte, setSoftMatte] = useState(true);
  const [protectMaterials, setProtectMaterials] = useState(true);
  const [tolerance, setTolerance] = useState(32);
  const [whiteBorderPx, setWhiteBorderPx] = useState(0);
  const [smartSeam, setSmartSeam] = useState(true);
  const [autoCenter, setAutoCenter] = useState(true);
  const [cellAdjustments, setCellAdjustments] = useState<Record<number, CellAdjustment>>({});

  // Caption overlay
  const [overlayEnabled, setOverlayEnabled] = useState(false);
  const [overlayStyle, setOverlayStyle] = useState<CaptionOverlayOptions["style"]>("bold-pop");
  const [overlayPosition, setOverlayPosition] = useState<CaptionOverlayOptions["position"]>("bottom");
  const [overlayFontId, setOverlayFontId] = useState<CaptionFontId>(DEFAULT_CAPTION_FONT_ID);
  const [overlayCaptions, setOverlayCaptions] = useState<string[]>(() =>
    matchingInitialPack ? matchingInitialPack.slotsConfig.map((s) => s.caption) : []
  );

  // Preview
  const [previewBg, setPreviewBg] = useState<PreviewBg>("wechat");
  const [chatDark, setChatDark] = useState(false);
  const [selectedChatIndex, setSelectedChatIndex] = useState(0);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const cutoutButton = useRef<HTMLButtonElement>(null);
  const captionButton = useRef<HTMLButtonElement>(null);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const cutoutPanelId = useId();
  const captionPanelId = useId();
  const [polishIndex, setPolishIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!openPopover) return;
    const trigger = openPopover === "cutout" ? cutoutButton : captionButton;
    const listeners = new AbortController();
    const { signal } = listeners;

    function dismissOutside(event: Event) {
      const target = event.target;
      if (!(target instanceof Node) || trigger.current?.contains(target) || settingsPanel.current?.contains(target)) return;
      setOpenPopover(null);
    }

    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      setOpenPopover(null);
      // A focused button can still be hidden behind the sticky header.
      trigger.current?.focus({ preventScroll: true });
      trigger.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, { signal });
    // A tap on plain text may not click, and an assistive click may have no pointer event.
    document.addEventListener("pointerdown", dismissOutside, { capture: true, signal });
    document.addEventListener("click", dismissOutside, { capture: true, signal });
    document.addEventListener("focusin", dismissOutside, { capture: true, signal });
    return () => listeners.abort();
  }, [openPopover]);

  // Export mode & store pack state
  const [exportMode, setExportMode] = useState<ExportMode>("chat");
  const [hasOpenedStore, setHasOpenedStore] = useState(false);
  const [storePlatform, setStorePlatform] = useState<StorePlatformId>(
    () => getMarketProfile(locale).defaultExportPlatform
  );
  const platformOrder = useMemo(() => getOrderedPlatformsForLocale(locale), [locale]);
  const [discordMode, setDiscordMode] = useState<DiscordMode>("emoji");
  const [coverCellIndex, setCoverCellIndex] = useState(0);
  const [iconCellIndex, setIconCellIndex] = useState(0);
  const [iconHeadCrop, setIconHeadCrop] = useState(true);
  const [iconFocusX, setIconFocusX] = useState(0);
  const [iconFocusY, setIconFocusY] = useState(0);
  const [iconZoom, setIconZoom] = useState(1.1);
  const [bannerCells, setBannerCells] = useState<[number, number, number]>(() =>
    matchingInitialPack?.gridSize === "4x4" ? [0, 4, 6] : [0, 1, 2]
  );
  const [bannerTemplateId, setBannerTemplateId] = useState<BannerTemplateId>("sunny-pop");
  const [includeAppreciation, setIncludeAppreciation] = useState(true);
  const [rewardGuideCells, setRewardGuideCells] = useState<[number, number]>(() =>
    matchingInitialPack?.gridSize === "4x4" ? [0, 5] : [0, 1]
  );
  const [rewardThanksCellIndex, setRewardThanksCellIndex] = useState(() =>
    matchingInitialPack?.gridSize === "4x4" ? 6 : 2
  );
  const [rewardTemplateId, setRewardTemplateId] = useState<BannerTemplateId>("warm-stage");
  const [aiAssets, setAiAssets] = useState<Partial<Record<StoreAssetKind, string>>>({});
  const [failedAssetUrls, setFailedAssetUrls] = useState<Partial<Record<StoreAssetKind, string>> | null>(null);
  const [aiChoices, setAiChoices] = useState<Partial<Record<StoreAssetKind, boolean>>>({});
  const [pendingAssetKind, setPendingAssetKind] = useState<StoreAssetKind | null>(null);
  const useAiCover = aiChoices.cover ?? Boolean(aiAssets.cover);
  const useAiIcon = aiChoices.icon ?? Boolean(aiAssets.icon);
  const useAiBanner = aiChoices.banner ?? Boolean(aiAssets.banner);
  const useAiRewardGuide = aiChoices.reward_guide ?? Boolean(aiAssets.reward_guide);
  const useAiRewardThanks = aiChoices.reward_thanks ?? Boolean(aiAssets.reward_thanks);
  const activeStoreSpec = STORE_PLATFORM_SPECS[storePlatform];
  const waitingForStoreAsset = Boolean(
    (pendingAssetKind === "cover" && useAiCover && activeStoreSpec.cover) ||
    (pendingAssetKind === "icon" && useAiIcon && activeStoreSpec.icon) ||
    (pendingAssetKind === "banner" && useAiBanner && activeStoreSpec.banner) ||
    (pendingAssetKind === "reward_guide" && useAiRewardGuide && includeAppreciation && activeStoreSpec.rewardGuide) ||
    (pendingAssetKind === "reward_thanks" && useAiRewardThanks && includeAppreciation && activeStoreSpec.rewardThanks)
  );
  const [assetQuote, setAssetQuote] = useState<{ packId: string; creditCost: number | null } | null>(null);
  const currentAssetQuote = assetQuote?.packId === packId ? assetQuote : null;

  const [stickers, setStickers] = useState<ProcessedSticker[]>([]);
  const [gridFailed, setGridFailed] = useState(false);
  const [gridAttempt, setGridAttempt] = useState(0);
  const [stickerOrder, setStickerOrder] = useState<number[]>(() =>
    defaultStickerOrder(matchingInitialPack?.gridSize === "4x4" ? 16 : 9)
  );
  const [draggingPos, setDraggingPos] = useState<number | null>(null);
  const [dragOverPos, setDragOverPos] = useState<number | null>(null);
  const draggingPosRef = useRef<number | null>(null);
  const mousePress = useRef<{ card: HTMLDivElement; cell: number; x: number; y: number } | null>(null);
  const pointerDragRef = useRef<{
    pointerId: number;
    fromPos: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const suppressDragClickRef = useRef(false);
  const bindTouchHandle = useCallback((handle: HTMLSpanElement | null) => {
    if (!handle) return;
    // A native fling can consume the next tap even with touch-action: none.
    // React's passive touch listeners cannot cancel it. Limit this to active handle drags.
    function preventFling(event: TouchEvent) {
      if (pointerDragRef.current?.active && event.cancelable) event.preventDefault();
    }
    handle.addEventListener("touchmove", preventFling, { passive: false });
    return () => handle.removeEventListener("touchmove", preventFling);
  }, []);
  const [loadedSheet, setLoadedSheet] = useState<{ url: string; w: number; h: number } | null>(null);
  const [sliceWork, setSliceWork] = useState<"artwork" | "frame" | null>(null);
  const slicing = sliceWork !== null;
  const pendingZip = useRef(false);
  const [exportingZip, setExportingZip] = useState(false);
  const [lastStoreResult, setLastStoreResult] = useState<StoreExportResult | null>(null);
  const [storeExportError, setStoreExportError] = useState<{ id: number; message: string } | null>(null);
  const storeRevision = useRef(0);
  // Share can fall back to a download after an await. Check the live set at
  // the entry point and give React a snapshot for the grid and dialog.
  const pendingDownloads = useRef(new Set<string>());
  const [downloadingKeys, setDownloadingKeys] = useState<ReadonlySet<string>>(() => new Set<string>());
  const downloadRevision = useRef(0);
  const [downloadErrors, setDownloadErrors] = useState<ReadonlyMap<string, DownloadError> | null>(null);
  const [stickerFeedback, setStickerFeedback] = useState<StickerFeedback | null>(null);
  const actionError = stickerFeedback?.kind === "error" ? stickerFeedback : null;
  const stickerError = actionError?.row === "zip" ? null : actionError;
  const downloadedKey = stickerFeedback?.kind === "saved" ? stickerFeedback.key : null;
  const copiedIndex = stickerFeedback?.kind === "copied" ? stickerFeedback.index : null;
  const [suggestCopy, setSuggestCopy] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const stickerAction = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const clearPress = () => { mousePress.current = null; };
    // A press can end outside the grid without ever starting a drag.
    window.addEventListener("mouseup", clearPress, { capture: true, signal: controller.signal });
    window.addEventListener("blur", clearPress, { signal: controller.signal });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    // WebKit can construct a PNG item even when supports() reports false.
    // Use that hint for the initial tip only. Let the user try the actual write.
    setSuggestCopy(canWriteClipboardItems() && ClipboardItem.supports?.("image/png") !== false);
    setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);

  useEffect(() => {
    if (justCompleted) {
      window.scrollTo({ top: 0 });
    }
  }, [justCompleted]);

  const copyRef = useRef(copy);
  copyRef.current = copy;

  // Track which packId the current overlayCaptions belong to so switching packId
  // resets captions cleanly before applyPackDetail populates the new pack's slots.
  const captionsPackIdRef = useRef<string>(packId);

  // Fetch pack details (and poll ONLY while status is PENDING or PROCESSING)
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    let hasLoadedPack = false;
    let consecutivePollErrors = 0;
    const MAX_TRANSIENT_POLL_ERRORS = 5;

    function applyPackDetail(nextPack: PackDetail) {
      hasLoadedPack = true;
      consecutivePollErrors = 0;
      setPack(nextPack);
      const isNewPack = captionsPackIdRef.current !== nextPack.id;
      captionsPackIdRef.current = nextPack.id;
      setOverlayCaptions((prev) =>
        !isNewPack && prev.length > 0 ? prev : nextPack.slotsConfig.map((s) => s.caption)
      );
      if (nextPack.gridSize === "4x4") {
        setBannerCells((prev) =>
          prev[0] === 0 && prev[1] === 1 && prev[2] === 2 ? [0, 4, 6] : prev
        );
        setRewardGuideCells((prev) =>
          prev[0] === 0 && prev[1] === 1 ? [0, 5] : prev
        );
        setRewardThanksCellIndex((prev) => (prev === 2 ? 6 : prev));
      }
      setLoadError(null);
      setLoading(false);
    }

    function showLoadError(error: unknown, retryable = true) {
      setLoadError({
        message: errorCopy(copyRef.current, error, "Failed to load pack. Please try again."),
        retryable,
      });
      setLoading(false);
    }

    async function fetchPack() {
      if (!isValidUuid(packId)) {
        showLoadError("Sticker pack not found", false);
        return;
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      try {
        const res = await fetch(`/api/packs/${encodeURIComponent(packId)}`, { signal, cache: "no-store" });
        signal.throwIfAborted();
        if (res.status === 401 || res.status === 404 || res.status === 410) {
          showLoadError(res.status === 401 ? "Unauthorized" : "Sticker pack not found", false);
          return;
        }
        if (!res.ok) throw new Error("Failed to load pack");
        const data = await res.json();
        signal.throwIfAborted();
        const detail = data && typeof data === "object" && "pack" in data
          ? parsePackDetail(data.pack, packId, assetOwner)
          : null;
        if (!detail) {
          showLoadError("Invalid pack detail");
          return;
        }
        // Studio starts loading its sheet before the initial pack effect runs.
        // Only a fresh detail read should clear an already reported image failure.
        setFailedSheetUrl(null);
        applyPackDetail(detail);

        if (detail.status === "PENDING" || detail.status === "PROCESSING") {
          timer = setTimeout(fetchPack, 2500);
        }
      } catch (err) {
        if (!active) return;
        // A stalled poll has already spent its full deadline. Offer Retry immediately.
        if (!signal.aborted && hasLoadedPack && consecutivePollErrors < MAX_TRANSIENT_POLL_ERRORS) {
          consecutivePollErrors++;
          const delay = Math.min(8000, 2500 * consecutivePollErrors);
          timer = setTimeout(fetchPack, delay);
          return;
        }
        showLoadError(err);
      }
    }

    const currentInitialPack = initialPackKey && loadAttempt === 0 ? initialPackRef.current : null;
    if (currentInitialPack) {
      applyPackDetail(currentInitialPack);
      if (
        currentInitialPack.status === "PENDING" ||
        currentInitialPack.status === "PROCESSING"
      ) {
        timer = setTimeout(fetchPack, 2500);
      }
    } else {
      setLoading(true);
      // A session change or React's strict-mode remount can discard this viewer immediately.
      queueMicrotask(() => {
        if (active) void fetchPack();
      });
    }

    return () => {
      active = false;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [packId, assetOwner, initialPackKey, loadAttempt]);

  const packGridCount = (pack?.gridSize ?? "3x3") === "4x4" ? 16 : 9;
  useEffect(() => {
    setStickerOrder((prev) =>
      prev.length === packGridCount ? normalizeStickerOrder(prev, packGridCount) : defaultStickerOrder(packGridCount)
    );
    const maxIdx = packGridCount - 1;
    setCoverCellIndex((prev) => Math.max(0, Math.min(maxIdx, prev)));
    setIconCellIndex((prev) => Math.max(0, Math.min(maxIdx, prev)));
    setBannerCells((prev) => [
      Math.max(0, Math.min(maxIdx, prev[0])),
      Math.max(0, Math.min(maxIdx, prev[1])),
      Math.max(0, Math.min(maxIdx, prev[2])),
    ]);
    setRewardGuideCells((prev) => [
      Math.max(0, Math.min(maxIdx, prev[0])),
      Math.max(0, Math.min(maxIdx, prev[1])),
    ]);
    setRewardThanksCellIndex((prev) => Math.max(0, Math.min(maxIdx, prev)));
  }, [packId, packGridCount]);

  // Reset custom order, per-cell adjustments, and overlay captions whenever switching to a different pack
  const prevPackIdRef = useRef(packId);
  useEffect(() => {
    if (prevPackIdRef.current !== packId) {
      prevPackIdRef.current = packId;
      const nextInitial = initialPackRef.current;
      const nextCount = (nextInitial?.gridSize ?? "3x3") === "4x4" ? 16 : 9;
      setStickerOrder(defaultStickerOrder(nextCount));
      setOverlayCaptions(
        nextInitial ? nextInitial.slotsConfig.map((s) => s.caption) : []
      );
      setCoverCellIndex(0);
      setIconCellIndex(0);
      setBannerCells(nextCount === 16 ? [0, 4, 6] : [0, 1, 2]);
      setIncludeAppreciation(true);
      setRewardGuideCells(nextCount === 16 ? [0, 5] : [0, 1]);
      setRewardThanksCellIndex(nextCount === 16 ? 6 : 2);
      setRewardTemplateId("warm-stage");
      setAssetQuote(null);
      setFailedAssetUrls(null);
      setAiAssets({});
      setAiChoices({});
      setCellAdjustments({});
      setOpenPopover(null);
      setPolishIndex(null);
      setDraggingPos(null);
      setDragOverPos(null);
      draggingPosRef.current = null;
      mousePress.current = null;
      pointerDragRef.current = null;
      suppressDragClickRef.current = false;
    }
  }, [packId]);

  // Lazily load previously generated AI store assets only when entering Store mode,
  // avoiding unnecessary R2 list ops in default Quick Chat mode and caching per packId.
  useEffect(() => {
    if (exportMode !== "store" || pack?.id !== packId || currentAssetQuote) return;
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    async function fetchAssets() {
      try {
        const res = await fetch(`/api/packs/${encodeURIComponent(packId)}/assets`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) throw new Error("Store assets unavailable");
        const { assets, creditCost } = (await res.json()) as {
          assets: Partial<Record<StoreAssetKind, string>>;
          creditCost: number;
        };
        if (!active) return;
        if (
          !Number.isSafeInteger(creditCost) || creditCost <= 0 ||
          !assets || typeof assets !== "object" || Array.isArray(assets) ||
          Object.values(assets).some((url) => typeof url !== "string" || !url.trim())
        ) {
          throw new Error("Invalid store asset listing");
        }
        // Only replace a failed URL if it is still the one we tried to refresh.
        // A generation or a recovered receipt can finish while this list is in flight.
        setAiAssets((current) => {
          const next = { ...assets, ...current };
          if (!failedAssetUrls) return next;
          for (const kind of Object.keys(failedAssetUrls) as StoreAssetKind[]) {
            if (assets[kind] && current[kind] === failedAssetUrls[kind]) next[kind] = assets[kind];
          }
          return next;
        });
        setFailedAssetUrls(null);
        setAssetQuote({ packId, creditCost });
      } catch {
        if (active) setAssetQuote({ packId, creditCost: null });
      } finally {
        window.clearTimeout(timeout);
      }
    }
    fetchAssets();
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [exportMode, packId, pack?.id, currentAssetQuote, failedAssetUrls]);

  const packStatus = pack?.status ?? null;
  const masterImageUrl = pack?.masterImageUrl === failedSheetUrl ? null : pack?.masterImageUrl ?? null;

  const masterDims = loadedSheet?.url === masterImageUrl ? loadedSheet : null;

  // Share the slicer's image. Only the Studio that opened this sheet warms its thumbnail.
  const thumbnailPackId = initialPackKey && pack?.id === packId ? packId : null;
  useLayoutEffect(() => {
    if (packStatus !== "COMPLETED" || !masterImageUrl) {
      setLoadedSheet(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    loadStickerImage(masterImageUrl)
      .then((img) => {
        if (signal.aborted) return;
        setLoadedSheet({ url: masterImageUrl, w: img.naturalWidth, h: img.naturalHeight });
        if (thumbnailPackId) void uploadPackThumbFromImage(thumbnailPackId, img, signal);
      })
      .catch(() => {
        if (!signal.aborted) setFailedSheetUrl(masterImageUrl);
      });
    return () => controller.abort();
  }, [packStatus, masterImageUrl, thumbnailPackId]);

  const gridSize = pack?.gridSize ?? '3x3';
  const pixelEdges = softMatte && pack?.styleId === 'pixel-retro';
  const clayPack = pack?.styleId === '3d-blindbox';
  const protectPaleColors = clayPack && protectMaterials;
  const resolvedOverlayFont = useMemo(
    () => resolveEffectiveCaptionFont(overlayFontId, pack?.styleId ?? ""),
    [overlayFontId, pack?.styleId]
  );
  const sliceOptions = useMemo<SliceOptions>(() => ({
    gridSize,
    matteMode: softMatte ? 'coverage' : 'classic',
    protectPaleColors,
    pixelEdges,
    removeBackground,
    tolerance,
    whiteBorderPx,
    smartSeam,
    autoCenter,
    cellAdjustments,
    captionOverlay: overlayEnabled
      ? {
          enabled: true,
          style: overlayStyle,
          position: overlayPosition,
          fontId: resolvedOverlayFont.id,
          fontFamily: resolvedOverlayFont.cssFontFamily,
          fontWeight: resolvedOverlayFont.fontWeight,
          fontItalic: resolvedOverlayFont.italic,
          captions: overlayCaptions,
        }
      : undefined,
  }), [gridSize, softMatte, protectPaleColors, pixelEdges, removeBackground, tolerance, whiteBorderPx, smartSeam,
    autoCenter, cellAdjustments, overlayEnabled, overlayStyle, overlayPosition, resolvedOverlayFont, overlayCaptions]);

  // Invalidate both the displayed result and any encoder still working on older settings.
  useLayoutEffect(() => {
    storeRevision.current++;
    setLastStoreResult(null);
    setStoreExportError(null);
  }, [
    packId,
    masterImageUrl,
    sliceOptions,
    stickerOrder,
    storePlatform,
    discordMode,
    coverCellIndex,
    iconCellIndex,
    iconHeadCrop,
    iconFocusX,
    iconFocusY,
    iconZoom,
    bannerCells,
    bannerTemplateId,
    includeAppreciation,
    rewardGuideCells,
    rewardThanksCellIndex,
    rewardTemplateId,
    waitingForStoreAsset,
    useAiCover && aiAssets.cover,
    useAiIcon && aiAssets.icon,
    useAiBanner && aiAssets.banner,
    useAiRewardGuide && aiAssets.reward_guide,
    useAiRewardThanks && aiAssets.reward_thanks,
  ]);

  const storeTarget = useMemo(
    () => getStoreStickerTarget({ platform: storePlatform, discordMode }),
    [storePlatform, discordMode]
  );
  const previewTarget = exportMode === "store" ? storeTarget : null;
  const prevPreviewRef = useRef<{
    masterImageUrl: string;
    target: typeof previewTarget;
    options: SliceOptions;
    stickers: ProcessedSticker[];
    invalid?: boolean;
  } | null>(null);

  // Invalidate late feedback on edits or mode changes. Reordering keeps the same cell.
  useLayoutEffect(() => {
    stickerAction.current++;
    setStickerFeedback(null);
    downloadRevision.current++;
    setDownloadErrors(null);
  }, [packId, masterImageUrl, polishIndex, sliceOptions, previewTarget, gridAttempt]);

  function retryGrid() {
    setGridAttempt((n) => n + 1);
  }

  function handleThumbnailError(sticker: ProcessedSticker) {
    const prev = prevPreviewRef.current;
    if (prev?.stickers[sticker.index] !== sticker) return;
    discardCachedPreviewUrl(sticker.dataUrl);
    prev.invalid = true;
    setGridFailed(true);
  }

  // Release any active preview object URLs when PackExporter unmounts
  useEffect(() => {
    return () => {
      const current = prevPreviewRef.current;
      if (current) {
        revokeStickerPreviews(current.stickers);
        prevPreviewRef.current = null;
      }
    };
  }, []);

  // Mark the grid busy before painting a new output mode with the previous
  // thumbnails. Actual slicing stays deferred and incremental for single edits.
  useLayoutEffect(() => {
    if (packStatus !== "COMPLETED" || !masterImageUrl) return;
    // A deferred slice must not start a second request after the sheet timed out.
    if (!masterDims) {
      setSliceWork("artwork");
      return;
    }
    const prev = prevPreviewRef.current;
    const changed = prev?.masterImageUrl === masterImageUrl
      ? computeDirtyPreviewCells(prev.options, sliceOptions)
      : "all";
    const sameArtwork = Array.isArray(changed) && changed.length === 0;
    const dirty = prev?.target === previewTarget && !prev.invalid ? changed : "all";
    setGridFailed(false);
    if (sameArtwork && dirty !== "all") {
      setSliceWork(null);
      return;
    }

    // Changing the grid's frame alone must not restart GIFs or cancel a story ZIP.
    setSliceWork(sameArtwork ? "frame" : "artwork");
    let cancelled = false;

    // When the polish modal is open, give its 60ms single-cell preview priority and delay
    // background grid thumbnail refresh slightly so dragging sliders doesn't double-encode.
    const debounceMs = polishIndex !== null ? 300 : prev?.masterImageUrl === masterImageUrl ? 150 : 0;
    const timeout = setTimeout(async () => {
      try {
        let nextStickers: ProcessedSticker[];
        let newlyCreated: ProcessedSticker[];
        let replacedUrls: string[] = [];

        if (dirty === "all" || !prev || prev.masterImageUrl !== masterImageUrl) {
          newlyCreated = await sliceStickerPreview(masterImageUrl, sliceOptions, previewTarget);
          nextStickers = newlyCreated;
          replacedUrls = prev ? prev.stickers.map((s) => s.dataUrl) : [];
        } else {
          newlyCreated = await sliceStickerPreviewCells(masterImageUrl, sliceOptions, dirty, previewTarget);
          const merged = [...prev.stickers];
          for (const item of newlyCreated) {
            const old = merged[item.index];
            if (old) replacedUrls.push(old.dataUrl);
            merged[item.index] = item;
          }
          nextStickers = merged;
        }

        if (cancelled) {
          revokeStickerPreviews(newlyCreated);
          return;
        }

        prevPreviewRef.current = {
          masterImageUrl,
          target: previewTarget,
          options: sliceOptions,
          stickers: nextStickers,
        };
        setGridFailed(false);
        setStickers(nextStickers);
        for (const oldUrl of replacedUrls) {
          revokePreviewUrl(oldUrl);
        }
      } catch {
        if (!cancelled) setGridFailed(true);
      } finally {
        if (!cancelled) setSliceWork(null);
      }
    }, debounceMs);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [packStatus, masterImageUrl, masterDims, sliceOptions, polishIndex, previewTarget, gridAttempt]);

  function toggleTransparentBackground(next: boolean) {
    setRemoveBackground(next);
    setPreviewBg((cur) => {
      if (next && cur === "wechat") return "checker";
      if (!next && cur === "checker") return "wechat";
      return cur;
    });
  }

  function chooseAssetSource(kind: StoreAssetKind, useAi: boolean) {
    setAiChoices((current) => current[kind] === useAi ? current : { ...current, [kind]: useAi });
  }

  const handleAssetGenerated = useCallback((kind: StoreAssetKind, imageUrl: string) => {
    if (prevPackIdRef.current !== packId) return;
    setAiAssets((prev) => ({ ...prev, [kind]: imageUrl }));
    void fetchCreditsBalanceSummary({ userId: assetOwner, force: true });
  }, [packId, assetOwner]);

  function handleEnterStoreMode() {
    setHasOpenedStore(true);
    setExportMode("store");
    if (STORE_PLATFORM_SPECS[storePlatform].requiresTransparency && !removeBackground) {
      toggleTransparentBackground(true);
    }
  }

  function handleChangeStorePlatform(nextPlatform: StorePlatformId) {
    setStorePlatform(nextPlatform);
    if (STORE_PLATFORM_SPECS[nextPlatform].requiresTransparency && !removeBackground) {
      toggleTransparentBackground(true);
    }
  }

  function getSingleExportPreset(): ExportPreset {
    if (exportMode === "chat") return "original";
    if (storePlatform === "discord") {
      return discordMode === "sticker" ? "discord-sticker" : "discord";
    }
    return storePlatform;
  }

  function reportStoreExportError(message: string) {
    // Reveal repeated failures even when retrying the same draft.
    setStoreExportError((previous) => ({ id: (previous?.id ?? 0) + 1, message }));
  }

  function downloadStoreZip(result: StoreExportResult, revision = storeRevision.current) {
    try {
      triggerDownload(result.blob, result.filename);
    } catch {
      if (revision === storeRevision.current) {
        reportStoreExportError(copy("Could not start the download. Please try again."));
      }
      return false;
    }
    if (revision === storeRevision.current) setStoreExportError(null);
    return true;
  }

  async function handleExportZip() {
    // The active button stays focusable. Guard repeat activations even before
    // React commits the busy state to both ZIP buttons.
    if (!pack?.masterImageUrl || pendingZip.current || slicing || (exportMode === "store" && waitingForStoreAsset)) return;
    pendingZip.current = true;
    const revision = storeRevision.current;
    const action = beginStickerAction({ row: "zip" });
    setExportingZip(true);
    try {
      const effectiveOrder = normalizeStickerOrder(stickerOrder, packGridCount);

      if (exportMode === "store") {
        // Quick Chat can export a separate file while this draft is still valid.
        setLastStoreResult(null);
        setStoreExportError(null);
        const result = await exportStoreSubmissionZip({
          packId: pack.id,
          masterImageUrl: pack.masterImageUrl,
          gridSize: pack.gridSize,
          sliceOptions,
          platform: storePlatform,
          discordMode,
          coverCellIndex,
          iconCellIndex,
          iconHeadCrop,
          iconFocusX,
          iconFocusY,
          iconZoom,
          bannerCells,
          bannerTemplateId,
          useAiCover,
          useAiIcon,
          useAiBanner,
          aiCoverUrl: aiAssets.cover,
          aiIconUrl: aiAssets.icon,
          aiBannerUrl: aiAssets.banner,
          includeAppreciation,
          rewardGuideCells,
          rewardThanksCellIndex,
          rewardTemplateId,
          useAiRewardGuide,
          useAiRewardThanks,
          aiRewardGuideUrl: aiAssets.reward_guide,
          aiRewardThanksUrl: aiAssets.reward_thanks,
          cellOrder: effectiveOrder,
        });
        // Honor the requested download even if the user has since changed platforms.
        if (result.allWithinLimits && !downloadStoreZip(result, revision)) return;
        if (storeRevision.current === revision) setLastStoreResult(result);
      } else {
        const captionsForNames = overlayEnabled
          ? overlayCaptions
          : pack.slotsConfig.map((s) => s.caption);
        const zipBlob = await exportStickerPackZip(
          pack.masterImageUrl,
          sliceOptions,
          "original",
          captionsForNames,
          effectiveOrder
        );
        triggerDownload(
          zipBlob,
          `${BRAND.downloadPrefix}_${pack.gridSize}_png_${pack.id.slice(0, 6)}.zip`
        );
      }
    } catch (err) {
      const message = errorCopy(copy, err, "ZIP export failed. Please try again.");
      if (exportMode === "chat") action.fail(message);
      else if (storeRevision.current === revision) reportStoreExportError(message);
    } finally {
      pendingZip.current = false;
      setExportingZip(false);
    }
  }

  const renderDownload = useCallback(async (index: number) => {
    if (!masterImageUrl) throw new Error('Missing master image');
    if (exportMode === 'store') {
      const file = await renderStoreStickerFile({ masterImageUrl, sliceOptions, platform: storePlatform, discordMode }, index);
      if (file.blob.size > file.maxBytes) throw new DisplayError("This sticker exceeds the platform file limit ({value0} / {value1} bytes). Reduce the border or save a native PNG instead.", { value0: file.blob.size, value1: file.maxBytes });
      return file;
    }
    return exportSingleStickerFile(masterImageUrl, index, sliceOptions, 'original');
  }, [masterImageUrl, sliceOptions, exportMode, storePlatform, discordMode]);

  function singleKey(index: number, native: boolean) {
    return `${packId}:${index}:${native ? 'original' : getSingleExportPreset()}`;
  }

  function beginStickerAction(target: StickerActionTarget | { fileKey: string }) {
    const id = ++stickerAction.current;
    setStickerFeedback(null);
    if ("fileKey" in target) {
      // Overlapping saves can fail independently. A retry clears just that
      // file, while a new, unrelated batch replaces the previous feedback.
      const concurrent = pendingDownloads.current.size > 0;
      setDownloadErrors(previous => {
        if (!previous?.has(target.fileKey)) return concurrent ? previous : null;
        const next = new Map(previous);
        next.delete(target.fileKey);
        return next.size ? next : null;
      });
    } else {
      downloadRevision.current++;
      setDownloadErrors(null);
    }
    const revision = downloadRevision.current;
    const current = () => viewerActive.current && stickerAction.current === id;
    return {
      current,
      success(result: StickerSuccess) {
        if (!current()) return;
        setStickerFeedback(result);
        setTimeout(() => setStickerFeedback(prev => prev === result ? null : prev), 1500);
      },
      fail(message: string) {
        if ("fileKey" in target) {
          if (!viewerActive.current || revision !== downloadRevision.current) return;
          // An older file must not scroll the user away from the latest action.
          const error = { id, message, reveal: current() };
          setDownloadErrors(previous => new Map(previous).set(target.fileKey, error));
        } else if (current()) {
          setStickerFeedback({ kind: "error", id, ...target, message });
        }
      },
    };
  }

  async function handleDownloadSingle(
    index: number,
    native = false,
    shareFallback?: {
      action: ReturnType<typeof beginStickerAction>;
      file: Awaited<ReturnType<typeof renderDownload>>;
    }
  ) {
    if (!pack?.masterImageUrl) return;
    const key = singleKey(index, native);
    const pending = pendingDownloads.current;
    if (pending.has(key)) return;
    const action = shareFallback?.action ?? beginStickerAction({ fileKey: key });
    pending.add(key);
    setDownloadingKeys(new Set(pending));
    try {
      const { blob, ext } = shareFallback?.file ?? (native
        ? await exportSingleStickerFile(pack.masterImageUrl, index, sliceOptions, 'original')
        : await renderDownload(index));
      const suffix = native ? 'original' : getSingleExportPreset();
      const exportNumber = displayPositionOfCell(stickerOrder, index) + 1;
      triggerDownload(blob, `${BRAND.downloadPrefix}_${String(exportNumber).padStart(2, "0")}_${suffix}.${ext}`);
      action.success({ kind: "saved", key });
    } catch (err) {
      action.fail(errorCopy(copy, err, "Could not save this sticker. Please try again."));
    } finally {
      pending.delete(key);
      setDownloadingKeys(new Set(pending));
    }
  }

  async function handleCopySticker(index: number) {
    if (!pack?.masterImageUrl) return;
    const action = beginStickerAction({ row: "tools", index });
    try {
      if (!canWriteClipboardItems()) {
        setSuggestCopy(false);
        throw new DisplayError("Clipboard image copy is not supported in this browser; please download instead.");
      }
      const pngBlob = await exportSingleStickerPng(
        pack.masterImageUrl,
        index,
        sliceOptions,
        getSingleExportPreset()
      );
      if (!action.current()) return;
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      if (action.current()) setSuggestCopy(true);
      action.success({ kind: "copied", index });
    } catch (err) {
      action.fail(errorCopy(copy, err, "Failed to copy image"));
    }
  }

  async function handleShareSticker(index: number) {
    if (!pack?.masterImageUrl || !navigator.share) return;
    const action = beginStickerAction({ row: "tools", index });
    try {
      const rendered = await renderDownload(index);
      if (!action.current()) return;
      const { blob, ext } = rendered;
      const mimeType = ext === "webp" ? "image/webp" : "image/png";
      const exportNumber = displayPositionOfCell(stickerOrder, index) + 1;
      const file = new File(
        [blob],
        `${BRAND.downloadPrefix}_${String(exportNumber).padStart(2, "0")}.${ext}`,
        { type: mimeType }
      );
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        await handleDownloadSingle(index, false, { action, file: rendered });
        return;
      }
      await navigator.share({
        files: [file],
        title: copy("StickerJam Sticker"),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      action.fail(errorCopy(copy, err, "Share failed"));
    }
  }

  const totalCount = packGridCount;
  const effectiveStickerOrder = useMemo(
    () => normalizeStickerOrder(stickerOrder, totalCount), [stickerOrder, totalCount]
  );
  const orderedStickers = useMemo(() => {
    if (stickers.length === 0) return [];
    const byIndex = new Map(stickers.map((sticker) => [sticker.index, sticker]));
    const arranged = effectiveStickerOrder
      .map((cellIndex) => byIndex.get(cellIndex))
      .filter((item): item is ProcessedSticker => Boolean(item));
    return arranged.length === stickers.length ? arranged : stickers;
  }, [stickers, effectiveStickerOrder]);

  if (loading) return <PackLoading />;

  const missingSheet = pack?.status === "COMPLETED" && !masterImageUrl;
  if (loadError || !pack || missingSheet) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="sticker-card p-8 text-center space-y-4">
          <AlertCircle className="mx-auto h-10 w-10 text-[#EE5253]" />
          <p role="alert" className="font-black text-lg">
            {loadError?.message ?? (missingSheet ? copy("Sticker sheet unavailable.") : copy("Pack not found"))}
          </p>
          {(loadError?.retryable ?? missingSheet) && (
            <div>
              <button
                type="button"
                className="sticker-btn inline-flex items-center gap-2 bg-[#FFF3C4] px-5 py-2 text-sm font-extrabold"
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              >
                <RotateCcw className="h-4 w-4" />
                {copy("Retry")}
              </button>
            </div>
          )}
          <Link
            href="/packs"
            className="sticker-btn inline-flex items-center gap-2 bg-white px-5 py-2 text-sm font-extrabold"
          >
            <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" />
            <span>{copy("Back to My Packs")}</span>
          </Link>
        </div>
      </div>
    );
  }

  const style = getStylePresetById(pack.styleId);
  const themeDisplayName = isCustomThemeId(pack.themeId) ? copy("Custom") : copy(getThemeDisplayName(pack.themeId, false));
  const gridSide = pack.gridSize === '4x4' ? 4 : 3;
  const hasCustomOrder = !isDefaultStickerOrder(effectiveStickerOrder);

  function reorderSticker(fromPos: number, toPos: number) {
    if (fromPos === toPos) return;
    setStickerOrder((prev) => moveStickerInOrder(normalizeStickerOrder(prev, totalCount), fromPos, toPos));
  }

  function clearDragState() {
    draggingPosRef.current = null;
    pointerDragRef.current = null;
    setDraggingPos(null);
    setDragOverPos(null);
  }

  function findDropPositionAtPoint(clientX: number, clientY: number): number | null {
    if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return null;
    const target = document.elementFromPoint(clientX, clientY);
    const card = target?.closest<HTMLElement>("[data-sticker-position]");
    if (!card) return null;
    const parsed = Number.parseInt(card.dataset.stickerPosition ?? "", 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < totalCount ? parsed : null;
  }

  const downloadText = exportMode === "store"
    ? `${storeTarget.width}×${storeTarget.height} ${storeTarget.ext.toUpperCase()}`
    : copy("Native PNG");
  const downloadLabel = exportMode === "store" ? <bdi dir="ltr">{downloadText}</bdi> : downloadText;
  // A plain-text tooltip needs the Unicode equivalents of the label's LTR isolate.
  const downloadTitle = locale === "ar" && exportMode === "store" ? `\u2066${downloadText}\u2069` : downloadText;

  function downloadWarning(key: string, surface: "grid" | "dialog") {
    if (surface === "grid" && polishIndex !== null) return null;
    const error = downloadErrors?.get(key);
    return error && <ExportActionError key={error.id} message={error.message} reveal={error.reveal} compact={surface === "grid"} />;
  }

  function nativeAlternative(index: number, surface: "grid" | "dialog") {
    if (exportMode !== 'store') return null;
    const key = singleKey(index, true);
    const busy = downloadingKeys.has(key);
    return (
      <>
        <button type="button" onClick={() => handleDownloadSingle(index, true)} disabled={slicing || exportingZip}
          aria-disabled={busy || undefined} aria-busy={busy || undefined}
          className="w-full rounded-lg bg-[#E8FAF8] px-2 py-1.5 text-[11px] leading-tight font-bold text-[#0F605C] hover:bg-[#D4FAF4] hover:underline cursor-pointer disabled:opacity-60 aria-disabled:opacity-60 aria-disabled:cursor-wait">
          {downloadedKey === key ? copy("Saved native PNG") : copy("Save native PNG instead")}
        </button>
        {downloadWarning(key, surface)}
      </>
    );
  }

  const previewBgStyle: React.CSSProperties =
    previewBg === "checker"
      ? {
          backgroundImage:
            "linear-gradient(45deg, #e5e5e5 25%, transparent 25%), linear-gradient(-45deg, #e5e5e5 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e5e5 75%), linear-gradient(-45deg, transparent 75%, #e5e5e5 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
          backgroundColor: "#ffffff",
        }
      : previewBg === "dark"
        ? { backgroundColor: "#1E1B2E" }
        : { backgroundColor: "#EDEDED" };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 space-y-5 pb-20">
      {/* Celebratory Direct-Entry Banner when arriving straight from Studio generation */}
      {justCompleted && pack.status === "COMPLETED" && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#0F766E] bg-[#E8FAF8] px-4 py-2.5 text-xs sm:text-sm font-extrabold text-[#0F766E]"
          data-testid="generation-complete"
          role="status"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {copy("Sticker sheet generated. Once the stickers appear, you can copy, edit, or export them.")}
          </span>
          {onStartNew && (
            <button
              type="button"
              onClick={onStartNew}
              className="inline-flex items-center gap-1 rounded-full border border-[#0F766E] bg-white px-3 py-1 text-xs font-black text-[#0F766E] hover:bg-[#D4FAF4] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{copy("Create Another")}</span>
            </button>
          )}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/packs"
            className="inline-flex items-center gap-1 text-xs font-extrabold text-[#645E78] hover:text-[#1E1B2E]"
          >
            <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
            <span>{copy("Back to My Packs")}</span>
          </Link>
          <h1 className="text-2xl sm:text-3xl font-black flex items-center gap-2">
            <Scissors className="h-6 w-6 text-[#FF6B6B]" />
            <span>{copy("Slice, polish, and share anywhere.")}</span>
          </h1>
          <p className="text-xs font-bold text-[#645E78]">
            {pack.gridSize} ({copy("{value0} stickers", { value0: totalCount })}) · {style ? (copy(style.nameEn)) : pack.styleId} ·{" "}
            {themeDisplayName}
            {pack.status === "COMPLETED" && pack.masterImageUrl && (
              <span className="flex flex-wrap gap-x-3 tabular-nums">
                <span>
                  {copy("Sheet")}{" "}
                  <bdi dir="ltr" className="inline-block min-w-[10ch]">
                    {masterDims ? `${masterDims.w}×${masterDims.h}` : "…"}
                  </bdi>
                </span>
                <span>
                  {copy("Each cell ≈")}{" "}
                  <bdi dir="ltr" className="inline-block min-w-[12ch] whitespace-nowrap">
                    {masterDims ? `${Math.round(masterDims.w / gridSide)}×${Math.round(masterDims.h / gridSide)} px` : "…"}
                  </bdi>
                </span>
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {pack.masterImageUrl && (
            <a
              href={pack.masterImageUrl}
              download={`${BRAND.downloadPrefix}_sheet_${pack.id.slice(0, 6)}.${masterSheetFileExtension(pack.masterImageUrl)}`}
              target="_blank"
              rel="noreferrer"
              className="sticker-btn inline-flex items-center gap-2 bg-white px-4 py-2 text-xs font-extrabold"
            >
              <ImageIcon className="h-4 w-4" />
              <span>{copy("Save Sheet")}</span>
            </a>
          )}
        </div>
      </div>

      {/* Pending / Failed States */}
      {(pack.status === "PENDING" || pack.status === "PROCESSING") && (
        <div className="sticker-card p-10 text-center space-y-3">
          <Loader2 className="mx-auto h-10 w-10 animate-spin text-[#FF6B6B]" />
          <h2 className="text-xl font-black">
            {copy("Generating your HD 1:1 sticker sheet...")}
          </h2>
          <p className="text-xs font-medium text-[#645E78]">
            {copy("Keep this page open; results appear automatically.")}
          </p>
        </div>
      )}

      {pack.status === "FAILED" && (
        <div className="sticker-card border-[#EE5253] bg-[#FFF0F0] p-8 text-center space-y-2">
          <AlertCircle className="mx-auto h-9 w-9 text-[#EE5253]" />
          <h2 className="text-lg font-black text-[#EE5253]">
            {copy("Generation Failed (Credits Auto-Refunded)")}
          </h2>
          {pack.errorMessage && (
            <p className="text-xs font-bold text-[#EE5253]/80">{errorCopy(copy, pack.errorMessage, "Generation failed. Please try again; your credits have been refunded.")}</p>
          )}
        </div>
      )}

      {pack.status === "COMPLETED" && pack.masterImageUrl && (
        <StoryWorkshop
          key={pack.id}
          initialMode={getThemePackById(pack.themeId)?.storyMode}
          stickerOrder={effectiveStickerOrder}
          masterImageUrl={pack.masterImageUrl}
          sliceOptions={sliceOptions}
          stickers={orderedStickers}
          slicing={sliceWork === "artwork"}
          downloadPrefix={`${BRAND.downloadPrefix}_${pack.id.slice(0, 6)}`}
          onDownload={triggerDownload}
        />
      )}

      {/* Main Two-Column Workbench: Left Canvas + Right Export Drawer */}
      {pack.status === "COMPLETED" && pack.masterImageUrl && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_370px] items-start">
          {/* Left Canvas Column */}
          <div className="@container sticker-card p-4 sm:p-5 space-y-4">
            {/* Compact Canvas Toolbar */}
            <div className="@container relative flex flex-wrap items-center justify-between gap-2 border-b border-[#1E1B2E]/10 pb-3">
              <div className="flex flex-wrap items-center gap-2">
                {/* Pill 1: Cutout / Smart Seam */}
                <div className="@lg:relative">
                  <div className="sticker-split-button flex overflow-hidden rounded-full border-2 border-[#1E1B2E] bg-white">
                    <button
                      type="button"
                      aria-pressed={removeBackground}
                      onClick={() => toggleTransparentBackground(!removeBackground)}
                      className={`flex items-center gap-1.5 rounded-s-full px-3 py-1 text-xs font-extrabold cursor-pointer ${
                        removeBackground ? "bg-[#B8F2E6]" : "bg-white hover:bg-[#FFFDF7]"
                      }`}
                    >
                      <ToggleIndicator active={removeBackground} />
                      <span>{copy("Cutout")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenPopover((p) => (p === "cutout" ? null : "cutout"))}
                      className="flex scroll-mt-20 scroll-mb-2 items-center rounded-e-full border-s border-[#1E1B2E]/20 px-2 py-1 hover:bg-[#FFF3C4] cursor-pointer"
                      aria-label={copy("Cutout settings")}
                      ref={cutoutButton}
                      aria-expanded={openPopover === "cutout"}
                      aria-controls={openPopover === "cutout" ? cutoutPanelId : undefined}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {openPopover === "cutout" && (
                    <div
                      ref={settingsPanel}
                      id={cutoutPanelId}
                      role="group"
                      aria-label={copy("Cutout settings")}
                      className={SETTINGS_PANEL}
                    >
                      <label className="flex justify-between font-bold text-xs">{copy("Soft matte (off: classic)")}<input type="checkbox" checked={softMatte} onChange={event => { setSoftMatte(event.target.checked); if (event.target.checked) toggleTransparentBackground(true); }} /></label>
                      <label className="flex items-center justify-between text-xs font-extrabold cursor-pointer">
                        <span>{copy("Smart Seam Slicing")}</span>
                        <input
                          type="checkbox"
                          checked={smartSeam}
                          onChange={(e) => setSmartSeam(e.target.checked)}
                          className="h-4 w-4 accent-[#FF6B6B]"
                        />
                      </label>
                      <label className="flex items-center justify-between text-xs font-extrabold cursor-pointer">
                        <span>{copy("Auto Center Subject")}</span>
                        <input
                          type="checkbox"
                          checked={autoCenter}
                          onChange={(e) => setAutoCenter(e.target.checked)}
                          className="h-4 w-4 accent-[#FF6B6B]"
                        />
                      </label>
                      <label className="flex items-center justify-between text-xs font-extrabold cursor-pointer border-t border-[#1E1B2E]/10 pt-2">
                        <span>{copy("Transparent Cutout")}</span>
                        <input
                          type="checkbox"
                          checked={removeBackground}
                          onChange={(e) => toggleTransparentBackground(e.target.checked)}
                          className="h-4 w-4 accent-[#FF6B6B]"
                        />
                      </label>
                      {removeBackground && (
                        <>
                          {clayPack && <label className="flex items-center justify-between gap-2 text-xs font-bold">
                            {copy("Protect pale materials on white (off: classic)")}
                            <input type="checkbox" checked={protectMaterials} onChange={event => setProtectMaterials(event.target.checked)} />
                          </label>}
                          <div className="space-y-1">
                            <div className="flex justify-between text-[11px] font-bold">
                              <span>{copy("Tolerance")}</span>
                              <span className="tabular-nums text-[#645E78]">{tolerance}</span>
                            </div>
                            <input
                              type="range"
                              dir="ltr"
                              min={0}
                              max={80}
                              aria-label={copy("Tolerance")}
                              value={tolerance}
                              onChange={(e) => setTolerance(Number(e.target.value))}
                              className="w-full accent-[#FF6B6B] cursor-pointer"
                            />
                          </div>
                          <div className="space-y-1">
                            <div className="flex justify-between text-[11px] font-bold">
                              <span>{copy("White Border")}</span>
                              <span className="tabular-nums text-[#645E78]">{whiteBorderPx}px</span>
                            </div>
                            <input
                              type="range"
                              dir="ltr"
                              min={0}
                              max={24}
                              aria-label={copy("White Border")}
                              aria-valuetext={`${whiteBorderPx}px`}
                              value={whiteBorderPx}
                              onChange={(e) => setWhiteBorderPx(Number(e.target.value))}
                              className="w-full accent-[#FF6B6B] cursor-pointer"
                            />
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Pill 2: Caption Overlay */}
                <div className="@lg:relative">
                  <div className="sticker-split-button flex overflow-hidden rounded-full border-2 border-[#1E1B2E] bg-white">
                    <button
                      type="button"
                      aria-pressed={overlayEnabled}
                      onClick={() => setOverlayEnabled((v) => !v)}
                      className={`flex items-center gap-1.5 rounded-s-full px-3 py-1 text-xs font-extrabold cursor-pointer ${
                        overlayEnabled ? "bg-[#FFF3C4]" : "bg-white hover:bg-[#FFFDF7]"
                      }`}
                    >
                      <ToggleIndicator active={overlayEnabled} />
                      <span>{copy("Text")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenPopover((p) => (p === "caption" ? null : "caption"))}
                      className="flex scroll-mt-20 scroll-mb-2 items-center rounded-e-full border-s border-[#1E1B2E]/20 px-2 py-1 hover:bg-[#FFF3C4] cursor-pointer"
                      aria-label={copy("Caption style")}
                      ref={captionButton}
                      aria-expanded={openPopover === "caption"}
                      aria-controls={openPopover === "caption" ? captionPanelId : undefined}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {openPopover === "caption" && (
                    <div
                      ref={settingsPanel}
                      id={captionPanelId}
                      role="group"
                      aria-label={copy("Caption style")}
                      className={SETTINGS_PANEL}
                    >
                      <label className="flex items-center justify-between text-xs font-extrabold cursor-pointer">
                        <span>{copy("Enable Caption Overlay")}</span>
                        <input
                          type="checkbox"
                          checked={overlayEnabled}
                          onChange={(e) => setOverlayEnabled(e.target.checked)}
                          className="h-4 w-4 accent-[#E04848]"
                        />
                      </label>
                      <div className="space-y-1">
                        <div className="text-[11px] font-extrabold">{copy("Style")}</div>
                        <div role="group" aria-label={copy("Style")} className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: "bold-pop", zh: "波普", en: "Pop" },
                              { id: "bubble", zh: "气泡", en: "Pill" },
                              { id: "neon-dark", zh: "亮黄", en: "Yellow" },
                            ] as const
                          ).map((st) => (
                            <button
                              key={st.id}
                              aria-pressed={overlayStyle === st.id}
                              type="button"
                              onClick={() => {
                                setOverlayEnabled(true);
                                setOverlayStyle(st.id);
                              }}
                              className={`rounded-lg border border-[#1E1B2E] py-1 text-[11px] font-extrabold cursor-pointer ${
                                overlayStyle === st.id ? "underline underline-offset-2 bg-[#FFF3C4]" : "bg-white"
                              }`}
                            >
                              {copy(st.en)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="text-[11px] font-extrabold">{copy("Font")}</div>
                        <div role="group" aria-label={copy("Font")} className="grid grid-cols-2 gap-1">
                          {CAPTION_FONT_PRESETS.map((font) => (
                            <button
                              key={font.id}
                              aria-pressed={overlayFontId === font.id}
                              type="button"
                              onClick={() => {
                                setOverlayEnabled(true);
                                setOverlayFontId(font.id);
                              }}
                              className={`rounded-lg border border-[#1E1B2E] px-1.5 py-1 text-[11px] font-extrabold cursor-pointer ${
                                overlayFontId === font.id ? "underline underline-offset-2 bg-[#FFF3C4]" : "bg-white"
                              }`}
                              style={{
                                fontFamily:
                                  font.id === "auto" ? undefined : font.cssFontFamily,
                              }}
                            >
                              {copy(font.nameEn)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="text-[11px] font-extrabold">{copy("Position")}</div>
                        <div role="group" aria-label={copy("Position")} className="grid grid-cols-2 gap-1">
                          {(
                            [
                              { id: "bottom", zh: "底部", en: "Bottom" },
                              { id: "top", zh: "顶部", en: "Top" },
                            ] as const
                          ).map((pos) => (
                            <button
                              key={pos.id}
                              aria-pressed={overlayPosition === pos.id}
                              type="button"
                              onClick={() => {
                                setOverlayEnabled(true);
                                setOverlayPosition(pos.id);
                              }}
                              className={`rounded-lg border border-[#1E1B2E] py-1 text-[11px] font-extrabold cursor-pointer ${
                                overlayPosition === pos.id ? "underline underline-offset-2 bg-[#B8F2E6]" : "bg-white"
                              }`}
                            >
                              {copy(pos.en)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <p className="text-[11px] text-[#645E78]">
                        {copy("Click any sticker below to edit its text.")}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <PreviewBackgroundPicker layout="toolbar" value={previewBg} onChange={setPreviewBg} />
            </div>

            {/* Live Chat Bubble Strip (when "气泡" preview is active) */}
            {previewBg === "chat" && stickers.length > 0 && (
              <div
                className={`rounded-2xl border-2 border-[#1E1B2E] p-4 space-y-2.5 transition-colors ${
                  chatDark ? "bg-[#171923] text-white" : "bg-[#EDEDED] text-[#1E1B2E]"
                }`}
              >
                <div className="flex items-center justify-between text-xs font-extrabold">
                  <span className="flex items-center gap-1.5">
                    <MessageCircle className="h-4 w-4 text-[#0F766E]" />
                    <span>
                      {copy("Chat Preview · Sticker #{value0}", { value0: displayPositionOfCell(effectiveStickerOrder, selectedChatIndex) + 1 })}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setChatDark((d) => !d)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold cursor-pointer ${
                      chatDark
                        ? "border-white/25 bg-white/10 text-white"
                        : "border-[#1E1B2E]/25 bg-white text-[#1E1B2E]"
                    }`}
                  >
                    {chatDark ? (copy("Light Mode")) : (copy("Dark Mode"))}
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-start">
                    <div
                      className={`rounded-2xl rounded-tl-sm px-3.5 py-2 text-xs font-semibold shadow-sm ${
                        chatDark ? "bg-[#262B3D] text-white/90" : "bg-white text-[#1E1B2E]"
                      }`}
                    >
                      {copy("Send over one of your new stickers!")}
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <div className="h-28 w-28 overflow-hidden rounded-xl p-1">
                      <img
                        src={stickers[selectedChatIndex]?.dataUrl ?? stickers[0]?.dataUrl}
                        alt={copy("Chat sticker preview")}
                        className="h-full w-full object-contain"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {gridFailed && !slicing && <PreviewError onRetry={retryGrid} />}

            {/* Status Hint & Reorder Reset */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#645E78]">
              <span>
                {slicing
                  ? copy("Slicing stickers...")
                  : copy("{value0} stickers · Drag a number to reorder · Click to polish", { value0: stickers.length })}
              </span>
              <div className="flex items-center gap-2">
                {hasCustomOrder && (
                  <button
                    type="button"
                    onClick={() => setStickerOrder(defaultStickerOrder(totalCount))}
                    className="inline-flex items-center gap-1 rounded-full border border-[#1E1B2E]/25 bg-white px-2.5 py-0.5 text-[11px] font-extrabold text-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{copy("Reset order")}</span>
                  </button>
                )}
                {slicing && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF6B6B]" />}
              </div>
            </div>

            {/* Allow about 64px for labels plus 2.75rem for controls per card and 0.875rem between cards. */}
            <div
              dir="ltr"
              className={`grid grid-cols-1 gap-3.5 @min-[calc(128px+6.5rem)]:grid-cols-2 sm:@min-[calc(192px+10rem)]:grid-cols-3 ${
                pack.gridSize === "4x4" ? "sm:@min-[calc(256px+13.5rem)]:grid-cols-4" : ""
              }`}
            >
              {slicing && stickers.length === 0
                ? Array.from({ length: totalCount }).map((_, idx) => (
                    <div
                      key={idx}
                      className="aspect-square animate-pulse rounded-2xl border-2 border-[#1E1B2E]/20 bg-[#FFF3C4]/40"
                    />
                  ))
                : orderedStickers.map((sticker, displayPos) => {
                    const fileKey = singleKey(sticker.index, false);
                    const isDownloading = downloadingKeys.has(fileKey);
                    const isDownloaded = downloadedKey === fileKey;
                    const isCopied = copiedIndex === sticker.index;
                    const cardError = polishIndex === null && stickerError?.index === sticker.index ? stickerError : null;
                    const isAdjusted = Boolean(cellAdjustments[sticker.index]);
                    const isChatSelected =
                      previewBg === "chat" && selectedChatIndex === sticker.index;
                    const isDragging = draggingPos === displayPos;
                    const isDragTarget =
                      dragOverPos === displayPos && draggingPos !== null && draggingPos !== displayPos;

                    return (
                      <div
                        key={sticker.index}
                        dir={locale === "ar" ? "rtl" : "ltr"}
                        data-testid={`sticker-card-${displayPos}`}
                        data-sticker-cell={sticker.index}
                        data-sticker-position={displayPos}
                        draggable={!slicing && !exportingZip}
                        onMouseDown={(e) => {
                          if (e.button !== 0 || !e.currentTarget.draggable) return;
                          const card = e.currentTarget;
                          const rect = card.getBoundingClientRect();
                          mousePress.current = {
                            card, cell: sticker.index, x: e.clientX - rect.left, y: e.clientY - rect.top,
                          };
                        }}
                        onDragStart={(e) => {
                          const press = mousePress.current;
                          mousePress.current = null;
                          if (
                            e.target !== e.currentTarget || e.defaultPrevented ||
                            slicing || exportingZip || pointerDragRef.current
                          ) {
                            e.preventDefault();
                            return;
                          }
                          // Scrolling between mousedown and dragstart can change the native source.
                          const fromPos = press ? effectiveStickerOrder.indexOf(press.cell) : displayPos;
                          if (fromPos < 0 || (press && press.card.parentElement !== e.currentTarget.parentElement)) {
                            e.preventDefault();
                            return;
                          }
                          if (press && press.card !== e.currentTarget) {
                            e.dataTransfer.setDragImage(press.card, press.x, press.y);
                          }
                          draggingPosRef.current = fromPos;
                          setDraggingPos(fromPos);
                          setDragOverPos(fromPos);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("application/x-sticker-position", String(fromPos));
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (draggingPosRef.current === null || slicing || exportingZip) {
                            e.dataTransfer.dropEffect = "none";
                            return;
                          }
                          e.dataTransfer.dropEffect = "move";
                          if (dragOverPos !== displayPos) {
                            setDragOverPos(displayPos);
                          }
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          // Only a drag started by this grid can change its export order.
                          const fromPos = draggingPosRef.current;
                          if (fromPos === null) return;
                          if (!slicing && !exportingZip) reorderSticker(fromPos, displayPos);
                          clearDragState();
                        }}
                        onDragEnd={() => {
                          if (draggingPosRef.current !== null) clearDragState();
                        }}
                        className={`group flex flex-col overflow-hidden rounded-2xl border-2 bg-white transition-all ${
                          isDragging
                            ? "opacity-50 scale-[0.98] border-[#1E1B2E] border-dashed"
                            : isDragTarget
                              ? "border-[#0F766E] ring-2 ring-[#0F766E]/35 -translate-y-0.5 shadow-[3px_3px_0px_#0F766E]"
                              : isChatSelected
                                ? "border-[#E04848] shadow-[3px_3px_0px_#E04848] hover:-translate-y-0.5"
                                : "border-[#1E1B2E] hover:-translate-y-0.5"
                        }`}
                      >
                        <button
                          type="button"
                          onPointerDown={(e) => {
                            // A new press is independent even if the last drag produced no click.
                            suppressDragClickRef.current = false;
                            if (e.pointerType !== "touch" || !e.isPrimary || slicing || exportingZip) return;
                            if (!(e.target instanceof Element) || !e.target.closest("[data-reorder-handle]")) return;
                            pointerDragRef.current = {
                              pointerId: e.pointerId,
                              fromPos: displayPos,
                              startX: e.clientX,
                              startY: e.clientY,
                              active: false,
                            };
                          }}
                          onPointerMove={(e) => {
                            const drag = pointerDragRef.current;
                            if (!drag || drag.pointerId !== e.pointerId) return;
                            if (!drag.active) {
                              if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 8) {
                                return;
                              }
                              drag.active = true;
                              setDraggingPos(drag.fromPos);
                              if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
                            }
                            const over = findDropPositionAtPoint(e.clientX, e.clientY);
                            if (over !== dragOverPos) setDragOverPos(over);
                          }}
                          onPointerUp={(e) => {
                            const drag = pointerDragRef.current;
                            if (!drag || drag.pointerId !== e.pointerId) return;
                            if (drag.active) {
                              const over = findDropPositionAtPoint(e.clientX, e.clientY);
                              if (over !== null && over !== drag.fromPos && !slicing && !exportingZip) {
                                reorderSticker(drag.fromPos, over);
                              }
                              suppressDragClickRef.current = true;
                            }
                            clearDragState();
                          }}
                          onPointerCancel={(e) => {
                            if (pointerDragRef.current?.pointerId === e.pointerId) clearDragState();
                          }}
                          onClick={(e) => {
                            // Keyboard and assistive activations have no pointer click count.
                            const dragClick = suppressDragClickRef.current && e.detail > 0;
                            suppressDragClickRef.current = false;
                            if (dragClick) return;
                            setSelectedChatIndex(sticker.index);
                            setPolishIndex(sticker.index);
                          }}
                          className="relative aspect-square w-full p-2 cursor-grab active:cursor-grabbing"
                          style={
                            previewBg === "chat"
                              ? { backgroundColor: chatDark ? "#171923" : "#EDEDED" }
                              : previewBgStyle
                          }
                          title={copy("Click to polish")}
                        >
                          <img
                            key={sticker.dataUrl}
                            src={sticker.dataUrl}
                            onError={() => handleThumbnailError(sticker)}
                            alt={copy("Sticker {value0}", { value0: displayPos + 1 })}
                            draggable={false}
                            className="h-full w-full object-contain pointer-events-none select-none"
                          />
                          <span
                            ref={bindTouchHandle}
                            data-reorder-handle
                            className={`absolute start-1.5 top-1.5 inline-flex min-h-6 min-w-9 select-none items-center justify-center gap-0.5 rounded-full border border-[#1E1B2E]/25 bg-white/90 px-1.5 py-0.5 text-[10px] font-black text-[#1E1B2E] ${
                              slicing || exportingZip ? "" : "touch-none"
                            }`}
                            title={copy("Drag to reorder")}
                          >
                            <GripVertical className="h-2.5 w-2.5 text-[#645E78]" aria-hidden="true" />
                            <span>#{displayPos + 1}</span>
                          </span>
                          {isAdjusted && (
                            <span
                              className="absolute end-1.5 top-1.5 rounded-full bg-[#FFF3C4] border border-[#1E1B2E] px-1.5 py-0.5 text-[9px] font-black"
                              title={copy("Polished")}
                            >
                              <SlidersHorizontal className="h-2.5 w-2.5" />
                            </span>
                          )}
                          <span className="pointer-events-none absolute bottom-2 end-2 rounded-full bg-[#1E1B2E]/80 px-2 py-0.5 text-[10px] font-extrabold text-white opacity-0 transition-opacity group-hover:opacity-100">
                            {copy("Polish")}
                          </span>
                        </button>

                        <div className="flex flex-col gap-1.5 border-t border-[#1E1B2E]/15 bg-[#FFFDF7] p-1.5">
                          <div className="flex flex-wrap gap-1">
                            <div className="flex min-w-0 grow flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() => reorderSticker(displayPos, displayPos - 1)}
                                disabled={slicing || exportingZip || displayPos === 0}
                                className="flex h-7 min-w-[24px] flex-1 items-center justify-center rounded-md text-[#645E78] hover:bg-[#FFF3C4] hover:text-[#1E1B2E] cursor-pointer disabled:opacity-30 disabled:cursor-default"
                                title={copy("Move sticker earlier")}
                                aria-label={copy("Move sticker earlier")}
                              >
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => reorderSticker(displayPos, displayPos + 1)}
                                disabled={slicing || exportingZip || displayPos === orderedStickers.length - 1}
                                className="flex h-7 min-w-[24px] flex-1 items-center justify-center rounded-md text-[#645E78] hover:bg-[#FFF3C4] hover:text-[#1E1B2E] cursor-pointer disabled:opacity-30 disabled:cursor-default"
                                title={copy("Move sticker later")}
                                aria-label={copy("Move sticker later")}
                              >
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                              {canShare && (
                                <button
                                  type="button"
                                  onClick={() => handleShareSticker(sticker.index)}
                                  disabled={slicing || exportingZip}
                                  className="flex h-7 min-w-[24px] flex-1 items-center justify-center rounded-lg border border-[#1E1B2E]/10 bg-white text-[#645E78] hover:border-[#1E1B2E]/30 hover:bg-[#F4EFE6] hover:text-[#1E1B2E] cursor-pointer disabled:opacity-60"
                                  title={copy("Share / Save")}
                                  aria-label={copy("Share")}
                                >
                                  <Share2 className="h-3 w-3 shrink-0" />
                                </button>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => handleCopySticker(sticker.index)}
                              disabled={slicing || exportingZip}
                              className={`flex min-h-7 min-w-0 grow basis-20 items-center justify-center gap-1 rounded-lg border px-1 py-1 text-[11px] leading-tight font-extrabold transition-colors cursor-pointer disabled:opacity-60 ${
                                isCopied
                                  ? "border-[#0F766E] bg-[#0F766E] text-white"
                                  : "border-[#1E1B2E]/10 bg-white text-[#1E1B2E] hover:border-[#1E1B2E]/30 hover:bg-[#FFF3C4]"
                              }`}
                              title={copy("Copy PNG")}
                            >
                              {isCopied ? (
                                <Check className="h-3 w-3 shrink-0" />
                              ) : (
                                <Copy className="h-3 w-3 shrink-0" />
                              )}
                              <span className="text-balance [overflow-wrap:anywhere]">{isCopied ? copy("Copied") : copy("Copy")}</span>
                            </button>
                          </div>
                          {cardError && <ExportActionError key={cardError.id} message={cardError.message} compact />}

                          <button
                            type="button"
                            onClick={() => handleDownloadSingle(sticker.index)}
                            disabled={slicing || exportingZip}
                            aria-disabled={isDownloading || undefined}
                            aria-busy={isDownloading || undefined}
                            className={`flex min-h-7 w-full items-center justify-center gap-1 rounded-lg border px-1 py-1 text-[11px] leading-tight font-extrabold tabular-nums transition-colors cursor-pointer disabled:opacity-60 aria-disabled:opacity-60 aria-disabled:cursor-wait ${
                              isDownloaded
                                ? "border-[#0F766E] bg-[#0F766E] text-white"
                                : "border-[#1E1B2E]/15 bg-white text-[#1E1B2E] hover:border-[#0F766E]/40 hover:bg-[#B8F2E6]"
                            }`}
                            title={`${copy("Save sticker")} · ${downloadTitle}`}
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                            ) : isDownloaded ? (
                              <Check className="h-3 w-3 shrink-0" />
                            ) : (
                              <Download className="h-3 w-3 shrink-0" />
                            )}
                            <span className="text-balance [overflow-wrap:anywhere]">{isDownloaded ? copy("Saved") : downloadLabel}</span>
                          </button>

                          {downloadWarning(fileKey, "grid")}
                          {nativeAlternative(sticker.index, "grid")}
                        </div>
                      </div>
                    );
                  })}
            </div>
          </div>

          {/* Right Sticky Export Column */}
          <aside className="sticker-card p-5 space-y-5 lg:sticky lg:top-6 h-fit">
            {/* Intent Mode Segmented Control */}
            <div className="grid grid-cols-2 gap-1.5 rounded-2xl border-2 border-[#1E1B2E] bg-[#F4EFE6] p-1">
              <button
                type="button"
                aria-pressed={exportMode === "chat"}
                onClick={() => setExportMode("chat")}
                className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-black transition-all cursor-pointer ${
                  exportMode === "chat"
                    ? "bg-white text-[#1E1B2E] shadow-[2px_2px_0px_#1E1B2E]"
                    : "text-[#645E78] hover:text-[#1E1B2E]"
                }`}
              >
                <MessageCircle className="h-3.5 w-3.5 text-[#0F766E]" />
                <span>{copy("Quick Chat")}</span>
              </button>
              <button
                type="button"
                aria-pressed={exportMode === "store"}
                onClick={handleEnterStoreMode}
                className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-black transition-all cursor-pointer ${
                  exportMode === "store"
                    ? "bg-white text-[#1E1B2E] shadow-[2px_2px_0px_#1E1B2E]"
                    : "text-[#645E78] hover:text-[#1E1B2E]"
                }`}
              >
                <Store className="h-3.5 w-3.5 text-[#E04848]" />
                <span>{copy("Store Pack")}</span>
              </button>
            </div>

            {exportMode === "chat" && (
              <div className="space-y-4">
                <p className="text-xs font-bold leading-relaxed text-[#645E78]">
                  {copy("Choose native PNG for chat or archiving. Store files use fixed platform sizes; enlarging them adds no detail.")}
                </p>

                <div className="flex w-full items-center justify-between rounded-2xl border-2 border-[#1E1B2E] bg-[#B8F2E6] p-3 text-start">
                  <div>
                    <div className="text-xs font-black">
                      {copy("Native PNG (Recommended)")}
                    </div>
                    <div className="text-[11px] font-bold text-[#645E78]">
                      {removeBackground
                        ? copy("Cut from the sheet with transparency, without store downsizing")
                        : copy("Preserves original artwork details")}
                    </div>
                  </div>
                  <Check className="h-4 w-4 shrink-0" />
                </div>

                <button
                  type="button"
                  onClick={handleExportZip}
                  disabled={slicing}
                  aria-disabled={exportingZip || undefined}
                  aria-busy={exportingZip || undefined}
                  className="sticker-btn flex w-full items-center justify-center gap-2 bg-[#FF6B6B] py-3.5 text-sm font-black text-white cursor-pointer disabled:opacity-60 aria-disabled:opacity-60"
                >
                  {exportingZip ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{copy("Packaging ZIP...")}</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" />
                      <span>
                        {copy("Download native PNG ZIP ({value0})", { value0: totalCount })}
                      </span>
                    </>
                  )}
                </button>

                {actionError?.row === "zip" && (
                  <ExportActionError key={actionError.id} message={actionError.message} />
                )}

                {suggestCopy && (
                  <p className="text-center text-[11px] font-bold text-[#645E78]">
                    {copy("Tip: Click Copy on any card to paste straight into chat.")}
                  </p>
                )}
              </div>
            )}
            {hasOpenedStore && (
              <div hidden={exportMode !== "store"} className="space-y-4">
                <StoreAssetWorkshop
                  key={`${assetOwner}:${pack.id}`}
                  active={exportMode === "store"}
                  packId={pack.id}
                  masterImageUrl={pack.masterImageUrl}
                  sliceOptions={sliceOptions}
                  stickerCount={totalCount}
                  stickers={stickers}
                  stickerOrder={effectiveStickerOrder}
                  isZh={isZh}
                  userId={assetOwner}
                  assetCreditCost={currentAssetQuote?.creditCost ?? null}
                  assetsLoadFailed={currentAssetQuote?.creditCost === null}
                  refreshingAssetUrls={!currentAssetQuote && failedAssetUrls ? Object.values(failedAssetUrls) : undefined}
                  onRefreshAssets={(failed) => {
                    if (prevPackIdRef.current !== pack.id) return;
                    if (failed) setFailedAssetUrls(failed);
                    setAssetQuote(null);
                  }}
                  platform={storePlatform}
                  platformOrder={platformOrder}
                  discordMode={discordMode}
                  coverCellIndex={coverCellIndex}
                  iconCellIndex={iconCellIndex}
                  iconHeadCrop={iconHeadCrop}
                  iconFocusX={iconFocusX}
                  iconFocusY={iconFocusY}
                  iconZoom={iconZoom}
                  bannerCells={bannerCells}
                  bannerTemplateId={bannerTemplateId}
                  includeAppreciation={includeAppreciation}
                  rewardGuideCells={rewardGuideCells}
                  rewardThanksCellIndex={rewardThanksCellIndex}
                  rewardTemplateId={rewardTemplateId}
                  useAiCover={useAiCover}
                  useAiIcon={useAiIcon}
                  useAiBanner={useAiBanner}
                  useAiRewardGuide={useAiRewardGuide}
                  useAiRewardThanks={useAiRewardThanks}
                  aiAssets={aiAssets}
                  sizeCheckResult={
                    lastStoreResult
                      ? {
                          allWithinLimits: lastStoreResult.allWithinLimits,
                          oversizedCount: lastStoreResult.oversizedFiles.length,
                        }
                      : null
                  }
                  onChangePlatform={handleChangeStorePlatform}
                  onChangeDiscordMode={setDiscordMode}
                  onChangeCoverCell={(idx) => {
                    setCoverCellIndex(idx);
                    chooseAssetSource("cover", false);
                  }}
                  onChangeIconConfig={(patch) => {
                    chooseAssetSource("icon", false);
                    if (patch.iconCellIndex !== undefined) setIconCellIndex(patch.iconCellIndex);
                    if (patch.iconHeadCrop !== undefined) setIconHeadCrop(patch.iconHeadCrop);
                    if (patch.iconFocusX !== undefined) setIconFocusX(patch.iconFocusX);
                    if (patch.iconFocusY !== undefined) setIconFocusY(patch.iconFocusY);
                    if (patch.iconZoom !== undefined) setIconZoom(patch.iconZoom);
                  }}
                  onChangeBannerConfig={(patch) => {
                    if (patch.bannerCells !== undefined) setBannerCells(patch.bannerCells);
                    if (patch.bannerTemplateId !== undefined)
                      setBannerTemplateId(patch.bannerTemplateId);
                    chooseAssetSource("banner", false);
                  }}
                  onChangeIncludeAppreciation={setIncludeAppreciation}
                  onChangeRewardGuideConfig={(patch) => {
                    if (patch.rewardGuideCells !== undefined)
                      setRewardGuideCells(patch.rewardGuideCells);
                    if (patch.rewardTemplateId !== undefined)
                      setRewardTemplateId(patch.rewardTemplateId);
                    chooseAssetSource("reward_guide", false);
                  }}
                  onChangeRewardThanksConfig={(patch) => {
                    if (patch.rewardThanksCellIndex !== undefined)
                      setRewardThanksCellIndex(patch.rewardThanksCellIndex);
                    if (patch.rewardTemplateId !== undefined)
                      setRewardTemplateId(patch.rewardTemplateId);
                    chooseAssetSource("reward_thanks", false);
                  }}
                  onChangeUseAi={chooseAssetSource}
                  onPendingAssetChange={setPendingAssetKind}
                  onAiAssetGenerated={handleAssetGenerated}
                />

                {waitingForStoreAsset && (
                  <p role="status" className="text-center text-xs font-bold text-[#645E78]">
                    {copy("The selected AI image isn't ready. Switch to a manual option to export now.")}
                  </p>
                )}
                <button
                  type="button"
                  onClick={handleExportZip}
                  disabled={slicing || waitingForStoreAsset}
                  aria-disabled={exportingZip || undefined}
                  aria-busy={exportingZip || undefined}
                  className="sticker-btn flex w-full items-center justify-center gap-2 bg-[#FF6B6B] py-3.5 text-sm font-black text-white cursor-pointer disabled:opacity-60 aria-disabled:opacity-60"
                >
                  {exportingZip ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{copy("Compressing & Packaging...")}</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" />
                      <span>
                        {copy("Export {value0} Bundle", { value0: copy(activeStoreSpec.nameEn) })}
                      </span>
                    </>
                  )}
                </button>

                {lastStoreResult && lastStoreResult.allWithinLimits && (
                  <div
                    role="status"
                    className="rounded-xl border border-[#0F766E]/35 bg-[#E8FAF8] px-3 py-2 text-[11px] font-bold text-[#0F766E]"
                  >
                    {copy("Exported {value0} files · Max {value1}KB · All within platform byte limits ✅", { value0: lastStoreResult.fileCount, value1: Math.round(lastStoreResult.maxFileBytes / 1024) })}
                  </div>
                )}

                {lastStoreResult && !lastStoreResult.allWithinLimits && (
                  <div
                    ref={revealExportError}
                    role="alert"
                    className="scroll-my-2 rounded-xl border-2 border-[#D97706] bg-[#FFFBEB] p-3 space-y-2 text-[11px] text-[#92400E]"
                  >
                    <div className="font-black">
                      {copy("Byte-limit check failed ({value0} oversized file(s) — not submission-ready)", { value0: lastStoreResult.oversizedFiles.length })}
                    </div>
                    <ul className="max-h-36 space-y-1 overflow-y-auto font-mono text-[10px]">
                      {lastStoreResult.oversizedFiles.map((file) => (
                        <li key={file.path} className="flex items-center justify-between gap-2">
                          <span className="truncate">{file.path}</span>
                          <span className="shrink-0 font-bold text-[#B45309]">
                            {displayFileSizeKb(file.bytes)}KB &gt; {displayFileSizeKb(file.maxBytes)}KB
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="font-semibold text-[#92400E]/90">
                      {copy("Try reducing the white border, simplifying overlays, or adjusting single-cell cutout settings, or download the draft ZIP below.")}
                    </p>
                    <button
                      type="button"
                      onClick={() => downloadStoreZip(lastStoreResult)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#92400E]/40 bg-white px-3 py-1.5 text-[11px] font-extrabold text-[#92400E] hover:bg-[#FEF3C7] cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{copy("Download Draft ZIP Anyway")}</span>
                    </button>
                  </div>
                )}

                {storeExportError && (
                  <ExportActionError key={storeExportError.id} message={storeExportError.message} />
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Per-Sticker Quick Polish Modal */}
      {pack.status === "COMPLETED" && pack.masterImageUrl && (
        <StickerPolishModal
          isZh={isZh}
          stickerIndex={polishIndex}
          displayPosition={
            polishIndex !== null ? displayPositionOfCell(effectiveStickerOrder, polishIndex) : undefined
          }
          totalCount={totalCount}
          masterImageUrl={pack.masterImageUrl}
          gridSize={pack.gridSize}
          sliceOptions={sliceOptions}
          previewTarget={previewTarget}
          onRetryGrid={retryGrid}
          renderDownload={renderDownload}
          downloadLabel={downloadLabel}
          actionError={polishIndex !== null && (stickerError?.index === polishIndex
            ? <ExportActionError key={stickerError.id} message={stickerError.message} />
            : downloadWarning(singleKey(polishIndex, false), "dialog"))}
          nativeAlternative={polishIndex !== null ? nativeAlternative(polishIndex, "dialog") : null}
          caption={polishIndex !== null ? (overlayCaptions[polishIndex] ?? "") : ""}
          overlayEnabled={overlayEnabled}
          previewBg={previewBg}
          chatDark={chatDark}
          downloading={polishIndex !== null && downloadingKeys.has(singleKey(polishIndex, false))}
          downloaded={polishIndex !== null && downloadedKey === singleKey(polishIndex, false)}
          copied={polishIndex !== null && copiedIndex === polishIndex}
          canShare={canShare}
          isCover={polishIndex !== null && !useAiCover && coverCellIndex === polishIndex}
          isIcon={polishIndex !== null && !useAiIcon && iconCellIndex === polishIndex}
          onClose={() => setPolishIndex(null)}
          onSelectIndex={(idx) => {
            setPolishIndex(idx);
            setSelectedChatIndex(idx);
          }}
          onPrevious={() => {
            if (polishIndex === null) return;
            const curPos = displayPositionOfCell(effectiveStickerOrder, polishIndex);
            const prevCell = effectiveStickerOrder[(curPos - 1 + totalCount) % totalCount];
            setPolishIndex(prevCell);
            setSelectedChatIndex(prevCell);
          }}
          onNext={() => {
            if (polishIndex === null) return;
            const curPos = displayPositionOfCell(effectiveStickerOrder, polishIndex);
            const nextCell = effectiveStickerOrder[(curPos + 1) % totalCount];
            setPolishIndex(nextCell);
            setSelectedChatIndex(nextCell);
          }}
          onChangePreviewBg={setPreviewBg}
          onToggleChatDark={() => setChatDark((d) => !d)}
          onUpdateAdjustment={(idx, patch) => {
            setCellAdjustments((prev) => {
              const next = { ...prev };
              if (patch === null || !hasCellAdjustment(patch)) {
                delete next[idx];
              } else {
                next[idx] = patch;
              }
              return next;
            });
          }}
          onUpdateCaption={(idx, val) => {
            setOverlayCaptions((prev) => {
              const next = [...prev];
              next[idx] = val;
              return next;
            });
          }}
          onEnableOverlay={() => setOverlayEnabled(true)}
          onDownloadSingle={handleDownloadSingle}
          onCopySticker={handleCopySticker}
          onShareSticker={handleShareSticker}
          onSetAsCover={(idx) => {
            setCoverCellIndex(idx);
            chooseAssetSource("cover", false);
          }}
          onSetAsIcon={(idx) => {
            setIconCellIndex(idx);
            chooseAssetSource("icon", false);
          }}
        />
      )}
    </div>
  );
}
