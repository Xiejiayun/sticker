"use client";
import { CAPTION_LANGUAGES, CAPTION_MODES, isCaptionMode, getDefaultCaptionMode, truncateCaption, type CaptionLanguage } from "@/config/captions.mjs";
import {
  CAPTION_FONT_PRESETS,
  DEFAULT_CAPTION_FONT_ID,
  isCaptionFontId,
  resolveEffectiveCaptionFont,
  type CaptionFontId,
} from "@/config/fonts";
import { getMarketProfile, getOrderedStylesForLocale, getOrderedThemesForLocale } from "@/config/markets";
import { isBillingPageEnabled } from "@/config/pricing";
import { getLocaleLabel } from "@/i18n/locales";
import { errorCopy, DisplayError } from "@/i18n/errors";
import { useCopy } from "@/i18n/useCopy";


import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { useLocale } from "next-intl";
import {
  Upload,
  X,
  Sparkles,
  Grid3x3,
  LayoutGrid,
  RotateCcw,
  Shuffle,
  Dices,
  RefreshCw,
  ArrowLeft,
  ArrowRight,
  ArrowLeftRight,
  Wand2,
  ClipboardList,
  Trash2,
  Loader2,
  AlertCircle,
  Coins,
  Image as ImageIcon,
  ShieldCheck,
  Type,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Pencil,
} from "lucide-react";
import { DEFAULT_STYLE_ID, STYLE_PRESETS, getStylePresetById, type StyleCategory } from "@/config/styles";
import {
  CUSTOM_THEME_ID,
  STORY_THEMES,
  THEME_CATEGORIES,
  THEME_PACKS,
  THEME_POSE_VARIANT_COUNT,
  buildBlankCustomSlots,
  buildCustomActionPose,
  buildCustomCaptionPose,
  buildDefaultSlots,
  buildRandomMixSlots,
  cycleSingleSlotPose,
  fillEmptySlotsFromLibrary,
  getDefaultSlotCaption,
  getSlotPoseVariant,
  getSlotPreviewEmoji,
  getSlotSourcePreset,
  getThemePackById,
  isCustomThemeId,
  isDefaultSlotCaption,
  isSlotEmpty,
  normalizePoseVariant,
  parseBulkSlotLines,
  restoreDraftSlots,
  sanitizeCustomAction,
  type ThemeCategory,
} from "@/config/themes";
import { groupStories, STORY_LENGTH } from "@/lib/stories";
import type { ThemePlanTone } from "@/lib/prompt/theme-planner";
import type { CaptionMode, GridSize, StickerSlotSnapshot } from "@/db/schema";
import { useSession } from "@/lib/auth-client";
import {
  createReceiptBalanceUpdater,
  fetchCreditsBalanceSummary,
  getCachedCreditsBalance,
  getCachedStudioCosts,
  isCreditBalance,
  isCreditCost,
  markWalletAccountChanged,
  refreshUnconfirmedBalance,
  subscribeCreditsBalance,
  type StudioCreditCosts,
} from "@/lib/credits-client";
import { derivePackIdFromRequest } from "@/lib/pack-request-id";
import {
  canonicalLookSheet,
  canApplyStudioEntry,
  clearPendingGeneration,
  computeGenerationPayloadFingerprint,
  filterDraftLockedAnchorForUser,
  filterDraftReferencesForUser,
  getStudioEntryId,
  isReferenceUrlForUser,
  readPendingGeneration,
  readStudioDraft,
  savePendingGeneration,
  writeStudioDraft,
  type SavedDraftReference,
  type SavedLookComparison,
  type SavedLookRefinement,
  type StudioDraft,
  type StudioWorkflowStep,
} from "@/lib/studio-draft";
import type { LookExploreMode } from "@/lib/ai/types";
import {
  SlotActionPickerModal,
  type ActionPickerSelection,
} from "./SlotActionPickerModal";
import { StickerSlotPreview } from "./StickerSlotPreview";
import {
  CharacterLookbookPanel,
  sliceLookSheetToCells,
  type LockedCharacterAnchor,
  type LookCandidateItem,
  type LookHistoryEntry,
} from "./CharacterLookbookPanel";
import { GenerationProgressCard } from "./GenerationProgressCard";
import {
  buildStickerTextOutlineShadow,
  getStyleVisualTreatment,
} from "@/lib/studio-slot-preview";

const PackExporter = dynamic(
  () => import("../exporter/PackExporter").then((m) => m.PackExporter),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto flex min-h-[45vh] max-w-5xl items-center justify-center px-4">
        <Loader2 className="h-6 w-6 animate-spin text-[#E04848]" />
      </div>
    ),
  }
);

interface UploadedReference {
  id: string;
  previewUrl: string;
  url: string;
  mimeType: string;
  role: "character" | "pet" | "outfit" | "prop";
  uploading: boolean;
  uploadError?: string;
  blob?: Blob;
  sha256?: string;
  isLocalPreview?: boolean;
}

interface ActivePackJob {
  id: string;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  masterImageUrl: string | null;
  errorMessage: string | null;
  errorCode?: string | null;
  gridSize: GridSize;
  styleId?: string;
  themeId?: string;
  userPrompt?: string;
  slotsConfig?: StickerSlotSnapshot[];
  createdAt?: string;
}

function pendingJob(id: string, gridSize: GridSize): ActivePackJob {
  return { id, gridSize, status: "PENDING", masterImageUrl: null, errorMessage: null };
}

function fetchPackStatus(id: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000);
  return fetch(`/api/packs/${encodeURIComponent(id)}`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

function isDeletionReceipt(data: unknown, packId: string): boolean {
  if (!data || typeof data !== "object") return false;
  const receipt = data as Record<string, unknown>;
  return receipt.code === "PACK_DELETED" && receipt.packId === packId &&
    receipt.pack == null && receipt.status == null && receipt.remainingBalance == null && receipt.refundPending == null;
}

function isExpectedJob(job: ActivePackJob | undefined, id: string, gridSize: GridSize): job is ActivePackJob {
  return job?.id === id && job.gridSize === gridSize &&
    (job.status === "PENDING" || job.status === "PROCESSING" || job.status === "COMPLETED" || job.status === "FAILED") &&
    (job.errorMessage == null || typeof job.errorMessage === "string") &&
    (job.errorCode == null || typeof job.errorCode === "string") &&
    (job.masterImageUrl == null || typeof job.masterImageUrl === "string");
}

function WorkflowStepButton({
  step, current, complete, generating, disabled, onClick, shortLabel, label, children,
}: {
  step: StudioWorkflowStep;
  current: boolean;
  complete?: boolean;
  generating?: boolean;
  disabled: boolean;
  onClick: () => void;
  shortLabel: string;
  label: string;
  children: ReactNode;
}) {
  const state = generating
    ? "border-2 border-[#E04848] bg-[#FFF0F0] text-[#E04848]"
    : current
      ? "border-2 border-[#1E1B2E] bg-[#FFF3C4] text-[#1E1B2E] shadow-[2px_2px_0px_#1E1B2E]"
      : complete
        ? "border border-[#0F766E]/35 bg-[#E8FAF8] text-[#0F766E] hover:bg-[#D1F5EF]"
        : "border border-transparent bg-white text-[#645E78] hover:bg-[#FAF8F3]";

  return (
    <button
      type="button"
      data-testid={`stepper-step-${step}`}
      aria-current={current ? "step" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full min-w-0 items-center gap-[8px] rounded-xl px-[8px] py-2 text-start text-[0.6875rem] font-extrabold leading-tight transition-colors cursor-pointer disabled:cursor-not-allowed
        @min-[17rem]:flex-1 @min-[17rem]:flex-col @min-[17rem]:gap-1 @min-[17rem]:px-[2px] @min-[17rem]:text-center
        @min-[35rem]:flex-row @min-[35rem]:gap-2.5 @min-[35rem]:px-3 @min-[35rem]:py-2.5 @min-[35rem]:text-start sm:text-xs ${state}`}
    >
      {generating ? (
        <Loader2 className="size-4 shrink-0 animate-spin sm:size-5" />
      ) : complete ? (
        <CheckCircle2 className="size-4 shrink-0 text-[#0F766E] sm:size-5" />
      ) : (
        <span
          aria-hidden="true"
          className={`flex size-4 shrink-0 items-center justify-center rounded-full text-[0.625rem] font-black sm:size-5 ${
            current ? "bg-[#1E1B2E] text-white" : "border border-[#1E1B2E]/25 bg-white text-[#1E1B2E]"
          }`}
        >
          {step}
        </span>
      )}
      <span className="min-w-0 max-w-full">
        <span className="block leading-snug sm:hidden">{shortLabel}</span>
        <span className="hidden leading-snug sm:block">{label}</span>
        <span className="hidden text-[0.625rem] font-semibold leading-snug opacity-80 sm:block">
          {children}
        </span>
      </span>
    </button>
  );
}

const GenerationElapsedLabel = memo(function GenerationElapsedLabel({
  active,
}: {
  active: boolean;
}) {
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

const PackProgressCardWithTimer = memo(function PackProgressCardWithTimer({
  gridSize,
  lockedAnchorPreviewUrl,
  styleName,
}: {
  gridSize: GridSize;
  lockedAnchorPreviewUrl?: string | null;
  styleName?: string;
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
      variant="pack"
      elapsedSec={elapsedSec}
      gridSize={gridSize}
      lockedAnchorPreviewUrl={lockedAnchorPreviewUrl}
      styleName={styleName}
    />
  );
});

function isCustomCaptionPoseMatch(caption: string, pose: string): boolean {
  if (!caption) return false;
  for (let variant = 0; variant < THEME_POSE_VARIANT_COUNT; variant++) {
    if (buildCustomCaptionPose(caption, variant).pose === pose) {
      return true;
    }
  }
  return false;
}

const ROLE_OPTIONS: Array<{
  value: "character" | "pet" | "outfit" | "prop";
  zh: string;
  en: string;
}> = [
  { value: "character", zh: "主角人像", en: "Character" },
  { value: "pet", zh: "萌宠", en: "Pet" },
  { value: "outfit", zh: "服装穿搭", en: "Outfit" },
  { value: "prop", zh: "道具配饰", en: "Prop" },
];

const INSPIRATION_PROMPTS = [
  {
    labelZh: "🍊 橘白胖猫",
    labelEn: "🍊 Chubby Tabby Cat",
    promptZh: "一只圆滚滚的橘白胖猫，戴着红色针织小围巾和圆框眼镜，呆萌可爱",
    promptEn: "A chubby orange-and-white tabby cat wearing a cozy red knit scarf and round glasses",
  },
  {
    labelZh: "🐕 柴犬打工人",
    labelEn: "🐕 Office Shiba",
    promptZh: "穿蓝色条纹衬衫、戴黑框眼镜和小领带的黄色柴犬，怀里抱着冰美式咖啡",
    promptEn: "A cute Shiba Inu wearing a blue striped shirt, tie, and glasses holding iced coffee",
  },
  {
    labelZh: "👧 软萌短发女孩",
    labelEn: "👧 Bob-Hair Girl",
    promptZh: "齐刘海棕色波波头少女，戴黄色蝴蝶结发夹，穿奶白色毛衣，灵动元气",
    promptEn: "A cheerful girl with a brown bob haircut, yellow bow clip, and cozy cream sweater",
  },
  {
    labelZh: "🐾 奶油小柯基",
    labelEn: "🐾 Cream Corgi",
    promptZh: "大耳朵奶油色短腿小柯基，戴着草莓图案小领结，笑容灿烂治愈",
    promptEn: "A fluffy cream-colored Corgi puppy with big ears wearing a tiny strawberry bowtie",
  },
];

const STYLE_CATEGORY_FILTERS: Array<{
  id: "all" | StyleCategory;
  zh: string;
  en: string;
}> = [
  { id: "all", zh: `全部 (${STYLE_PRESETS.length})`, en: `All (${STYLE_PRESETS.length})` },
  { id: "illustration", zh: "手绘插画", en: "Illustration" },
  { id: "3d-craft", zh: "3D 潮玩质感", en: "3D & Craft" },
  { id: "pop-fun", zh: "潮流趣味", en: "Pop & Meme" },
];

const THEME_CATEGORY_FILTERS: Array<{
  id: "all" | ThemeCategory;
  zh: string;
  en: string;
}> = [
  { id: "all", zh: `全部 (${THEME_PACKS.length})`, en: `All (${THEME_PACKS.length})` },
  ...THEME_CATEGORIES.map((cat) => ({ id: cat.id, zh: cat.nameZh, en: cat.nameEn })),
];

const CUSTOM_TONE_OPTIONS: Array<{
  id: ThemePlanTone;
  zh: string;
  en: string;
}> = [
  { id: "auto", zh: "自动风格", en: "Auto" },
  { id: "cute", zh: "软萌治愈", en: "Cute" },
  { id: "funny", zh: "搞笑玩梗", en: "Funny" },
  { id: "sarcastic", zh: "毒舌损友", en: "Witty" },
  { id: "polite", zh: "礼貌体面", en: "Polite" },
];

const CUSTOM_IDEA_CHIPS = [
  { zh: "💻 程序员改 Bug 上线日常", en: "💻 Programmer debugging & deploy day" },
  { zh: "🐱 我家小猫拆家偷吃实录", en: "🐱 Mischievous cat causing chaos at home" },
  { zh: "☕ 咖啡店老板客服贴纸", en: "☕ Cozy cafe owner customer chat stickers" },
  { zh: "🏃 健身自律与明天再练", en: "🏃 Gym motivation & skipping workout" },
];

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function decodeImageForCompression(
  file: File
): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      try {
        const bitmap = await createImageBitmap(file);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close(),
        };
      } catch {
        // Fall through to HTMLImageElement fallback
      }
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode reference image"));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function compressReferenceImage(
  file: File,
  maxDim = 768
): Promise<{ blob: Blob; mimeType: "image/webp" | "image/jpeg" }> {
  const decoded = await decodeImageForCompression(file);
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, maxDim / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));

    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(decoded.source, 0, 0, width, height);

    const webpBlob = await canvasToBlob(canvas, "image/webp", 0.78);
    if (webpBlob && webpBlob.type === "image/webp") {
      return { blob: webpBlob, mimeType: "image/webp" };
    }

    const jpegBlob = await canvasToBlob(canvas, "image/jpeg", 0.80);
    if (!jpegBlob) throw new Error("Image compression failed");
    return { blob: jpegBlob, mimeType: "image/jpeg" };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    decoded.cleanup();
  }
}

async function computeBlobSha256Hex(blob: Blob): Promise<string | undefined> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle?.digest) {
      return undefined;
    }
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

async function readLookReceipt(lookId: string, userId: string, signal: AbortSignal) {
  const res = await fetch(`/api/characters/explore?lookId=${encodeURIComponent(lookId)}`, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (res.status !== 200) throw new Error("Look status unconfirmed");
  const data = (await res.json()) as {
    lookId?: string;
    status?: string;
    remainingBalance?: number;
    rebateAmount?: number;
    canonicalSheetUrl?: string;
    sheetImageUrl?: string;
  };
  const { remainingBalance, rebateAmount, canonicalSheetUrl, sheetImageUrl } = data;
  if (data.lookId !== lookId || !isCreditBalance(remainingBalance)) {
    throw new Error("Invalid look receipt");
  }
  if (data.status === "REFUNDED") return { refunded: true, remainingBalance } as const;
  if (data.status !== "COMPLETED" || !canonicalSheetUrl || !sheetImageUrl ||
    canonicalLookSheet(canonicalSheetUrl, userId, lookId) !== canonicalSheetUrl ||
    canonicalLookSheet(sheetImageUrl, userId, lookId) !== canonicalSheetUrl ||
    (rebateAmount !== 0 && !isCreditCost(rebateAmount))) {
    throw new Error("Incomplete look receipt");
  }
  return { refunded: false, remainingBalance, rebateAmount, canonicalSheetUrl, sheetImageUrl } as const;
}

async function getStudioPreviews(urls: string[], signal?: AbortSignal) {
  // A remount can cancel draft restoration in the same turn.
  if (signal) {
    await Promise.resolve();
    signal.throwIfAborted();
  }
  const timeout = AbortSignal.timeout(20_000);
  const res = await fetch("/api/uploads/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { items } = (await res.json()) as { items?: Array<{ url: string; previewUrl: string }> };
  if (!Array.isArray(items) || items.some((item) =>
    !urls.includes(item?.url) || typeof item.previewUrl !== "string" || !item.previewUrl
  )) {
    throw new Error("Invalid preview response");
  }
  return new Map(items.map((item) => [item.url, item.previewUrl]));
}

export function StudioWorkspace({
  initialStyleId: linkedStyleId,
  initialThemeId: linkedThemeId,
  isRemix: linkedRemix = false,
  cost3x3: initialCost3x3,
  cost4x4: initialCost4x4,
  lookExploreCost: initialLookExploreCost = 2,
}: {
  initialStyleId?: string;
  initialThemeId?: string;
  isRemix?: boolean;
  cost3x3: number;
  cost4x4: number;
  lookExploreCost?: number;
}) {
  const copy = useCopy();
  const locale = useLocale();
  const isZh = locale === "zh";
  const market = useMemo(() => getMarketProfile(locale), [locale]);
  const { data: session, isPending: sessionLoading } = useSession();
  const userId = session?.user?.id ?? null;
  // StudioFromQuery remounts for each account and link. Decide before the
  // restore effect marks a new history entry, even if the draft saves later.
  const [applyLink] = useState(() =>
    !(linkedStyleId || linkedThemeId || linkedRemix) || canApplyStudioEntry(userId)
  );
  const initialStyleId = applyLink ? linkedStyleId : undefined;
  const initialThemeId = applyLink ? linkedThemeId : undefined;
  const isRemix = applyLink && linkedRemix;
  const summaryCosts = useSyncExternalStore(subscribeCreditsBalance, () => getCachedStudioCosts(userId), () => null);
  const [updatedCosts, setUpdatedCosts] = useState<Partial<StudioCreditCosts> | null>(null);
  const {
    cost3x3 = initialCost3x3,
    cost4x4 = initialCost4x4,
    lookExploreCost = initialLookExploreCost,
  } = { ...summaryCosts, ...updatedCosts };

  const validInitialStyle =
    STYLE_PRESETS.find((s) => s.id === initialStyleId)?.id ??
    STYLE_PRESETS.find((s) => s.id === market.defaultStyleId)?.id ??
    DEFAULT_STYLE_ID;
  const validInitialTheme =
    initialThemeId === CUSTOM_THEME_ID
      ? CUSTOM_THEME_ID
      : THEME_PACKS.find((t) => t.id === initialThemeId)?.id ??
        THEME_PACKS.find((t) => t.id === market.defaultThemeId)?.id ??
        THEME_PACKS[0].id;

  const [styleId, setStyleId] = useState(validInitialStyle);
  const [styleCategory, setStyleCategory] = useState<"all" | StyleCategory>("all");
  const [themeId, setThemeId] = useState(validInitialTheme);
  const [themeCategory, setThemeCategory] = useState<"all" | ThemeCategory>("all");
  const [pickerSlotIndex, setPickerSlotIndex] = useState<number | null>(null);
  const [customIdea, setCustomIdea] = useState("");
  const [customTone, setCustomTone] = useState<ThemePlanTone>("auto");
  const [planningTheme, setPlanningTheme] = useState(false);
  const [planNotice, setPlanNotice] = useState<{ type: "info" | "error"; text: string } | null>(null);
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkPasteText, setBulkPasteText] = useState("");
  const [gridSize, setGridSize] = useState<GridSize>("3x3");
  const [captionLanguage, setCaptionLanguage] = useState(() => getDefaultCaptionMode(locale));
  const [hideCaptions, setHideCaptions] = useState(false);
  const captionMode: CaptionMode = hideCaptions ? "none" : captionLanguage;
  const [captionFontId, setCaptionFontId] = useState<CaptionFontId>(DEFAULT_CAPTION_FONT_ID);
  const [slotPreviewDark, setSlotPreviewDark] = useState(false);
  const [poseVariant, setPoseVariant] = useState(0);
  const [userPrompt, setUserPrompt] = useState("");
  // Keep 16 distinct slots in the working pool so switching 3x3/4x4 never duplicates or wipes edits
  const [slots, setSlots] = useState<StickerSlotSnapshot[]>(() =>
    buildDefaultSlots(validInitialTheme, "4x4", getDefaultCaptionMode(locale))
  );
  const [editedIndices, setEditedIndices] = useState<number[]>([]);
  const [draftStatus, setDraftStatus] = useState<"loading" | "ready" | "failed" | "unreadable" | "temporary">("loading");
  const temporaryDraft = draftStatus === "temporary";
  const latestDraftPayloadRef = useRef<StudioDraft | null>(null);
  const draftEntryId = useRef<string | undefined>(undefined);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [showRemixBanner, setShowRemixBanner] = useState(isRemix);

  const [references, setReferences] = useState<UploadedReference[]>([]);
  const balance = useSyncExternalStore(subscribeCreditsBalance, () => getCachedCreditsBalance(userId), () => null);
  const [submitting, setSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [guestUploadNotice, setGuestUploadNotice] = useState(false);
  // Keep each blocked attempt distinct from asynchronous failures and previous clicks.
  const [error, setError] = useState<string | { reason: "sign-in" | "slots" } | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [activeJob, setActiveJob] = useState<ActivePackJob | null>(null);
  const [statusCheck, setStatusCheck] = useState<"checking" | "paused" | null>(null);
  const [recoveredNotice, setRecoveredNotice] = useState(false);

  // Character Lookbook & Anchor Lock state
  const [lockedAnchor, setLockedAnchor] = useState<LockedCharacterAnchor | null>(null);
  const [rebateLookId, setRebateLookId] = useState<string | null>(null);
  const [rebateAmount, setRebateAmount] = useState<number>(0);
  const [lookHistory, setLookHistory] = useState<LookHistoryEntry[]>([]);
  const [lookComparison, setLookComparison] = useState<SavedLookComparison>();
  const [lookRefinements, setLookRefinements] = useState<SavedLookRefinement[]>([]);
  const [submittedLook, setSubmittedLook] = useState<LookHistoryEntry | null>(null);
  const [activeLookIndex, setActiveLookIndex] = useState(0);
  const [exploringLook, setExploringLook] = useState(false);
  const [exploringMode, setExploringMode] = useState<LookExploreMode>("style_grid_2x2");
  const [lockingLook, setLockingLook] = useState(false);
  const [lookError, setLookError] = useState<string | null>(null);

  // Focused 3-step progressive studio flow (1: Character & Style, 2: Lookbook Preview, 3: Direct Pack & Generate)
  const [workflowStep, setWorkflowStep] = useState<StudioWorkflowStep>(() =>
    isRemix ? 3 : 1
  );
  const [showSlotEditor, setShowSlotEditor] = useState<boolean>(() => isRemix);
  // A second attempt must reveal the same warning again, even when the reason hasn't changed.
  const [stepHint, setStepHint] = useState<{ reason: "subject" | "upload" } | null>(null);
  const stepHintRef = useRef<HTMLDivElement>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const addPhotoRef = useRef<HTMLButtonElement | null>(null);
  const photoRoleRefs = useRef<(HTMLSelectElement | null)[]>([]);
  const photoFocusIndex = useRef<number | null>(null);
  const studioTopRef = useRef<HTMLDivElement | null>(null);
  const studioActionsRef = useRef<HTMLDivElement>(null);
  const pressingControl = useRef(false);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const removedRefIdsRef = useRef<Set<string>>(new Set());
  const referencesRef = useRef<UploadedReference[]>(references);
  referencesRef.current = references;
  // Guard all three actions synchronously, before React disables their controls.
  const workflowActionRef = useRef(false);
  const preparationRef = useRef<AbortSignal | null>(null);
  const planningRef = useRef<AbortController | null>(null);
  const copyRef = useRef(copy);
  copyRef.current = copy;

  // Wait for photo numbers and the validation hint to update before returning
  // focus from a control that was removed.
  useLayoutEffect(() => {
    const index = photoFocusIndex.current;
    if (index === null) return;
    photoFocusIndex.current = null;
    const target = references.length
      ? photoRoleRefs.current[Math.min(index, references.length - 1)]
      : addPhotoRef.current;
    target?.focus();
  }, [references, stepHint]);

  // Uploads and local preparation belong to this editor. Once a paid POST
  // starts, its own timeout and receipt recovery must survive navigation.
  useLayoutEffect(() => {
    const controller = new AbortController();
    preparationRef.current = controller.signal;
    return () => controller.abort();
  }, [userId]);

  useEffect(() => {
    if (error && typeof error === "string" && document.activeElement === document.body) {
      errorRef.current?.focus();
    }
  }, [error]);

  useEffect(() => {
    return () => planningRef.current?.abort();
  }, [userId, workflowStep, submitting, locale, userPrompt, styleId, themeId, customIdea, customTone, gridSize, captionMode, slots]);

  function revokePreviewUrl(url: string) {
    if (objectUrlsRef.current.has(url)) {
      URL.revokeObjectURL(url);
      objectUrlsRef.current.delete(url);
    }
  }

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  // Restore saved draft from sessionStorage once session state resolves
  // (isolates drafts across accounts and re-signs owned R2 references on reload / locale switch)
  useEffect(() => {
    if (sessionLoading || temporaryDraft) return;
    const currentUserId = session?.user?.id ?? null;
    const parsed = readStudioDraft(currentUserId);
    if (parsed === undefined) {
      latestDraftPayloadRef.current = null;
      setDraftStatus("unreadable");
      return;
    }
    const controller = new AbortController();
    draftEntryId.current = initialStyleId || initialThemeId || isRemix ? getStudioEntryId() : undefined;
    if (parsed) {
      const resumingEntry = Boolean(parsed.entryId && parsed.entryId === draftEntryId.current);
      if (typeof parsed.userPrompt === "string") setUserPrompt(parsed.userPrompt);
      if (typeof parsed.customIdea === "string") setCustomIdea(parsed.customIdea);
      setCustomTone(CUSTOM_TONE_OPTIONS.find((tone) => tone.id === parsed.customTone)?.id ?? "auto");
      if (typeof parsed.bulkPasteText === "string") setBulkPasteText(parsed.bulkPasteText);
      setShowBulkPaste(parsed.showBulkPaste === true);
      if ((resumingEntry || !initialStyleId) && parsed.styleId && STYLE_PRESETS.some((style) => style.id === parsed.styleId)) {
        setStyleId(parsed.styleId);
      }
      if (parsed.lookComparison && (resumingEntry || (!initialStyleId && !isRemix))) {
        const { mode, styleIds, pickerOpen } = parsed.lookComparison;
        const manual = Array.isArray(styleIds)
          ? [...new Set(styleIds.filter((id) => getStylePresetById(id)))].slice(0, 4)
          : undefined;
        setLookComparison({
          mode: mode === "variant_grid_2x2" ? mode : "style_grid_2x2",
          styleIds: manual,
          pickerOpen: pickerOpen === true,
          editing: parsed.lookComparison.editing === true,
        });
      }
      const nextGrid: GridSize = parsed.gridSize === "4x4" ? "4x4" : "3x3";
      if (parsed.gridSize === "3x3" || parsed.gridSize === "4x4") {
        setGridSize(nextGrid);
      }
      const nextMode: CaptionMode =
        isCaptionMode(parsed.captionMode) ? parsed.captionMode : getDefaultCaptionMode(locale);
      const savedLanguage = nextMode === "none" ? parsed.captionLanguage : nextMode;
      setHideCaptions(nextMode === "none");
      setCaptionLanguage(
        savedLanguage && CAPTION_LANGUAGES.includes(savedLanguage) ? savedLanguage : getDefaultCaptionMode(locale)
      );
      if (isCaptionFontId(parsed.captionFontId)) {
        setCaptionFontId(parsed.captionFontId);
      }

      const nextVariant =
        typeof parsed.poseVariant === "number"
          ? normalizePoseVariant(parsed.poseVariant)
          : 0;
      const canReuseDraftTheme =
        resumingEntry || !initialThemeId || parsed.themeId === validInitialTheme;

      if (
        canReuseDraftTheme &&
        parsed.themeId &&
        (parsed.themeId === CUSTOM_THEME_ID || THEME_PACKS.some((t) => t.id === parsed.themeId))
      ) {
        setThemeId(parsed.themeId);
        setPoseVariant(nextVariant);
        const restored = restoreDraftSlots(parsed.themeId, nextMode, nextVariant, parsed.slots);
        setSlots(restored);
        const edits = Array.isArray(parsed.editedIndices)
          ? parsed.editedIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < restored.length)
          : [];
        setEditedIndices([...new Set(edits)]);
        if (edits.length > 0) setShowSlotEditor(true);
      } else if (initialThemeId) {
        setPoseVariant(isRemix ? nextVariant : 0);
        setSlots(buildDefaultSlots(validInitialTheme, "4x4", nextMode, isRemix ? nextVariant : 0));
      }

      const ownedRefs = filterDraftReferencesForUser(parsed, currentUserId);
      const ownedAnchor = filterDraftLockedAnchorForUser(parsed, currentUserId);
      if (parsed.lookHistory?.length && parsed.ownerUserId === currentUserId) {
        setLookHistory(parsed.lookHistory);
        setLookRefinements(parsed.lookRefinements ?? []);
        setActiveLookIndex(Math.max(0, parsed.lookHistory.findIndex((entry) => entry.lookId === parsed.activeLookId)));
      }
      if (typeof parsed.rebateLookId === "string" && parsed.rebateLookId) {
        setRebateLookId(parsed.rebateLookId);
        setRebateAmount(isCreditCost(parsed.rebateAmount) ? parsed.rebateAmount : initialLookExploreCost);
      }
      if ((resumingEntry || !isRemix) && (parsed.workflowStep === 1 || parsed.workflowStep === 2 || parsed.workflowStep === 3)) {
        const hasDraftSubject = Boolean(
          (typeof parsed.userPrompt === "string" && parsed.userPrompt.trim()) ||
            ownedRefs.length > 0 ||
            ownedAnchor
        );
        if (parsed.workflowStep === 1 || hasDraftSubject) {
          setWorkflowStep(parsed.workflowStep);
        }
      }
      const urlsToSign = Array.from(
        new Set([
          ...ownedRefs.map((r) => r.url),
          ...(ownedAnchor ? [ownedAnchor.url] : []),
        ])
      );
      if (urlsToSign.length > 0) {
        setDraftStatus("loading");
        getStudioPreviews(urlsToSign, controller.signal)
          .then((previewMap) => {
            if (controller.signal.aborted) return;
            const restored: UploadedReference[] = ownedRefs
              .filter((ref) => previewMap.has(ref.url))
              .map((ref) => ({
                id: crypto.randomUUID(),
                url: ref.url,
                previewUrl: previewMap.get(ref.url)!,
                mimeType: ref.mimeType,
                role: ref.role,
                uploading: false,
              }));
            setReferences(restored);
            setLockedAnchor(ownedAnchor && previewMap.has(ownedAnchor.url)
              ? { ...ownedAnchor, previewUrl: previewMap.get(ownedAnchor.url)! }
              : null);
            setDraftStatus("ready");
          })
          .catch(() => {
            if (!controller.signal.aborted) setDraftStatus("failed");
          });
      } else {
        setDraftStatus("ready");
      }
    } else {
      setDraftStatus("ready");
    }

    return () => controller.abort();
  }, [sessionLoading, session?.user?.id, initialStyleId, initialThemeId, validInitialTheme, isRemix, locale, initialLookExploreCost, restoreAttempt, temporaryDraft]);

  // Debounced draft persistence in sessionStorage (~300ms) with immediate flush on pagehide/beforeunload
  const draftFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const flushDraft = useCallback(() => {
    if (draftFlushTimerRef.current !== null) {
      clearTimeout(draftFlushTimerRef.current);
      draftFlushTimerRef.current = null;
    }
    const pending = latestDraftPayloadRef.current;
    if (!pending) return true;
    const saved = writeStudioDraft(pending);
    if (saved) latestDraftPayloadRef.current = null;
    setDraftSaveFailed(!saved);
    return saved;
  }, []);

  useEffect(() => {
    if (draftStatus !== "ready" || sessionLoading) return;
    const persistableReferences: SavedDraftReference[] = references
      .filter((ref) => !ref.uploading && Boolean(ref.url))
      .map((ref) => ({
        url: ref.url,
        mimeType: ref.mimeType,
        role: ref.role,
      }));
    const nextDraft: StudioDraft = {
      ownerUserId: session?.user?.id ?? null,
      entryId: draftEntryId.current,
      userPrompt,
      styleId,
      themeId,
      customIdea,
      customTone,
      bulkPasteText,
      showBulkPaste,
      gridSize,
      captionMode,
      captionLanguage,
      captionFontId,
      poseVariant,
      slots,
      editedIndices,
      references: persistableReferences.length > 0 ? persistableReferences : undefined,
      lockedAnchor: lockedAnchor
        ? {
            url: lockedAnchor.url,
            mimeType: lockedAnchor.mimeType,
            styleId: lockedAnchor.styleId,
            sourceLookId: lockedAnchor.sourceLookId,
          }
        : undefined,
      lookHistory: submittedLook ? [...lookHistory, submittedLook] : lookHistory,
      lookComparison,
      lookRefinements,
      activeLookId: submittedLook?.lookId ?? lookHistory[activeLookIndex]?.lookId,
      rebateLookId: rebateLookId ?? undefined,
      rebateAmount: rebateLookId && rebateAmount > 0 ? rebateAmount : undefined,
      workflowStep,
    };
    latestDraftPayloadRef.current = nextDraft;

    draftFlushTimerRef.current = setTimeout(flushDraft, 300);

    return () => {
      if (draftFlushTimerRef.current !== null) {
        clearTimeout(draftFlushTimerRef.current);
        draftFlushTimerRef.current = null;
      }
    };
  }, [
    flushDraft,
    draftStatus,
    sessionLoading,
    session?.user?.id,
    userPrompt,
    styleId,
    themeId,
    customIdea,
    customTone,
    bulkPasteText,
    showBulkPaste,
    gridSize,
    captionMode,
    captionLanguage,
    captionFontId,
    poseVariant,
    slots,
    editedIndices,
    references,
    lockedAnchor,
    lookHistory,
    lookComparison,
    lookRefinements,
    submittedLook,
    activeLookIndex,
    rebateLookId,
    rebateAmount,
    workflowStep,
  ]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      // The first failed write can happen here, before the debounce expires.
      const saved = flushDraft();
      if (saved && referencesRef.current.every((ref) => ref.url)) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("pagehide", flushDraft);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("pagehide", flushDraft);
      window.removeEventListener("beforeunload", beforeUnload);
      flushDraft();
    };
  }, [flushDraft]);

  const activeSlotCount = gridSize === "4x4" ? 16 : 9;

  const visibleSlots = useMemo(() => {
    const visible = slots.slice(0, activeSlotCount);
    if (!hideCaptions) return visible;
    const defaults = buildDefaultSlots(themeId, gridSize, "none", poseVariant);
    return visible.map((slot, index) =>
      isCustomCaptionPoseMatch(slot.caption, slot.pose) ? defaults[index] : { ...slot, caption: "" }
    );
  }, [slots, activeSlotCount, hideCaptions, themeId, gridSize, poseVariant]);

  const discount = rebateLookId ? rebateAmount : 0;
  const net3x3Cost = Math.max(1, cost3x3 - discount);
  const net4x4Cost = Math.max(1, cost4x4 - discount);
  const currentCost = gridSize === "4x4" ? net4x4Cost : net3x3Cost;
  const activeRebate = (gridSize === "4x4" ? cost4x4 : cost3x3) - currentCost;
  const jobInProgress = activeJob?.status === "PENDING" || activeJob?.status === "PROCESSING";
  const isGenerating = submitting || jobInProgress;
  const activeLook = lookHistory[activeLookIndex];
  const activeRefinement = lookRefinements.find((edit) =>
    edit.lookId === activeLook?.lookId && edit.cellIndex === activeLook.selectedCellIndex
  );
  const pendingPreview = activeLook && !activeLook.candidates ? activeLook : null;
  const pendingRefinement = pendingPreview
    ? lookRefinements.find((edit) => edit.submittedLookId === pendingPreview.lookId)
    : undefined;
  const lookToLoad = (draftStatus === "ready" || temporaryDraft) && workflowStep === 2 && !isGenerating &&
    pendingPreview?.candidates === undefined ? pendingPreview : null;
  const lookBusy = exploringLook || lockingLook || Boolean(lookToLoad);
  const workflowBusy = isGenerating || lookBusy;
  const hasInsufficientCredits =
    Boolean(session?.user) && balance !== null && balance < currentCost;

  // Temporary edits must never overwrite a draft we couldn't read.
  useEffect(() => {
    if ((!isGenerating || statusCheck) && !lookBusy && !temporaryDraft) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isGenerating, statusCheck, lookBusy, temporaryDraft]);

  // Fetch credit balance (via shared dedup store) and recover any unfinished/lost-response generation request
  useEffect(() => {
    setActiveJob(null);
    setStatusCheck(null);
    setUpdatedCosts(null);
    if (!userId) return;
    setGuestUploadNotice(false);
    void fetchCreditsBalanceSummary({ userId });

    const pending = readPendingGeneration(userId);
    if (pending) {
      setActiveJob(pendingJob(pending.packId, pending.gridSize));
      setStatusCheck("checking");
    }
  }, [userId]);

  // Moving from queued to processing must not restart the polling deadline.
  const activeJobId = jobInProgress ? activeJob.id : null;
  const activeJobGridSize = activeJob?.gridSize;

  const clearUsedRebate = useCallback(() => {
    if (!rebateLookId) return;
    setLookHistory((history) => history.map((entry) =>
      entry.lookId === rebateLookId ? { ...entry, rebateAmount: 0 } : entry
    ));
    setRebateLookId(null);
    setRebateAmount(0);
  }, [rebateLookId]);

  const finishDeletedRequest = useCallback((owner: string, packId: string) => {
    clearPendingGeneration(owner, packId);
    setStatusCheck(null);
    setActiveJob(null);
    setRecoveredNotice(false);
    setError(copy("This sticker pack was deleted. Generating it again will cost credits."));
    void fetchCreditsBalanceSummary({ userId: owner, force: true });
  }, [copy]);

  // Poll active generation job with chained backoff (2s -> 3s -> 5s), AbortController, and 6.5m ceiling
  useEffect(() => {
    if (!userId || !activeJobId || !activeJobGridSize || statusCheck === "paused") {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const MAX_POLL_DURATION_MS = 6.5 * 60 * 1000;
    const deadline = setTimeout(() => {
      cancelled = true;
      controller.abort();
      setStatusCheck("paused");
    }, MAX_POLL_DURATION_MS);
    let attempt = 0;

    const nextDelayMs = (n: number) => (n <= 2 ? 2000 : n <= 6 ? 3000 : 5000);

    const pollOnce = async () => {
      if (cancelled) return;
      attempt++;
      try {
        const res = await fetchPackStatus(activeJobId, controller.signal);
        if (cancelled) return;
        if (res.status === 410) {
          const deletion = await res.json().catch(() => null);
          if (cancelled) return;
          if (isDeletionReceipt(deletion, activeJobId)) {
            finishDeletedRequest(userId, activeJobId);
            return;
          }
        }
        if (res.status === 401 || res.status === 404 || res.status === 410) {
          // A lookup can beat the original POST to the insert. Release the UI,
          // but keep the request ID so retrying the same draft stays idempotent.
          setStatusCheck(null);
          setError(
            errorCopy(
              copyRef.current,
              res.status === 401 ? "Unauthorized" : "Sticker pack not found",
              "Failed to start generation"
            )
          );
          setActiveJob(null);
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as { pack?: ActivePackJob };
          if (cancelled) return;
          if (isExpectedJob(data?.pack, activeJobId, activeJobGridSize)) {
            setActiveJob(data.pack);
            if (data.pack.status === "COMPLETED" || data.pack.status === "FAILED") {
              setStatusCheck(null);
              clearPendingGeneration(userId, activeJobId);
              if (data.pack.status === "COMPLETED") clearUsedRebate();
              void fetchCreditsBalanceSummary({ userId, force: true });
              return;
            }
          }
        }
      } catch {
        // Retry a timed-out read with backoff unless the entire poll was cancelled.
        if (cancelled) return;
      }

      if (!cancelled) {
        timer = setTimeout(pollOnce, nextDelayMs(attempt));
      }
    };

    timer = setTimeout(pollOnce, statusCheck === "checking" ? 0 : nextDelayMs(0));

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(deadline);
      if (timer) clearTimeout(timer);
    };
  }, [activeJobId, activeJobGridSize, statusCheck, userId, clearUsedRebate, finishDeletedRequest]);

  function revealStudioControl(control: Element) {
    const box = control.getBoundingClientRect();
    const top = (document.querySelector("header")?.getBoundingClientRect().bottom ?? 0) + 6;
    let bottom = document.documentElement.clientHeight - 6;
    const actions = studioActionsRef.current;
    if (actions && !actions.contains(control)) {
      const style = getComputedStyle(actions);
      const bar = actions.getBoundingClientRect();
      // Coming back from the footer moves the bar down to its sticky position.
      if (style.position === "sticky" && box.left < bar.right && box.right > bar.left) {
        bottom -= bar.height + parseFloat(style.bottom);
      }
    }
    // Native Tab navigation can leave a focused control underneath either sticky surface.
    if (box.top < top || box.bottom > bottom) {
      window.scrollBy(0, box.top + box.height / 2 - (top + bottom) / 2);
    }
  }

  function navigateToStep(nextStep: StudioWorkflowStep, options?: { skipValidation?: boolean }) {
    if (workflowActionRef.current || workflowBusy) return;
    if (nextStep > 1 && !options?.skipValidation) {
      const hasInput = Boolean(userPrompt.trim() || referencesRef.current.length > 0 || lockedAnchor);
      if (!hasInput) {
        setStepHint({ reason: "subject" });
        return;
      }
      if (anyUploading) {
        setStepHint({ reason: "upload" });
        return;
      }
    }
    setStepHint(null);
    setWorkflowStep(nextStep);
    if (typeof window !== "undefined") {
      studioTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function handleSelectTheme(nextThemeId: string) {
    if (nextThemeId === themeId) return;
    setThemeId(nextThemeId);
    setPoseVariant(0);
    setEditedIndices([]);
    setPlanNotice(null);
    setSlots(buildDefaultSlots(nextThemeId, "4x4", captionMode, 0));
    if (isCustomThemeId(nextThemeId)) {
      setShowSlotEditor(true);
    }
  }

  function handleSelectGridSize(nextGrid: GridSize) {
    setGridSize(nextGrid);
  }

  function handleSelectCaptionMode(nextMode: CaptionMode) {
    setHideCaptions(nextMode === "none");
    if (nextMode === "none") return;
    setCaptionLanguage(nextMode);
    setSlots((previous) => previous.map((slot) => {
      if (slot.customPose?.trim() || (isCustomThemeId(themeId) && !slot.sourceThemeId)) return slot;
      const preset = getSlotSourcePreset(themeId, slot)?.slotPreset;
      const text = slot.caption.trim();
      if (!text && editedIndices.includes(slot.index)) return slot;
      if (!preset || (text && text !== getDefaultSlotCaption(preset, captionLanguage))) return slot;
      return { ...slot, caption: getDefaultSlotCaption(preset, nextMode) };
    }));
  }

  function replaceVisibleSlots(replacements: StickerSlotSnapshot[]) {
    setSlots((previous) => [...replacements, ...previous.slice(activeSlotCount)]);
    setEditedIndices((previous) => previous.filter((index) => index >= activeSlotCount));
  }

  function handleResetSlots() {
    setPoseVariant(0);
    replaceVisibleSlots(buildDefaultSlots(themeId, gridSize, captionMode, 0));
  }

  function handleRandomMix() {
    replaceVisibleSlots(buildRandomMixSlots(gridSize, captionMode));
  }

  function handleShufflePoses() {
    const nextVariant = normalizePoseVariant(poseVariant + 1);
    setPoseVariant(nextVariant);
    const nextDefaults = buildDefaultSlots(themeId, "4x4", captionMode, nextVariant);
    setSlots((prev) =>
      nextDefaults.map((def, idx) => {
        const existing = prev[idx];
        if (!existing) return def;
        if (idx >= activeSlotCount) return existing;
        const currentCaption = existing.caption ?? def.caption;

        if (existing.customPose?.trim()) {
          const custom = buildCustomActionPose(existing.customPose, nextVariant);
          return {
            ...existing,
            pose: custom.pose,
            poseZh: custom.poseZh,
            caption: currentCaption,
          };
        }

        if (existing.sourceThemeId && typeof existing.sourceSlotIndex === "number") {
          const source = getSlotSourcePreset(themeId, existing);
          if (source) {
            const chosen = getSlotPoseVariant(source.slotPreset, nextVariant);
            return {
              ...existing,
              sourceVariantIndex: nextVariant,
              pose: chosen.pose,
              poseZh: chosen.poseZh,
              caption: currentCaption,
            };
          }
        }

        if (
          currentCaption.trim().length > 0 &&
          !isDefaultSlotCaption(themeId, idx, captionLanguage, currentCaption)
        ) {
          const custom = buildCustomCaptionPose(currentCaption, nextVariant);
          return {
            index: idx,
            pose: custom.pose,
            poseZh: custom.poseZh,
            caption: currentCaption,
          };
        }

        return {
          ...def,
          caption: currentCaption,
        };
      })
    );
  }

  function handleShuffleSingleSlot(index: number) {
    setSlots((prev) =>
      prev.map((slot) =>
        slot.index === index ? cycleSingleSlotPose(themeId, slot, poseVariant) : slot
      )
    );
  }

  function handleSlotActionChange(index: number, nextVal: string) {
    setSlots((prev) =>
      prev.map((slot) => {
        if (slot.index !== index) return slot;
        if (nextVal.trim().length === 0) {
          return {
            ...slot,
            customPose: nextVal,
          };
        }
        const custom = buildCustomActionPose(nextVal, poseVariant);
        return {
          ...slot,
          customPose: nextVal,
          pose: custom.pose,
          poseZh: custom.poseZh,
          sourceThemeId: undefined,
          sourceSlotIndex: undefined,
        };
      })
    );
  }

  function handleSlotActionBlur(index: number) {
    setSlots((prev) =>
      prev.map((slot) => {
        if (slot.index !== index) return slot;
        if (slot.customPose === undefined) return slot;
        if (slot.customPose.trim() === "") {
          if (isCustomThemeId(themeId)) {
            return {
              index,
              pose: "",
              poseZh: "",
              caption: slot.caption,
              customPose: "",
            };
          }
          const fallback = buildDefaultSlots(themeId, "4x4", captionMode, poseVariant)[index];
          if (!fallback) return { ...slot, customPose: undefined };
          if (
            slot.caption.trim().length > 0 &&
            !isDefaultSlotCaption(themeId, index, captionLanguage, slot.caption)
          ) {
            const customCap = buildCustomCaptionPose(slot.caption.trim(), poseVariant);
            return {
              index,
              pose: customCap.pose,
              poseZh: customCap.poseZh,
              caption: slot.caption,
            };
          }
          return {
            ...fallback,
            caption: slot.caption,
          };
        }
        const clean = sanitizeCustomAction(slot.customPose);
        const custom = buildCustomActionPose(clean, poseVariant);
        return {
          ...slot,
          customPose: clean,
          pose: custom.pose,
          poseZh: custom.poseZh,
        };
      })
    );
  }

  function handleFillEmptySlots() {
    setPlanNotice(null);
    const pool = hideCaptions ? [...visibleSlots, ...slots.slice(activeSlotCount)] : slots;
    const filled = fillEmptySlotsFromLibrary(pool, captionMode, activeSlotCount);
    setSlots(hideCaptions ? filled.map((slot, index) =>
      slot === pool[index] ? slots[index] : { ...slot, caption: slots[index].caption }
    ) : filled);
  }

  function handleClearCustomSlots() {
    setPlanNotice(null);
    replaceVisibleSlots(buildBlankCustomSlots(gridSize));
  }

  function handleApplyBulkPaste() {
    replaceVisibleSlots(parseBulkSlotLines(bulkPasteText, gridSize, captionMode, poseVariant));
    setShowBulkPaste(false);
    setPlanNotice({
      type: "info",
      text: copy("Imported custom lines into slots. Fill remaining blanks or click Auto-Fill Blanks."),
    });
  }

  async function handleAiPlanTheme() {
    if (planningRef.current) return;
    setPlanNotice(null);
    if (!session?.user) {
      setPlanNotice({
        type: "info",
        text: copy("Sign in to use AI theme planning, or use bulk paste / manual editing below."),
      });
      return;
    }
    if (customIdea.trim().length < 2) {
      setPlanNotice({
        type: "error",
        text: copy("Please enter a theme idea (at least 2 characters)."),
      });
      return;
    }

    const controller = new AbortController();
    planningRef.current = controller;
    setPlanningTheme(true);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]);
      const res = await fetch("/api/themes/plan", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea: customIdea.trim(),
          gridSize,
          captionMode,
          tone: customTone,
          locale,
          styleId,
          subjectDescription: userPrompt.trim().slice(0, 300),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        slots?: StickerSlotSnapshot[];
        error?: string;
        code?: string;
      };
      signal.throwIfAborted();

      if (!res.ok) {
        if (data.code === "LLM_NOT_CONFIGURED") {
          setPlanNotice({
            type: "info",
            text: copy("AI theme planning endpoint is wired up, but no text LLM key (LLM_ENHANCE_API_KEY / LLM_THEME_PLAN_API_KEY) is configured yet. Use Bulk Paste, Auto-Fill Blanks, or edit slots directly below."),
          });
        } else {
          setPlanNotice({
            type: "error",
            text: errorCopy(copy, data.error, "Failed to generate theme plan.", data.code),
          });
        }
        return;
      }

      if (
        !Array.isArray(data?.slots) || data.slots.length !== activeSlotCount ||
        !data.slots.every((slot, index) =>
          slot?.index === index && typeof slot.pose === "string" && slot.pose.trim() &&
          typeof slot.customPose === "string" && slot.customPose.trim() &&
          typeof slot.caption === "string" && (captionMode === "none" ? !slot.caption : slot.caption.trim())
        )
      ) {
        setPlanNotice({ type: "error", text: copy("Failed to generate theme plan.") });
        return;
      }
      replaceVisibleSlots(data.slots);
      setPlanNotice({
        type: "info",
        text: copy("✨ Planned {value0} custom poses! Tweak any slot before generating.", { value0: data.slots.length }),
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      setPlanNotice({
        type: "error",
        text: errorCopy(copy, err, "Network error"),
      });
    } finally {
      planningRef.current = null;
      setPlanningTheme(false);
    }
  }

  function handleResetSingleSlot(index: number) {
    const def = buildDefaultSlots(themeId, "4x4", captionMode, poseVariant)[index];
    if (!def) return;
    setEditedIndices((prev) => prev.filter((i) => i !== index));
    setSlots((prev) => prev.map((slot) => (slot.index === index ? def : slot)));
  }

  function handlePickSlotFromLibrary(pick: ActionPickerSelection) {
    if (pickerSlotIndex === null) return;
    const targetIdx = pickerSlotIndex;
    const isSameDefaultSlot =
      pick.sourceThemeId === themeId && pick.sourceSlotIndex === targetIdx;
    setSlots((prev) =>
      prev.map((slot) => {
        if (slot.index !== targetIdx) return slot;
        return {
          index: targetIdx,
          pose: pick.pose,
          sourceVariantIndex: 0,
          poseZh: pick.poseZh,
          caption: pick.applyCaption ? pick.caption : slot.caption,
          sourceThemeId: isSameDefaultSlot ? undefined : pick.sourceThemeId,
          sourceSlotIndex: isSameDefaultSlot ? undefined : pick.sourceSlotIndex,
          customPose: undefined,
        };
      })
    );
    setPickerSlotIndex(null);
  }

  function updateSlotCaption(index: number, caption: string) {
    caption = truncateCaption(caption);
    const trimmed = caption.trim();
    const isCustom = !isDefaultSlotCaption(themeId, index, captionMode, trimmed);

    setEditedIndices((prev) => {
      if (isCustom) {
        return prev.includes(index) ? prev : [...prev, index];
      }
      return prev.filter((i) => i !== index);
    });

    const presetDefault = buildDefaultSlots(themeId, "4x4", captionMode, poseVariant)[index];
    setSlots((prev) =>
      prev.map((slot) => {
        if (slot.index !== index) return slot;
        if ((slot.customPose && slot.customPose.trim().length > 0) || slot.sourceThemeId) {
          return { ...slot, caption };
        }
        if (isCustom && trimmed) {
          const custom = buildCustomCaptionPose(trimmed, poseVariant);
          return { ...slot, caption, pose: custom.pose, poseZh: custom.poseZh, sourceVariantIndex: undefined };
        }
        return {
          ...slot,
          caption,
          pose: presetDefault?.pose ?? slot.pose,
          sourceVariantIndex: presetDefault?.sourceVariantIndex,
          poseZh: presetDefault?.poseZh ?? slot.poseZh,
        };
      })
    );
  }

  async function handleFileSelect(files: FileList | null) {
    const signal = preparationRef.current;
    if (!files || files.length === 0 || !signal || signal.aborted) return;
    setError(null);

    if (!session?.user) {
      setGuestUploadNotice(true);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setGuestUploadNotice(false);
    const currentCount = referencesRef.current.length;
    const remaining = Math.max(0, 4 - currentCount);
    const selected = Array.from(files)
      .filter((file) => file.type.startsWith("image/"))
      .slice(0, remaining);

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (selected.length === 0) return;

    const candidateEntries = selected.map((file, idx) => {
      const tempId = crypto.randomUUID();
      const previewUrl = URL.createObjectURL(file);
      objectUrlsRef.current.add(previewUrl);
      return {
        file,
        tempId,
        previewUrl,
        role: (currentCount === 0 && idx === 0 ? "character" : "outfit") as UploadedReference["role"],
      };
    });

    // Enforce max 4 references atomically inside functional updater + ref so rapid multi-drop
    // can never exceed 4 references (+ 1 locked anchor = 5 max).
    const slotsLeft = Math.max(0, 4 - referencesRef.current.length);
    const accepted = candidateEntries.slice(0, slotsLeft);
    const dropped = candidateEntries.slice(slotsLeft);
    for (const item of dropped) {
      revokePreviewUrl(item.previewUrl);
    }
    if (accepted.length === 0) return;

    const newPlaceholders: UploadedReference[] = accepted.map(({ tempId, previewUrl, role }) => ({
      id: tempId,
      previewUrl,
      url: "",
      mimeType: "image/webp",
      role,
      uploading: true,
      isLocalPreview: true,
    }));
    referencesRef.current = [...referencesRef.current, ...newPlaceholders].slice(0, 4);
    setReferences((prev) => {
      const existingIds = new Set(prev.map((r) => r.id));
      const fresh = newPlaceholders.filter((p) => !existingIds.has(p.id));
      const next = [...prev, ...fresh].slice(0, 4);
      referencesRef.current = next;
      return next;
    });

    // Phase 1: compress and hash all selected files in parallel.
    const prepared = await Promise.all(
      accepted.map(async (entry): Promise<UploadedReference | null> => {
        try {
          const { blob, mimeType } = await compressReferenceImage(entry.file, 768);
          if (signal.aborted) return null;
          const sha256 = await computeBlobSha256Hex(blob);
          if (signal.aborted) return null;

          if (removedRefIdsRef.current.has(entry.tempId)) {
            removedRefIdsRef.current.delete(entry.tempId);
            revokePreviewUrl(entry.previewUrl);
            return null;
          }

          const compressedPreviewUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.add(compressedPreviewUrl);

          setReferences((prev) => {
            const exists = prev.some((item) => item.id === entry.tempId);
            if (!exists) {
              revokePreviewUrl(compressedPreviewUrl);
              return prev;
            }
            return prev.map((item) =>
              item.id === entry.tempId
                ? {
                    ...item,
                    previewUrl: compressedPreviewUrl,
                    mimeType,
                    blob,
                    sha256,
                    isLocalPreview: true,
                  }
                : item
            );
          });

          revokePreviewUrl(entry.previewUrl);
          return {
            id: entry.tempId,
            url: "",
            uploading: true,
            isLocalPreview: true,
            role: entry.role,
            previewUrl: compressedPreviewUrl,
            mimeType,
            blob,
            sha256,
          };
        } catch (err) {
          if (signal.aborted || removedRefIdsRef.current.delete(entry.tempId)) return null;
          revokePreviewUrl(entry.previewUrl);
          setError(errorCopy(copy, err, "Failed to upload reference image"));
          setReferences((prev) => prev.filter((item) => item.id !== entry.tempId));
          return null;
        }
      })
    );

    // Phase 2: a failed photo can reuse its compressed blob without touching the others.
    await Promise.all(prepared.map((item) => item && uploadPreparedPhoto(item, signal)));
  }

  async function uploadPreparedPhoto(photo: UploadedReference, signal: AbortSignal) {
    if (signal.aborted || removedRefIdsRef.current.delete(photo.id)) return;
    try {
      const uploaded = await uploadPendingReference(photo, signal);
      if (signal.aborted || removedRefIdsRef.current.delete(photo.id)) return;
      if (uploaded.replacedLocalPreview) revokePreviewUrl(photo.previewUrl);
      setReferences((prev) => prev.map((ref) => ref.id === photo.id ? {
        ...ref,
        url: uploaded.url,
        previewUrl: uploaded.previewUrl,
        uploading: false,
        uploadError: undefined,
        blob: undefined,
        isLocalPreview: uploaded.replacedLocalPreview ? false : ref.isLocalPreview,
      } : ref));
    } catch (err) {
      if (signal.aborted || removedRefIdsRef.current.delete(photo.id)) return;
      const uploadError = errorCopy(copy, err, "Failed to upload reference image");
      setReferences((prev) => prev.map((ref) =>
        ref.id === photo.id ? { ...ref, uploading: false, uploadError } : ref
      ));
    }
  }

  function retryPhotoUpload(photo: UploadedReference, index: number) {
    const signal = preparationRef.current;
    if (!signal || signal.aborted || photo.uploading || photo.url || !photo.blob) return;
    photoFocusIndex.current = index;
    setError(null);
    setReferences((prev) => prev.map((ref) =>
      ref.id === photo.id ? { ...ref, uploading: true, uploadError: undefined } : ref
    ));
    void uploadPreparedPhoto(photo, signal);
  }

  function removeReference(id: string, index: number) {
    photoFocusIndex.current = index;
    const removed = referencesRef.current.find((r) => r.id === id);
    if (removed?.uploading) removedRefIdsRef.current.add(id);
    if (removed) revokePreviewUrl(removed.previewUrl);
    referencesRef.current = referencesRef.current.filter((r) => r.id !== id);
    setReferences((prev) => {
      const next = prev.filter((r) => r.id !== id);
      referencesRef.current = next;
      return next;
    });
  }

  function updateReferenceRole(id: string, role: UploadedReference["role"]) {
    setReferences((prev) => prev.map((r) => (r.id === id ? { ...r, role } : r)));
  }

  async function uploadPendingReference(ref: UploadedReference, signal: AbortSignal): Promise<{
    id: string;
    url: string;
    previewUrl: string;
    mimeType: string;
    role: UploadedReference["role"];
    replacedLocalPreview: boolean;
  }> {
    if (ref.url) {
      return {
        id: ref.id,
        url: ref.url,
        previewUrl: ref.previewUrl,
        mimeType: ref.mimeType,
        role: ref.role,
        replacedLocalPreview: false,
      };
    }

    if (!ref.blob) {
      throw new DisplayError("Failed to upload reference image");
    }

    const uploaded = await uploadReferenceBlob(ref.blob, ref.mimeType, signal, ref.sha256);
    const previewUrl = uploaded.previewUrl || ref.previewUrl;
    return {
      id: ref.id,
      url: uploaded.url,
      previewUrl,
      mimeType: ref.mimeType,
      role: ref.role,
      replacedLocalPreview: previewUrl !== ref.previewUrl,
    };
  }

  const anyUploading = useMemo(() => references.some((r) => r.uploading), [references]);

  const orderedStyles = useMemo(
    () => getOrderedStylesForLocale(locale, STYLE_PRESETS),
    [locale]
  );

  const orderedThemes = useMemo(
    () => getOrderedThemesForLocale(locale, THEME_PACKS),
    [locale]
  );

  const visibleStyles = useMemo(() => {
    if (styleCategory === "all") return orderedStyles;
    return orderedStyles.filter((s) => s.category === styleCategory);
  }, [styleCategory, orderedStyles]);

  const visibleThemes = useMemo(() => {
    return orderedThemes.filter((theme) => !theme.storyMode &&
      (themeCategory === "all" || theme.category === themeCategory));
  }, [themeCategory, orderedThemes]);

  const activeStyle = useMemo(
    () => getStylePresetById(styleId) ?? STYLE_PRESETS[0],
    [styleId]
  );

  const activeStyleTreatment = useMemo(
    () => getStyleVisualTreatment(activeStyle.id),
    [activeStyle.id]
  );

  const resolvedCaptionFont = useMemo(
    () => resolveEffectiveCaptionFont(captionFontId, activeStyle.id),
    [captionFontId, activeStyle.id]
  );

  const autoMatchedCaptionFont = useMemo(
    () => resolveEffectiveCaptionFont("auto", activeStyle.id),
    [activeStyle.id]
  );

  const primaryReferenceUrl = useMemo(
    () =>
      references.find((r) => r.role === "character" || r.role === "pet")?.previewUrl ??
      references[0]?.previewUrl,
    [references]
  );

  const fontSampleCaption = useMemo(() => {
    const firstCaption = visibleSlots.find((s) => s.caption.trim().length > 0)?.caption.trim();
    return firstCaption || copy("OK!");
  }, [visibleSlots, copy]);

  const activeTheme = useMemo(
    () => getThemePackById(themeId) ?? THEME_PACKS[0],
    [themeId]
  );

  const isCustomTheme = isCustomThemeId(themeId);
  const storyboard = activeTheme.storyMode ? groupStories(visibleSlots, activeTheme.storyMode) : null;

  const emptySlotCount = useMemo(
    () => visibleSlots.filter((s) => isSlotEmpty(s)).length,
    [visibleSlots]
  );

  const hasPetRef = useMemo(
    () => references.some((r) => r.role === "pet"),
    [references]
  );

  // Both photos and generated candidates need a confirmed object before any
  // downstream generation. The presign and PUT share one upload deadline.
  async function uploadReferenceBlob(
    blob: Blob,
    mimeType: string,
    preparation: AbortSignal,
    preparedHash?: string
  ) {
    const sha256 = preparedHash ?? await computeBlobSha256Hex(blob);
    preparation.throwIfAborted();
    const signal = AbortSignal.any([preparation, AbortSignal.timeout(60_000)]);
    const presignRes = await fetch("/api/uploads/presign", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentType: mimeType, fileSize: blob.size, sha256 }),
    });
    if (presignRes.status === 401) {
      setGuestUploadNotice(true);
      throw new DisplayError("Please sign in before uploading photos");
    }
    if (!presignRes.ok) {
      const failure = (await presignRes.json().catch(() => null)) as { error?: string; code?: string } | null;
      const err = new Error(failure?.error ?? "Failed to initialize upload") as Error & { code?: string };
      if (failure?.code) err.code = failure.code;
      throw err;
    }

    const presign = (await presignRes.json()) as {
      alreadyExists?: boolean;
      uploadUrl?: string | null;
      method?: string;
      headers?: Record<string, string>;
      objectUrl?: string;
      url?: string;
      previewUrl?: string | null;
    } | null;
    const url = presign?.objectUrl ?? presign?.url;
    if (!presign || !userId || typeof url !== "string" || !isReferenceUrlForUser(url, userId)) {
      throw new DisplayError("Failed to upload reference image");
    }

    if (presign.alreadyExists !== true) {
      if (typeof presign.uploadUrl !== "string" || !presign.uploadUrl.trim() ||
          (presign.method !== undefined && presign.method !== "PUT")) {
        throw new DisplayError("Failed to upload reference image");
      }
      const putRes = await fetch(presign.uploadUrl, {
        method: "PUT",
        signal,
        headers: { ...presign.headers, "Content-Type": mimeType },
        body: blob,
      });
      // The media Worker returns 409 if another upload already stored this file.
      if (!putRes.ok && putRes.status !== 409) {
        throw new DisplayError("Failed to upload reference image");
      }
    }

    signal.throwIfAborted();
    const previewUrl = typeof presign.previewUrl === "string" ? presign.previewUrl.trim() : "";
    return { url, previewUrl, mimeType };
  }

  async function ensureUploadedReferences(signal: AbortSignal): Promise<
    Array<{
      url: string;
      role: UploadedReference["role"];
      mimeType: string;
    }>
  > {
    const activeSnapshot = referencesRef.current.filter(
      (ref) => !removedRefIdsRef.current.has(ref.id)
    );
    const pendingRefs = activeSnapshot.filter((ref) => !ref.url);
    if (pendingRefs.length === 0) {
      return activeSnapshot.map((r) => ({
        url: r.url,
        role: r.role,
        mimeType: r.mimeType,
      }));
    }

    const pendingIds = new Set(pendingRefs.map((ref) => ref.id));
    setReferences((prev) =>
      prev.map((item) => (pendingIds.has(item.id) ? { ...item, uploading: true } : item))
    );

    try {
      const settled = await Promise.allSettled(
        activeSnapshot.map((ref) => uploadPendingReference(ref, signal))
      );
      const succeededById = new Map<
        string,
        Awaited<ReturnType<typeof uploadPendingReference>>
      >();
      let firstError: unknown = null;

      for (const entry of settled) {
        if (entry.status === "fulfilled") {
          succeededById.set(entry.value.id, entry.value);
        } else if (firstError === null) {
          firstError = entry.reason;
        }
      }

      setReferences((prev) => {
        const next = prev.map((item) => {
          const uploaded = succeededById.get(item.id);
          if (uploaded) {
            if (uploaded.replacedLocalPreview) {
              revokePreviewUrl(item.previewUrl);
            }
            return {
              ...item,
              url: uploaded.url,
              previewUrl: uploaded.previewUrl,
              uploading: false,
              uploadError: undefined,
              blob: undefined,
              isLocalPreview: uploaded.replacedLocalPreview ? false : item.isLocalPreview,
            };
          }
          return pendingIds.has(item.id) ? { ...item, uploading: false } : item;
        });
        referencesRef.current = next;
        return next;
      });

      if (firstError !== null) {
        throw firstError;
      }

      // Filter out any photo the user removed while upload was in flight.
      const stillPresentIds = new Set(referencesRef.current.map((r) => r.id));
      return activeSnapshot
        .filter((ref) => !removedRefIdsRef.current.has(ref.id) && stillPresentIds.has(ref.id))
        .map((ref) => {
          const uploaded = succeededById.get(ref.id)!;
          return {
            url: uploaded.url,
            role: uploaded.role,
            mimeType: uploaded.mimeType,
          };
        });
    } catch (uploadErr) {
      setReferences((prev) =>
        prev.map((item) => (pendingIds.has(item.id) ? { ...item, uploading: false } : item))
      );
      throw uploadErr;
    }
  }

  function insufficientCreditsMessage(cost: number) {
    return isBillingPageEnabled()
      ? copy("Not enough credits (needs {value0}). Please top up on Pricing.", { value0: cost })
      : copy("Insufficient credits (needs {value0}).", { value0: cost });
  }

  const dismissLookPreview = useCallback(() => {
    if (!pendingPreview) return;
    const source = pendingRefinement
      ? lookHistory.findIndex((item) => item.lookId === pendingRefinement.lookId)
      : -1;
    setLookHistory((history) => history.filter((item) => item !== pendingPreview));
    setActiveLookIndex(source >= 0 ? source : Math.max(0, activeLookIndex - 1));
  }, [pendingPreview, pendingRefinement, lookHistory, activeLookIndex]);

  // Restore only the visible sheet. History entries keep their paid result and
  // selection without retaining private read links or image data in storage.
  useEffect(() => {
    if (!lookToLoad) return;
    const controller = new AbortController();
    const { signal } = controller;
    const entry = lookToLoad;
    async function loadPreview() {
      let candidates: LookCandidateItem[] | null;
      try {
        if (entry.canonicalSheetUrl === null) {
          if (!userId) throw new Error("Missing look owner");
          const applyBalance = createReceiptBalanceUpdater(userId);
          const receipt = await readLookReceipt(entry.lookId, userId, signal);
          if (signal.aborted) return;
          applyBalance(receipt.remainingBalance);
          if (receipt.refunded) {
            dismissLookPreview();
            setLookError(copyRef.current("Generation Failed (Credits Auto-Refunded)"));
            return;
          }
          if (!rebateLookId && receipt.rebateAmount > 0) {
            setRebateLookId(entry.lookId);
            setRebateAmount(receipt.rebateAmount);
          }
          setLookHistory((history) => history.map((item) => item === entry ? {
            ...entry,
            canonicalSheetUrl: receipt.canonicalSheetUrl,
            initialUrl: receipt.sheetImageUrl,
            rebateAmount: receipt.rebateAmount,
          } : item));
          return;
        }
        const sheetImageUrl = entry.initialUrl ||
          (await getStudioPreviews([entry.canonicalSheetUrl], signal)).get(entry.canonicalSheetUrl);
        if (!sheetImageUrl) throw new Error("Look preview unavailable");
        signal.throwIfAborted();
        candidates = await sliceLookSheetToCells({ ...entry, sheetImageUrl, copy: copyRef.current });
      } catch {
        candidates = null;
      }
      if (signal.aborted) {
        candidates?.forEach((item) => URL.revokeObjectURL(item.previewUrl));
        return;
      }
      candidates?.forEach((item) => objectUrlsRef.current.add(item.previewUrl));
      // A restored historical result must never clear a newer, unfinished edit.
      if (candidates && entry.mode === "single_refine") {
        setLookRefinements((edits) => edits.filter((edit) => edit.submittedLookId !== entry.lookId));
        if (pendingRefinement && lockedAnchor) {
          setLookComparison((options) => ({ ...options, editing: true }));
        }
      }
      setLookHistory((history) => history.map((item) =>
        item === entry ? { ...item, initialUrl: undefined, candidates } : item
      ));
    }
    void loadPreview();
    return () => controller.abort();
  }, [lookToLoad, userId, rebateLookId, dismissLookPreview, pendingRefinement, lockedAnchor]);

  function updateActiveLook(changes: Partial<LookHistoryEntry>) {
    setLookHistory((history) => history.map((entry, index) =>
      index === activeLookIndex ? { ...entry, ...changes } : entry
    ));
  }

  function saveLookRefinement(edit: SavedLookRefinement) {
    setLookRefinements((edits) => {
      const others = edits.filter((item) => item.lookId !== edit.lookId || item.cellIndex !== edit.cellIndex);
      return edit.expanded || edit.tweakInstruction || edit.quickTweaks.length ? [...others, edit] : others;
    });
  }

  function addLook(entry: LookHistoryEntry) {
    if (!lockedAnchor && lookComparison?.editing) setLookComparison({ ...lookComparison, editing: false });
    if (!rebateLookId && entry.rebateAmount > 0) {
      setRebateLookId(entry.lookId);
      setRebateAmount(entry.rebateAmount);
    }
    setActiveLookIndex(lookHistory.length);
    setLookHistory((prev) => [...prev, entry]);
  }

  async function handleGenerateLook(params: {
    mode: LookExploreMode;
    styleId: string;
    candidateStyleIds?: string[];
    baseCandidate?: LookCandidateItem;
    quickTweaks?: string[];
    tweakInstruction?: string;
  }) {
    const preparation = preparationRef.current;
    if (!preparation || preparation.aborted || pendingPreview || workflowActionRef.current || workflowBusy) return;
    setLookError(null);
    setError(null);

    if (!session?.user) {
      setLookError(copy("Please sign in to continue."));
      return;
    }

    if (!userPrompt.trim() && referencesRef.current.length === 0 && !params.baseCandidate) {
      setLookError(
        copy("Please enter a character description or upload at least 1 reference photo")
      );
      return;
    }

    if (anyUploading) {
      setLookError(copy("Reference photos are still uploading..."));
      return;
    }

    workflowActionRef.current = true;
    setExploringLook(true);
    setExploringMode(params.mode);
    let submitted: LookHistoryEntry | null = null;
    try {
      const refPayload = await ensureUploadedReferences(preparation);
      if (preparation.aborted) return;
      let baseLookUrl: string | undefined;
      if (params.mode === "single_refine" && params.baseCandidate) {
        const uploadedBase = await uploadReferenceBlob(
          params.baseCandidate.blob,
          params.baseCandidate.mimeType,
          preparation
        );
        baseLookUrl = uploadedBase.url;
      }

      // Record the same user-scoped ID as the server before starting a paid request.
      const clientRequestId = crypto.randomUUID();
      const lookId = await derivePackIdFromRequest(session.user.id, clientRequestId);
      if (preparation.aborted) return;
      submitted = {
        lookId,
        mode: params.mode,
        styleId: params.styleId,
        candidateStyleIds: params.candidateStyleIds ?? [params.styleId],
        selectedCellIndex: 0,
        canonicalSheetUrl: null,
        rebateAmount: 0,
      };
      setSubmittedLook(submitted);
      if (params.mode === "single_refine" && activeRefinement) {
        saveLookRefinement({ ...activeRefinement, submittedLookId: lookId });
      }
      const applyBalance = createReceiptBalanceUpdater(session.user.id);
      const res = await fetch("/api/characters/explore", {
        method: "POST",
        signal: AbortSignal.timeout(4 * 60_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientRequestId,
          expectedUserId: session.user.id,
          expectedCreditCost: lookExploreCost,
          mode: params.mode,
          styleId: params.styleId,
          ...(params.candidateStyleIds ? { candidateStyleIds: params.candidateStyleIds } : {}),
          userPrompt: userPrompt.trim(),
          references: refPayload,
          ...(baseLookUrl ? { baseLookUrl } : {}),
          ...(params.quickTweaks?.length ? { quickTweaks: params.quickTweaks } : {}),
          ...(params.tweakInstruction ? { tweakInstruction: params.tweakInstruction } : {}),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        lookId?: string;
        sheetImageUrl?: string;
        canonicalSheetUrl?: string;
        rebateEligible?: boolean;
        rebateAmount?: number;
        creditsCost?: number;
        creditCost?: number;
        remainingBalance?: number;
        refundPending?: boolean;
        error?: string;
        code?: string;
      };

      if (!res.ok && data.refundPending) {
        setLookError(
          copy("Generation failed. We couldn't confirm your credit refund. Check your balance and contact support before trying again.")
        );
        refreshUnconfirmedBalance(session.user.id);
        return;
      }
      const canonicalSheetUrl = canonicalLookSheet(
        data.canonicalSheetUrl || data.sheetImageUrl, session.user.id, submitted.lookId
      );
      // The POST grants the quoted amount. A later lookup can legitimately
      // report a zero rebate if it has already been redeemed.
      const invalidReceipt = data.lookId !== submitted.lookId || !canonicalSheetUrl ||
        (data.sheetImageUrl && canonicalLookSheet(data.sheetImageUrl, session.user.id, submitted.lookId) !== canonicalSheetUrl) ||
        data.refundPending || !isCreditBalance(data.remainingBalance) ||
        !isCreditCost(data.creditsCost) || data.creditsCost !== lookExploreCost ||
        data.rebateEligible !== true || data.rebateAmount !== data.creditsCost;
      const gatewayError = res.status >= 500 && !isCreditBalance(data.remainingBalance) &&
        data.error !== "Image storage is not configured";
      if ((res.ok && invalidReceipt) || data.code === "DUPLICATE_REQUEST" || res.status === 408 || gatewayError) {
        addLook(submitted);
        return;
      }
      if (isCreditBalance(data.remainingBalance)) {
        applyBalance(data.remainingBalance);
      }
      if (!res.ok || !canonicalSheetUrl) {
        const nextCost = data.creditCost;
        if (res.status === 409 && data.code === "ACCOUNT_CHANGED") {
          markWalletAccountChanged(session.user.id);
          setLookError(copy("Your account has changed. Reload the page to continue."));
        } else if (res.status === 409 && data.code === "CREDIT_COST_CHANGED" && isCreditCost(nextCost)) {
          setUpdatedCosts((costs) => ({ ...costs, lookExploreCost: nextCost }));
          setLookError(copy("The AI price changed. No credits were charged. Check the new price before trying again."));
        } else if (data.code === "INSUFFICIENT_CREDITS") {
          setLookError(insufficientCreditsMessage(lookExploreCost));
        } else {
          setLookError(errorCopy(copy, data.error, "Look preview generation failed", data.code));
        }
        return;
      }

      // Use the submitted layout and styles, just as when recovering the same look by ID.
      addLook({
        ...submitted,
        canonicalSheetUrl,
        initialUrl: data.sheetImageUrl,
        rebateAmount: lookExploreCost,
      });
    } catch (err) {
      if (submitted) addLook(submitted);
      else setLookError(errorCopy(copy, err, "Look preview generation failed"));
    } finally {
      setSubmittedLook(null);
      workflowActionRef.current = false;
      setExploringLook(false);
    }
  }

  async function handleLockLookCandidate(
    candidate: LookCandidateItem,
    sourceLook: LookHistoryEntry
  ) {
    const preparation = preparationRef.current;
    if (!preparation || preparation.aborted || workflowActionRef.current || workflowBusy) return;
    workflowActionRef.current = true;
    setLookError(null);
    setLockingLook(true);
    try {
      const uploaded = await uploadReferenceBlob(
        candidate.blob,
        candidate.mimeType,
        preparation
      );
      if (lookComparison?.editing) setLookComparison({ ...lookComparison, editing: false });
      setLockedAnchor({
        url: uploaded.url,
        previewUrl: candidate.previewUrl,
        mimeType: uploaded.mimeType,
        styleId: candidate.styleId,
        sourceLookId: sourceLook.lookId,
      });
      setStyleId(candidate.styleId);
      if (!rebateLookId && sourceLook.rebateAmount > 0) {
        setRebateLookId(sourceLook.lookId);
        setRebateAmount(sourceLook.rebateAmount);
      }
      setWorkflowStep(3);
      if (typeof window !== "undefined") {
        studioTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch (err) {
      setLookError(errorCopy(copy, err, "Failed to upload reference image"));
    } finally {
      workflowActionRef.current = false;
      setLockingLook(false);
    }
  }

  async function probeExpectedPack(
    packIdToProbe: string,
    ownerUserId: string
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      try {
        const probe = await fetchPackStatus(packIdToProbe);
        if (probe.status === 410 && isDeletionReceipt(await probe.json(), packIdToProbe)) {
          finishDeletedRequest(ownerUserId, packIdToProbe);
          return true;
        }
        if (probe.ok) {
          const probed = (await probe.json()) as { pack?: ActivePackJob };
          if (isExpectedJob(probed?.pack, packIdToProbe, gridSize)) {
            setActiveJob(probed.pack);
            setRecoveredNotice(true);
            if (probed.pack.status === "COMPLETED" || probed.pack.status === "FAILED") {
              clearPendingGeneration(ownerUserId, packIdToProbe);
              if (probed.pack.status === "COMPLETED") clearUsedRebate();
            }
            void fetchCreditsBalanceSummary({ userId: ownerUserId, force: true });
            return true;
          }
        }
      } catch {
        // Retry once on transient network error
      }
    }
    return false;
  }

  async function handleGenerate() {
    const preparation = preparationRef.current;
    if (!preparation || preparation.aborted || workflowActionRef.current || workflowBusy) return;
    setError(null);

    if (!session?.user) {
      setError({ reason: "sign-in" });
      return;
    }

    if (!userPrompt.trim() && referencesRef.current.length === 0 && !lockedAnchor) {
      setError(
        copy("Please enter a character description or upload at least 1 reference photo")
      );
      return;
    }

    if (isCustomTheme && emptySlotCount > 0) {
      setError({ reason: "slots" });
      return;
    }

    if (anyUploading) {
      setError(copy("Reference photos are still uploading..."));
      return;
    }

    workflowActionRef.current = true;
    setSubmitting(true);
    setActiveJob(null);
    setRecoveredNotice(false);

    let expectedPackId = "";
    let packPostStarted = false;
    let requestSaved = false;
    const unsavedRequest = copy("The request is unconfirmed. Retry on this page without changing the pack. Your browser couldn’t save the request for recovery after a reload.");
    try {
      let userRefPayload: Array<{
        url: string;
        role: UploadedReference["role"];
        mimeType: string;
      }>;
      try {
        userRefPayload = await ensureUploadedReferences(preparation);
      } catch (uploadErr) {
        setError(errorCopy(copy, uploadErr, "Failed to upload reference image"));
        return;
      }

      const refPayload: Array<{
        url: string;
        role: "character_anchor" | UploadedReference["role"];
        mimeType: string;
      }> = [
        ...(lockedAnchor
          ? [
              {
                url: lockedAnchor.url,
                role: "character_anchor" as const,
                mimeType: lockedAnchor.mimeType,
              },
            ]
          : []),
        ...userRefPayload,
      ];

      const payloadSlots = visibleSlots.map((s) => {
        const cleanCustom = s.customPose?.trim() ? sanitizeCustomAction(s.customPose) : "";
        return {
          index: s.index,
          pose: s.pose,
          poseZh: s.poseZh,
          caption: s.caption,
          ...(s.sourceThemeId ? { sourceThemeId: s.sourceThemeId } : {}),
          ...(typeof s.sourceSlotIndex === "number" ? { sourceSlotIndex: s.sourceSlotIndex } : {}),
          ...(cleanCustom ? { customPose: cleanCustom } : {}),
        };
      });

      const payloadFingerprint = computeGenerationPayloadFingerprint({
        userPrompt,
        styleId,
        themeId,
        gridSize,
        captionMode,
        captionFontId,
        poseVariant,
        references: userRefPayload,
        lockedAnchorUrl: lockedAnchor?.url ?? null,
        slots: payloadSlots,
      });

      const existingPending = readPendingGeneration(session.user.id, payloadFingerprint);
      const clientRequestId = existingPending?.clientRequestId ?? crypto.randomUUID();
      expectedPackId = existingPending?.packId ?? await derivePackIdFromRequest(session.user.id, clientRequestId);
      if (preparation.aborted) return;
      requestSaved = savePendingGeneration(existingPending ?? {
        userId: session.user.id,
        clientRequestId,
        packId: expectedPackId,
        gridSize,
        createdAt: Date.now(),
        payloadFingerprint,
      });

      const applyBalance = createReceiptBalanceUpdater(session.user.id);
      packPostStarted = true;
      const res = await fetch("/api/packs", {
        method: "POST",
        // Allow the server's five-minute generation window plus setup and delivery.
        signal: AbortSignal.timeout(6 * 60_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientRequestId,
          expectedUserId: session.user.id,
          expectedCreditCost: currentCost,
          gridSize,
          styleId,
          themeId,
          captionMode,
          captionFontId,
          poseVariant,
          userPrompt: userPrompt.trim(),
          slots: payloadSlots,
          references: refPayload,
          ...(rebateLookId ? { rebateLookId } : {}),
        }),
      });

      const data = (await res.json().catch(() => null) ?? {}) as {
        pack?: ActivePackJob;
        packId?: string;
        status?: string;
        refundPending?: boolean;
        deduplicated?: boolean;
        creditCost?: number;
        baseCreditCost?: number;
        rebateAmount?: number;
        remainingBalance?: number;
        error?: string;
        code?: string;
      };

      if (res.status === 410 || data.code === "PACK_DELETED") {
        if (res.status === 410 && isDeletionReceipt(data, expectedPackId)) {
          finishDeletedRequest(session.user.id, expectedPackId);
        } else {
          setActiveJob(pendingJob(expectedPackId, gridSize));
          setStatusCheck("checking");
        }
        return;
      }

      const resolvedErrorCode =
        (typeof data.code === "string" ? data.code : undefined) ??
        (!res.ok && (res.status === 408 || res.status === 504 || res.status === 524)
          ? "UPSTREAM_TIMEOUT"
          : !res.ok && res.status === 429
            ? "UPSTREAM_RATE_LIMITED"
            : !res.ok && (res.status === 502 || res.status === 503)
              ? "UPSTREAM_UNAVAILABLE"
              : undefined);

      const { pack, remainingBalance } = data;
      if (
        !data.refundPending &&
        data.packId === expectedPackId &&
        isExpectedJob(pack, expectedPackId, gridSize) &&
        data.status === pack.status &&
        isCreditBalance(remainingBalance)
      ) {
        applyBalance(remainingBalance);
        if (data.deduplicated === true) setRecoveredNotice(true);
        setActiveJob({
          ...pack,
          ...(resolvedErrorCode ? { errorCode: resolvedErrorCode } : {}),
        });
        if (pack.status === "COMPLETED" || pack.status === "FAILED") {
          clearPendingGeneration(session.user.id, expectedPackId);
          if (pack.status === "COMPLETED") clearUsedRebate();
        }
        return;
      }

      // A malformed success or a conflicting receipt cannot confirm a debit or a refund.
      // Only query the ID derived before the POST, even if the response names another pack.
      if (res.ok || data.refundPending || data.packId != null || pack != null) {
        setActiveJob(pendingJob(expectedPackId, gridSize));
        setStatusCheck("checking");
        return;
      }

      if (res.status === 408 || res.status >= 500) {
        if (await probeExpectedPack(expectedPackId, session.user.id)) return;
        if (!requestSaved) {
          setError(unsavedRequest);
          return;
        }
      } else if (!existingPending && res.status >= 400 && res.status < 500) {
        // A rejected retry doesn't tell us whether the earlier POST succeeded.
        clearPendingGeneration(session.user.id, expectedPackId);
      }
      const nextBase = data.baseCreditCost ?? data.creditCost;
      if (res.status === 409 && data.code === "ACCOUNT_CHANGED") {
        markWalletAccountChanged(session.user.id);
        setError(copy("Your account has changed. Reload the page to continue."));
      } else if (res.status === 409 && data.code === "CREDIT_COST_CHANGED" && isCreditCost(nextBase)) {
        setUpdatedCosts((costs) => ({ ...costs, [gridSize === "4x4" ? "cost4x4" : "cost3x3"]: nextBase }));
        if (rebateLookId && data.rebateAmount === 0) clearUsedRebate();
        if (rebateLookId && isCreditCost(data.rebateAmount)) setRebateAmount(data.rebateAmount);
        setError(copy("The AI price changed. No credits were charged. Check the new price before trying again."));
      } else if (data.code === "INSUFFICIENT_CREDITS") {
        setError(insufficientCreditsMessage(currentCost));
      } else {
        setError(errorCopy(copy, data.error, "Failed to start generation", resolvedErrorCode));
      }
    } catch (err) {
      // Connection dropped before receiving the response: immediately probe the server
      // for the derived packId so a completed or in-flight pack is recovered instead of re-charged.
      if (!packPostStarted) {
        setError(errorCopy(copy, err, "Failed to start generation"));
        return;
      }
      if (await probeExpectedPack(expectedPackId, session.user.id)) return;
      setError(
        requestSaved
          ? copy("Connection lost ({value0}). Retrying or reloading will check your original request first without charging twice.", { value0: errorCopy(copy, err, "Network error") })
          : unsavedRequest
      );
    } finally {
      workflowActionRef.current = false;
      setSubmitting(false);
    }
  }

  function dismissStepHint() {
    if (stepHintRef.current?.contains(document.activeElement)) {
      photoFocusIndex.current = 0;
    }
    setStepHint(null);
  }

  const hasSubjectInput = Boolean(userPrompt.trim() || references.length > 0 || lockedAnchor);
  useLayoutEffect(() => {
    if (!stepHint) return;
    if (stepHint.reason === "upload" ? !anyUploading : hasSubjectInput) {
      dismissStepHint();
      return;
    }
    const hint = stepHintRef.current;
    if (hint) {
      hint.focus({ preventScroll: true });
      revealStudioControl(hint);
    }
  }, [stepHint, anyUploading, hasSubjectInput]);

  const generationHint = typeof error === "string" ? null : error;
  const needsSignIn = generationHint?.reason === "sign-in";
  const hintResolved = needsSignIn ? Boolean(userId) : !isCustomTheme || emptySlotCount === 0;
  useLayoutEffect(() => {
    if (!generationHint) return;
    if (workflowStep !== 3 || hintResolved) {
      setError(null);
      return;
    }
    // Editing a slot changes the count, but only a new attempt should move focus.
    const alert = errorRef.current;
    if (alert) {
      alert.focus({ preventScroll: true });
      revealStudioControl(alert);
    }
  }, [generationHint, workflowStep, hintResolved]);

  const subjectSummary = useMemo(() => {
    const trimmed = userPrompt.trim();
    if (trimmed) return trimmed;
    if (references.length > 0) {
      return copy("{value0} reference photo(s)", { value0: references.length });
    }
    return copy("Character ready");
  }, [userPrompt, references.length, copy]);
  const characterThumbUrl = lockedAnchor?.previewUrl ?? primaryReferenceUrl ?? activeStyle.previewImage;
  const effectiveShowSlotEditor = showSlotEditor || isCustomTheme;

  if (activeJob?.status === "COMPLETED") {
    return (
      <PackExporter
        packId={activeJob.id}
        initialPack={activeJob}
        justCompleted
        onStartNew={() => {
          setActiveJob(null);
          setRecoveredNotice(false);
          handleShufflePoses();
          setWorkflowStep(3);
        }}
      />
    );
  }

  if (draftStatus === "loading") {
    return <p role="status" className="py-12 text-center font-bold">{copy("Loading...")}</p>;
  }

  if (draftStatus === "failed" || draftStatus === "unreadable") {
    const unreadable = draftStatus === "unreadable";
    return (
      <div className="mx-auto max-w-xl px-4 py-12">
        <div className="sticker-card space-y-4 p-6 text-center">
          <p role="alert">{unreadable
            ? copy("Could not read this tab’s draft. Your saved draft is unchanged.")
            : copy("Could not restore the draft photos. Your draft is still saved.")}</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button type="button" className="sticker-btn bg-[#FFF3C4] px-5 py-2"
              onClick={() => setRestoreAttempt((attempt) => attempt + 1)}>
              {copy("Retry")}
            </button>
            <button type="button" className="sticker-btn bg-white px-5 py-2"
              onClick={() => {
                if (unreadable) {
                  setDraftStatus("temporary");
                  return;
                }
                setReferences([]);
                setLockedAnchor(null);
                setWorkflowStep(1);
                setDraftStatus("ready");
              }}>
              {unreadable ? copy("Use a temporary draft") : copy("Continue without photos")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={studioTopRef}
      onMouseDownCapture={() => { pressingControl.current = true; }}
      onMouseUpCapture={() => { pressingControl.current = false; }}
      onKeyDownCapture={() => { pressingControl.current = false; }}
      onFocus={({ target }) => {
        // Firefox can focus a tapped textarea between mousedown and mouseup, after :active ends.
        // Validation needs the caret check even when a prior click suppressed :focus-visible.
        const reveal = target === stepHintRef.current || target === errorRef.current || target.matches(":focus-visible");
        if (!pressingControl.current && reveal && !target.closest("dialog")) {
          revealStudioControl(target);
          // A pending caret scroll can outlive several quick Tab presses in Firefox.
          const position = window.scrollY;
          requestAnimationFrame(() => {
            if (document.activeElement === target && !pressingControl.current && window.scrollY !== position) {
              revealStudioControl(target);
            }
          });
        }
      }}
      className="@container mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8 space-y-6 scroll-mt-20"
    >
      {temporaryDraft && (
        <p role="status" className="rounded-xl bg-[#FFF3C4] px-4 py-3 text-sm font-bold">
          {copy("Temporary draft. Leaving or reloading this page will discard your edits.")}
        </p>
      )}
      {references.some((ref) => !ref.url) && (
        <p role="status" className="rounded-xl bg-[#FFF3C4] px-4 py-3 text-sm font-bold">
          {copy("Photos that haven’t finished uploading will be lost if you leave or reload this page.")}
        </p>
      )}
      {draftStatus === "ready" && draftSaveFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-[#FFF3C4] px-4 py-3 text-sm font-bold">
          <p className="min-w-0 flex-1 basis-64">
            {copy("Could not save your changes in this tab. Keep this page open and try again.")}
          </p>
          <button type="button" className="sticker-btn bg-white px-4 py-2" onClick={flushDraft}>
            {copy("Retry")}
          </button>
        </div>
      )}
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
            {copy("Sticker Pack Studio")}
          </h1>
          <p className="text-xs sm:text-sm font-medium text-[#645E78]">
            {copy("Focus on one step at a time — we carry your character forward automatically.")}
          </p>
        </div>

        {session?.user ? (
          <div
            data-testid="studio-credit-balance"
            className="sticker-card max-w-full bg-[#FFF3C4] px-4 py-2 text-center text-sm font-extrabold @max-[12rem]:px-[8px]"
          >
            <Coins className="me-2 inline-block size-4 align-middle text-[#FB5607]" />
            <span>
              {copy("Credits: ")}
              <bdi dir="ltr" className="inline-block whitespace-nowrap">{balance === null ? "..." : balance}</bdi>
            </span>
          </div>
        ) : (
          <Link
            href="/auth"
            className="sticker-btn max-w-full bg-[#E04848] px-5 py-2 text-center text-sm font-extrabold text-white @max-[12rem]:px-[10px]"
          >
            {copy("Sign In to Create")}
          </Link>
        )}
      </div>

      <nav
        aria-label={copy("Creation progress")}
        data-testid="studio-workflow-stepper"
        className="@container flex flex-wrap gap-[4px] rounded-2xl border-2 border-[#1E1B2E] bg-[#FFFDF7] p-[4px] shadow-[3px_3px_0px_#1E1B2E] sm:gap-2 sm:p-2"
      >
        <WorkflowStepButton
          step={1}
          current={!isGenerating && workflowStep === 1}
          complete={hasSubjectInput && (workflowStep > 1 || isGenerating)}
          disabled={workflowBusy}
          onClick={() => navigateToStep(1, { skipValidation: true })}
          shortLabel={copy("Character")}
          label={copy("1. Character & Style")}
        >
          {hasSubjectInput ? copy(activeStyle.nameEn) : copy("Photo or description")}
        </WorkflowStepButton>
        <WorkflowStepButton
          step={2}
          current={!isGenerating && workflowStep === 2}
          complete={Boolean(lockedAnchor)}
          disabled={workflowBusy}
          onClick={() => navigateToStep(2)}
          shortLabel={copy("Look")}
          label={copy("2. Look Preview")}
        >
          {lockedAnchor
            ? copy("Look locked")
            : copy("Optional · {value0} cr rebated", { value0: lookExploreCost })}
        </WorkflowStepButton>
        <WorkflowStepButton
          step={3}
          current={isGenerating || workflowStep === 3}
          generating={isGenerating}
          disabled={workflowBusy}
          onClick={() => navigateToStep(3)}
          shortLabel={copy("Generate")}
          label={copy("3. Direct & Generate")}
        >
          {isGenerating && !statusCheck
            ? <GenerationElapsedLabel active={isGenerating} />
            : `${gridSize} · ${copy("{value0} credits", { value0: currentCost })}`}
        </WorkflowStepButton>
      </nav>

      {/* Remix Banner */}
      {showRemixBanner && !isGenerating && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border-2 border-[#0F766E]/40 bg-[#E8FAF8] px-4 py-3 text-xs sm:text-sm font-bold text-[#0F766E]">
          <span>
            {copy("✨ Kept your character, captions & slot order, and switched to pose take {value0}/{value1}!", { value0: poseVariant + 1, value1: THEME_POSE_VARIANT_COUNT })}
          </span>
          <button
            type="button"
            onClick={() => setShowRemixBanner(false)}
            className="shrink-0 rounded-full p-1 hover:bg-[#0F766E]/10 cursor-pointer"
            aria-label={copy("Dismiss")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Step Validation Hint */}
      {stepHint && !isGenerating && (
        <div
          ref={stepHintRef}
          role="alert"
          tabIndex={-1}
          aria-labelledby="studio-step-hint"
          className="flex items-center gap-[8px] rounded-2xl border-2 border-[#FB5607] bg-[#FFF9EC] p-[10px] text-xs font-bold text-[#1E1B2E] focus-visible:outline-2 focus-visible:outline-offset-2 @min-[24rem]:px-4 @min-[24rem]:text-sm"
        >
          <AlertCircle className="size-[18px] shrink-0 text-[#FB5607]" />
          <span id="studio-step-hint" className="flex-1 wrap-anywhere hyphens-auto">
            {stepHint.reason === "upload"
              ? copy("Reference photos are still uploading...")
              : copy("Please enter a character description or upload at least 1 reference photo")}
          </span>
          <button
            type="button"
            onClick={dismissStepHint}
            className="flex size-[32px] shrink-0 items-center justify-center rounded-full hover:bg-[#1E1B2E]/10 cursor-pointer"
            aria-label={copy("Dismiss")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Compact Character Memory Pill (carried automatically on Steps 2 & 3 so user never has to remember Step 1) */}
      {!isGenerating && workflowStep > 1 && (
        <div
          data-testid="studio-context-pill"
          className="flex flex-wrap items-center justify-between gap-[10px] rounded-2xl border-2 border-[#1E1B2E]/15 bg-white p-[8px] shadow-[2px_2px_0px_rgba(30,27,46,0.08)] @min-[16rem]:gap-3 @min-[16rem]:px-4 @min-[16rem]:py-3"
        >
          <div className="flex min-w-0 items-center gap-[8px] @min-[16rem]:gap-3">
            <div className="relative size-[48px] shrink-0 overflow-hidden rounded-[12px] @min-[16rem]:size-12 @min-[16rem]:rounded-xl border-2 border-[#1E1B2E] bg-[#FFFDF7]">
              <img
                src={characterThumbUrl}
                alt={lockedAnchor ? copy("Locked character look") : copy("Character")}
                className="h-full w-full object-cover"
              />
              {lockedAnchor && (
                <span className="absolute -bottom-[2px] -right-[2px] flex size-[16px] items-center justify-center rounded-full border border-[#1E1B2E] bg-[#0F766E] text-[9px] font-black text-white">
                  ✓
                </span>
              )}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-[6px]">
                <span className="inline-flex items-center gap-[4px] rounded-full border border-[#1E1B2E]/20 bg-[#FFF3C4] px-[10px] py-0.5 text-[11px] font-black text-[#1E1B2E]">
                  <span>{activeStyle.badgeEmoji}</span>
                  <span>{copy(activeStyle.nameEn)}</span>
                </span>
                {lockedAnchor && (
                  <span className="inline-flex items-center gap-[4px] rounded-full border border-[#0F766E]/35 bg-[#E8FAF8] px-[10px] py-0.5 text-[11px] font-extrabold text-[#0F766E]">
                    <CheckCircle2 className="size-[12px] shrink-0" />
                    <span>{copy("Look locked")}</span>
                  </span>
                )}
                {activeRebate > 0 && (
                  <span className="rounded-full border border-[#0F766E]/35 bg-[#E8FAF8] px-[8px] py-0.5 text-[10px] font-black text-[#0F766E]">
                    {copy("-{value0} cr rebate", { value0: activeRebate })}
                  </span>
                )}
              </div>
              <p dir="auto" className="truncate text-xs font-semibold text-[#645E78] max-w-xl">
                {subjectSummary}
              </p>
            </div>
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-[8px] @max-[16rem]:w-full @max-[16rem]:[&_button]:w-full @max-[16rem]:[&_button]:rounded-[16px] @max-[16rem]:[&_button]:px-[8px]">
            <button
              type="button"
              disabled={lookBusy}
              onClick={() => navigateToStep(1, { skipValidation: true })}
              className="rounded-full border border-[#1E1B2E]/20 bg-[#FFFDF7] px-3 py-1.5 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Pencil className="me-[6px] inline-block size-3 align-middle @max-[16rem]:size-[16px]" />
              <span>{copy("Edit Character")}</span>
            </button>
            {workflowStep === 3 && (
              <button
                type="button"
                onClick={() => navigateToStep(2, { skipValidation: true })}
                className="rounded-full border border-[#0F766E]/35 bg-[#E8FAF8] px-3 py-1.5 text-xs font-extrabold text-[#0F766E] hover:border-[#0F766E] hover:bg-[#D1F5EF] transition-colors cursor-pointer"
              >
                <Eye className="me-[6px] inline-block size-3 align-middle @max-[16rem]:size-[16px]" />
                <span>
                  {lockedAnchor
                    ? copy("Change Look")
                    : copy("Preview Look ({value0} cr)", { value0: lookExploreCost })}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* DEDICATED GENERATION STAGE — Full focus until stickers are ready */}
      {isGenerating && statusCheck && (
        <section role="status" className="flex flex-wrap items-center gap-3 rounded-2xl border-2 border-[#1E1B2E] bg-[#FFFDF7] p-5 text-sm font-bold text-[#1E1B2E]">
          {statusCheck === "checking" ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin text-[#E04848]" />
              {copy("Checking your request. No need to submit again.")}
            </>
          ) : (
            <>
              <span>{copy("Generation and credit status are unconfirmed. Check again without resubmitting.")}</span>
              <button type="button" className="rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-4 py-2" onClick={() => setStatusCheck("checking")}>
                {copy("Retry")}
              </button>
            </>
          )}
        </section>
      )}
      {isGenerating && !statusCheck && (
        <div className="space-y-4" data-testid="studio-generating-stage">
          <PackProgressCardWithTimer
            gridSize={gridSize}
            lockedAnchorPreviewUrl={lockedAnchor?.previewUrl ?? primaryReferenceUrl}
            styleName={copy(activeStyle.nameEn)}
          />
          {activeJob && activeJob.status !== "FAILED" && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-[#1E1B2E]/15 bg-[#FFFDF7] px-5 py-3 text-xs font-bold text-[#645E78]">
              <div className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-[#E04848]" />
                <span>
                  {activeJob.status === "PENDING"
                    ? copy("Queued, preparing prompt...")
                    : copy("Generating your HD 1:1 sticker sheet...")}
                </span>
              </div>
              {recoveredNotice && (
                <span className="text-[#0F766E]">
                  {copy("Recovered your original submission without charging twice.")}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* STEP 1: Character & Style (Focused Stage) */}
      {!isGenerating && workflowStep === 1 && (
      <div className="space-y-6" data-testid="studio-stage-1">
      <section className="sticker-card @container space-y-5 p-[min(1.5rem,4vw)] [overflow-wrap:anywhere]">
        <div className="flex flex-col items-start gap-2 @[15rem]:flex-row @[15rem]:items-center">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#FF8FAB] text-xs font-black">
            1A
          </span>
          <h2 className="text-lg font-black hyphens-auto">
            {copy("Subject & Reference Photos (0–4)")}
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-5 @min-[55rem]:grid-cols-2">
          {/* Reference Photo Uploader */}
          <div
            className={`space-y-3 rounded-2xl border-2 border-dashed p-[6px] transition-colors ${
              isDragging
                ? "border-[#E04848] bg-[#FFF3C4]/50"
                : "border-transparent"
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              if (references.length < 4) setIsDragging(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setIsDragging(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (references.length < 4 && e.dataTransfer.files?.length) {
                handleFileSelect(e.dataTransfer.files);
              }
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-extrabold text-[#1E1B2E] hyphens-auto">
                {copy("Reference Photos (Click or drag & drop)")}
              </label>
              <span dir="ltr" className="whitespace-nowrap text-xs font-bold text-[#645E78]">{references.length} / 4</span>
            </div>

            {guestUploadNotice && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#0F766E]/30 bg-[#E8FAF8] px-3.5 py-2.5 text-xs font-bold text-[#0F766E]">
                <span>{copy("Please sign in before uploading photos")}</span>
                <Link
                  href="/auth"
                  className="rounded-full bg-[#E04848] px-3 py-1 text-[11px] font-black text-white"
                >
                  {copy("Sign In")}
                </Link>
              </div>
            )}

            <div className="flex flex-wrap items-start gap-3">
              {references.map((ref, index) => (
                <div
                  key={ref.id}
                  role="group"
                  aria-label={copy("Reference photo {value0}", { value0: index + 1 })}
                  className="sticker-panel min-w-min basis-28 space-y-1.5 bg-[#FFFDF7] p-[6px]"
                >
                  <div className="relative aspect-square overflow-hidden rounded-lg bg-neutral-100">
                    <img
                      src={ref.previewUrl}
                      alt={copy("Reference photo")}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                    {ref.uploading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                        <Loader2 className="h-5 w-5 animate-spin text-white" />
                      </div>
                    )}
                    <button
                      type="button"
                      aria-label={copy("Remove photo {value0}", { value0: index + 1 })}
                      onClick={() => removeReference(ref.id, index)}
                      className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full border border-[#1E1B2E] bg-white text-[#1E1B2E] hover:bg-[#E04848] hover:text-white cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <select
                    ref={(node) => { photoRoleRefs.current[index] = node; }}
                    aria-label={copy("Role of photo {value0}", { value0: index + 1 })}
                    value={ref.role}
                    onChange={(e) =>
                      updateReferenceRole(ref.id, e.target.value as UploadedReference["role"])
                    }
                    className="w-full min-w-max rounded-lg border border-[#1E1B2E]/30 bg-white px-[6px] py-1 text-[11px] font-bold focus-visible:ring-2 focus-visible:ring-[#1E1B2E]"
                  >
                    {ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {copy(opt.en)}
                      </option>
                    ))}
                  </select>
                  {ref.uploadError && !ref.uploading && (
                    <div className="space-y-2 text-xs font-bold text-[#942828]">
                      <p role="alert">{ref.uploadError}</p>
                      <button type="button" className="sticker-btn w-full bg-white px-2 py-2"
                        onClick={() => retryPhotoUpload(ref, index)}>
                        {copy("Retry")}
                      </button>
                    </div>
                  )}
                </div>
              ))}

              {references.length < 4 && (
                <button
                  ref={addPhotoRef}
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex aspect-square w-28 max-w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-[#1E1B2E]/35 bg-[#FFFDF7] text-[#645E78] hover:border-[#1E1B2E] hover:bg-[#FFF3C4]/50 transition-colors cursor-pointer"
                >
                  <Upload className="h-5 w-5" />
                  <span className="text-[11px] font-bold">
                    {copy("Add Photo")}
                  </span>
                </button>
              )}
            </div>

            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[#0F766E]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>
                {copy("🔒 Photos are private and only used for your generation")}
              </span>
            </p>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              onChange={(e) => handleFileSelect(e.target.files)}
            />
          </div>

          {/* Character Description + Quick Inspiration Chips */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="studio-prompt" className="text-xs font-extrabold text-[#1E1B2E] hyphens-auto">
                {copy("Character / Pet Description (hair, outfit, accessories, colors)")}
              </label>
              <span
                dir="ltr"
                className={`whitespace-nowrap text-[11px] font-bold ${
                  userPrompt.length >= 550 ? "text-[#C93636]" : "text-[#645E78]"
                }`}
              >
                {userPrompt.length} / 600
              </span>
            </div>
            <textarea
              dir="auto"
              id="studio-prompt"
              rows={4}
              maxLength={600}
              value={userPrompt}
              onChange={(e) => setUserPrompt(e.target.value)}
              placeholder={
                copy("e.g., A chubby orange-and-white tabby cat wearing a cozy red knit scarf and round glasses...")
              }
              className="w-full rounded-xl border-2 border-[#1E1B2E]/25 bg-[#FFFDF7] p-[min(0.75rem,3vw)] text-sm font-medium outline-none focus:border-[#1E1B2E] focus:bg-white transition-colors"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-extrabold text-[#645E78]">
                {copy("Try an example:")}
              </span>
              {INSPIRATION_PROMPTS.map((item) => (
                <button
                  key={item.labelEn}
                  type="button"
                  onClick={() => setUserPrompt(copy(item.promptEn))}
                  className="rounded-full bg-[#F4EFE6] px-2.5 py-1 text-[11px] font-bold text-[#1E1B2E] hover:bg-[#FFF3C4] transition-colors cursor-pointer"
                >
                  {copy(item.labelEn)}
                </button>
              ))}
            </div>
            <p className="text-[11px] font-medium text-[#645E78]">
              {references.length > 0
                ? copy("Photo-first mode: your uploaded photo leads the subject, and your description blends in as outfit, theme, props, or creative fusion.")
                : copy("Tip: Art style and pure-white grid layout are locked by presets below—just describe your subject here.")}
            </p>
          </div>
        </div>
      </section>

      {/* Step 1B: Curated Art Style */}
      <section className="sticker-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] text-xs font-black">
              1B
            </span>
            <h2 className="text-lg font-black">
              {copy("Choose Curated Art Style")}
            </h2>
            <span className="text-xs font-medium text-[#645E78]">
              {copy("Previews show art style only—your subject comes from Step 1")}
            </span>
          </div>

          {/* Style Category Filter Pills */}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={copy("Style category filter")}>
            {STYLE_CATEGORY_FILTERS.map((cat) => {
              const active = styleCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStyleCategory(cat.id)}
                  className={`rounded-full px-3 py-1 text-xs font-extrabold transition-colors cursor-pointer ${
                    active
                      ? "bg-[#1E1B2E] text-white"
                      : "bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                  }`}
                >
                  {cat.id === "all" ? copy("All ({value0})", { value0: STYLE_PRESETS.length }) : copy(cat.en)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {visibleStyles.map((style) => {
            const active = style.id === styleId;
            const name = copy(style.nameEn);
            const descriptionId = `studio-style-${style.id}-description`;
            return (
              <button
                key={style.id}
                type="button"
                aria-label={name}
                aria-describedby={descriptionId}
                aria-pressed={active}
                onClick={() => setStyleId(style.id)}
                className={`sticker-panel group overflow-hidden text-left cursor-pointer ${
                  active
                    ? "sticker-panel-active -translate-y-0.5"
                    : "bg-[#FFFDF7] hover:bg-white hover:-translate-y-0.5"
                }`}
              >
                <div className="relative aspect-square w-full overflow-hidden border-b border-[#1E1B2E]/15 bg-[#FFFDF7]">
                  <img
                    src={style.previewImage}
                    alt={copy("{value0} style preview", { value0: name })}
                    width={480}
                    height={480}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                  />
                  {active && (
                    <span className="absolute right-2.5 top-2.5 rounded-full border-2 border-[#1E1B2E] bg-[#E04848] px-2.5 py-0.5 text-[10px] font-black text-white shadow-[2px_2px_0px_#1E1B2E]">
                      {copy("Selected")}
                    </span>
                  )}
                </div>
                <div className="p-3.5">
                  <div className="font-black text-sm text-[#1E1B2E]">
                    {name}
                  </div>
                  <div id={descriptionId} className="mt-0.5 text-[11px] font-medium text-[#645E78] line-clamp-2">
                    {copy(style.taglineEn)}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
      </div>
      )}

      {/* STEP 2: Character Lookbook & Anchor Lock (Focused Stage) */}
      {!isGenerating && workflowStep === 2 && (
      <fieldset
        data-testid="studio-stage-2"
        disabled={lookBusy}
        className="min-w-0 disabled:[&_button]:cursor-not-allowed disabled:[&_button]:opacity-60"
      >
        <CharacterLookbookPanel
          isAuthenticated={Boolean(session?.user)}
          balance={balance}
          lookExploreCost={lookExploreCost}
          styleId={styleId}
          recommendedStyleIds={market.recommendedStyleIds}
          orderedStyles={orderedStyles}
          userPrompt={userPrompt}
          hasReferences={references.length > 0}
          anyUploading={anyUploading}
          lockedAnchor={lockedAnchor}
          rebateLookId={rebateLookId}
          rebateAmount={rebateAmount}
          history={lookHistory}
          comparison={lookComparison}
          onComparisonChange={setLookComparison}
          activeLookIndex={activeLookIndex}
          refinement={activeRefinement}
          onRefinementChange={saveLookRefinement}
          onSelectHistoryIndex={setActiveLookIndex}
          onSelectCandidate={(selectedCellIndex) => updateActiveLook({ selectedCellIndex })}
          onStyleChange={(nextStyle) => setStyleId(nextStyle)}
          onGenerateLook={handleGenerateLook}
          onLockCandidate={handleLockLookCandidate}
          onUnlockAnchor={() => setLockedAnchor(null)}
          onProceedToStep2={() => navigateToStep(3)}
          onSkipToStep2={() => navigateToStep(3)}
          exploring={exploringLook || Boolean(lookToLoad)}
          exploringMode={exploringMode}
          locking={lockingLook}
          lookError={lookError}
          previewRecovery={pendingPreview ? {
            unconfirmed: pendingPreview.canonicalSheetUrl === null,
            retry: () => updateActiveLook({ candidates: undefined }),
            dismiss: dismissLookPreview,
          } : null}
        />
      </fieldset>
      )}

      {/* STEP 3: Pack Setup, Expressions & Generate (Focused Stage) */}
      {!isGenerating && workflowStep === 3 && (
      <div className="space-y-6" data-testid="studio-stage-3">
      {/* Pack Format & Captions */}
      <section className="sticker-card @container space-y-5 p-[min(1.5rem,4vw)] [overflow-wrap:anywhere]">
        <div className="flex items-center gap-[10px]">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#8ECAE6] text-xs font-black">
            3A
          </span>
          <h2 className="text-base font-black @min-[20rem]:text-lg">
            {copy("Grid Layout & Caption Mode")}
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-6 @min-[46rem]:grid-cols-2">
          {/* Grid Size */}
          <div className="@container space-y-2">
            <div className="text-xs font-extrabold text-[#1E1B2E]">
              {copy("HD 1:1 Grid Size")}
            </div>
            <div className="grid grid-cols-1 gap-3 @min-[22rem]:grid-cols-2">
              {([
                { size: "3x3", label: "3 × 3", count: 9, Icon: Grid3x3, cost: cost3x3, net: net3x3Cost },
                { size: "4x4", label: "4 × 4", count: 16, Icon: LayoutGrid, cost: cost4x4, net: net4x4Cost },
              ] as const).map(({ size, label, count, Icon, cost, net }) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => handleSelectGridSize(size)}
                  aria-pressed={gridSize === size}
                  aria-description={net < cost ? copy("-{value0} cr rebate", { value0: cost - net }) : undefined}
                  className={`sticker-panel flex min-w-0 items-center gap-[10px] p-[10px] text-start cursor-pointer @min-[26rem]:p-3.5 ${
                    gridSize === size ? "sticker-panel-active" : "bg-[#FFFDF7]"
                  }`}
                >
                  <Icon className="size-5 shrink-0" />
                  <span className="min-w-0">
                    <span className="block text-sm font-black">
                      <span className="whitespace-nowrap">{label}</span> ({count} {copy("pcs")})
                    </span>
                    <span className="block text-[11px] font-bold text-[#645E78]">
                      {net < cost && (
                        <span aria-hidden="true" className="me-1 inline-block whitespace-nowrap line-through opacity-60">{cost}</span>
                      )}
                      <span className={net < cost ? "text-[#0F766E] font-black" : undefined}>
                        <span className="inline-block whitespace-nowrap">{net}</span> {copy("credits")}
                      </span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Caption Mode */}
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-[#1E1B2E]">
                {copy("Sticker Captions")}
              </div>
              {market.preferNoTextOption && (
                <button
                  type="button"
                  aria-pressed={hideCaptions}
                  onClick={() => handleSelectCaptionMode(hideCaptions ? captionLanguage : "none")}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold transition-colors cursor-pointer ${
                    captionMode === "none"
                      ? "bg-[#1E1B2E] text-white"
                      : "bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                  }`}
                >
                  {copy("No Text")}
                </button>
              )}
            </div>
            {/* Let long language names wrap while keeping the native menu and keyboard behavior. */}
            <div className="sticker-panel relative flex items-center justify-between gap-[6px] px-[10px] py-3.5 text-sm font-bold focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#1E1B2E]">
              <bdi aria-hidden="true" lang={captionMode === "none" ? undefined : captionMode}>
                {captionMode === "none" ? copy("No Text") : getLocaleLabel(captionMode)}
              </bdi>
              <ChevronDown aria-hidden="true" className="size-[18px] shrink-0" />
              <select
                aria-label={copy("Sticker Captions")}
                value={captionMode}
                onChange={(event) => {
                  if (isCaptionMode(event.target.value)) handleSelectCaptionMode(event.target.value);
                }}
                className="absolute inset-0 size-full min-w-0 cursor-pointer opacity-0"
              >
                {CAPTION_MODES.map((mode) => (
                  <option key={mode} value={mode} lang={mode === "none" ? undefined : mode} dir="auto">
                    {mode === "none" ? copy("No Text") : getLocaleLabel(mode)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Caption Font Selector (only shown when captions are enabled) */}
        {captionMode !== "none" && (
          <div className="space-y-3 border-t border-[#1E1B2E]/10 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#1E1B2E]">
                  <Type className="size-3.5 shrink-0 text-[#E04848]" />
                  <span>{copy("Caption Font")}</span>
                </span>
                <span className="text-[11px] font-medium text-[#645E78]">
                  {copy("Choose a lettering style for sticker text")}
                </span>
              </div>
              {captionFontId === "auto" && (
                <span className="rounded-full border border-[#0F766E]/35 bg-[#E8FAF8] px-2.5 py-0.5 text-[11px] font-extrabold text-[#0F766E]">
                  {copy("Matched: {value0}", { value0: copy(autoMatchedCaptionFont.nameEn) })}
                </span>
              )}
            </div>

            <div
              className="grid grid-cols-1 gap-2.5 @min-[19rem]:grid-cols-2 @min-[30rem]:grid-cols-3 @min-[60rem]:grid-cols-6"
              role="group"
              aria-label={copy("Caption Font")}
            >
              {CAPTION_FONT_PRESETS.map((font) => {
                const active = captionFontId === font.id;
                const previewFont =
                  font.id === "auto" ? autoMatchedCaptionFont : font;
                const hasJoinedScript = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(
                  fontSampleCaption
                );
                return (
                  <button
                    key={font.id}
                    type="button"
                    data-testid={`caption-font-${font.id}`}
                    aria-pressed={active}
                    onClick={() => setCaptionFontId(font.id)}
                    className={`sticker-panel flex min-w-0 flex-col p-[10px] text-start cursor-pointer ${
                      active
                        ? "sticker-panel-active -translate-y-0.5"
                        : "bg-[#FFFDF7] hover:bg-white"
                    }`}
                  >
                    <div
                      className="mb-2 flex min-h-11 w-full items-center justify-center rounded-lg border border-[#1E1B2E]/12 px-[8px] py-1.5"
                      style={{ backgroundColor: activeStyleTreatment.tintLightBg }}
                    >
                      <span
                        dir="auto"
                        className="min-w-0 max-w-full text-center text-sm leading-snug"
                        style={{
                          fontFamily: previewFont.cssFontFamily,
                          fontWeight: previewFont.fontWeight,
                          fontStyle: previewFont.italic ? "italic" : "normal",
                          letterSpacing: hasJoinedScript
                            ? "normal"
                            : previewFont.letterSpacing,
                          color: activeStyleTreatment.captionFill,
                          textShadow: buildStickerTextOutlineShadow(
                            activeStyleTreatment.captionStroke
                          ),
                          transform: previewFont.previewRotateDeg
                            ? `rotate(${previewFont.previewRotateDeg}deg)`
                            : undefined,
                        }}
                      >
                        {fontSampleCaption}
                      </span>
                    </div>
                    <div className="text-xs font-black text-[#1E1B2E]">
                      {copy(font.nameEn)}
                    </div>
                    <div className="mt-0.5 text-[10px] font-medium text-[#645E78]">
                      {copy(font.taglineEn)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Theme Pack & Optional Per-Slot Editor */}
      <section className="sticker-card @container space-y-5 p-[min(1.5rem,4vw)] [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-[10px]">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#B8F2E6] text-xs font-black">
              3B
            </span>
            <h2 className="text-base font-black @min-[20rem]:text-lg">
              {copy("Theme Pack & Per-Slot Editor")}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 [&_svg]:shrink-0 @max-[16rem]:[&>button]:px-[10px]">
            <button
              type="button"
              onClick={handleRandomMix}
              className="flex items-center gap-1.5 rounded-full border-2 border-[#FB5607]/40 bg-[#FFF3C4] px-3 py-1 text-xs font-extrabold text-[#1E1B2E] hover:border-[#FB5607] hover:bg-[#FFE891] cursor-pointer"
            >
              <Dices className="h-3.5 w-3.5 text-[#FB5607]" />
              <span>{copy("Mix & Match")}</span>
            </button>

            <button
              type="button"
              onClick={handleShufflePoses}
              className="flex items-center gap-1.5 rounded-full border-2 border-[#0F766E]/50 bg-[#E8FAF8] px-3 py-1 text-xs font-extrabold text-[#0F766E] hover:border-[#0F766E] hover:bg-[#D1F5EF] cursor-pointer"
            >
              <Shuffle className="h-3.5 w-3.5" />
              <span>
                {copy("Shuffle Poses ({value0}/{value1})", { value0: poseVariant + 1, value1: THEME_POSE_VARIANT_COUNT })}
              </span>
            </button>

            <button
              type="button"
              onClick={handleResetSlots}
              className="flex items-center gap-1.5 rounded-full border border-[#1E1B2E]/25 bg-white px-3 py-1 text-xs font-bold hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{copy("Reset Defaults")}</span>
            </button>
          </div>
        </div>

        {/* Theme Category Filter Pills & Pet Suggestion */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label={copy("Theme category filter")}
          >
            {THEME_CATEGORY_FILTERS.map((cat) => {
              const active = themeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setThemeCategory(cat.id)}
                  className={`rounded-full px-3 py-1 text-xs font-extrabold transition-colors cursor-pointer ${
                    active
                      ? "bg-[#1E1B2E] text-white"
                      : "bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                  }`}
                >
                  {cat.id === "all" ? copy("All ({value0})", { value0: THEME_PACKS.length }) : copy(cat.en)}
                </button>
              );
            })}
          </div>

          {hasPetRef && themeId !== "cute-pet" && (
            <button
              type="button"
              onClick={() => {
                setThemeCategory("all");
                handleSelectTheme("cute-pet");
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#0F766E]/40 bg-[#E8FAF8] px-3 py-1 text-[11px] font-extrabold text-[#0F766E] hover:bg-[#D1F5EF] cursor-pointer"
            >
              <span>🐾</span>
              <span>{copy("Pet photo detected · Try Cute Pet")}</span>
            </button>
          )}
        </div>

        {(themeCategory === "all" || themeCategory === "story") && (
          <div className="grid grid-cols-1 gap-2 @min-[36rem]:grid-cols-2">
            {STORY_THEMES.map((theme) => {
              const active = theme.id === themeId;
              const length = STORY_LENGTH[theme.storyMode];
              return (
                <button
                  key={theme.id}
                  type="button"
                  data-testid={theme.id}
                  aria-pressed={active}
                  onClick={() => handleSelectTheme(theme.id)}
                  className={`min-w-0 cursor-pointer rounded-2xl border-2 px-[min(1rem,3vw)] py-3 text-start transition-colors ${
                    active ? "border-[#1E1B2E] bg-[#FFF3C4] shadow-[3px_3px_0_#1E1B2E]" :
                    "border-[#1E1B2E]/15 bg-white hover:border-[#1E1B2E] hover:bg-[#FFFDF7]"
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-2 text-sm font-black">
                    <span aria-hidden="true">{theme.emoji}</span>
                    {copy(theme.nameEn)}
                    <span dir="ltr" className="ms-auto rounded-full bg-[#1E1B2E] px-2 py-0.5 text-[10px] text-white">
                      GIF × {Math.floor(activeSlotCount / length)}
                    </span>
                  </span>
                  <span dir="ltr" className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-bold text-[#645E78]">
                    {captionMode === "none" ? <span dir="auto">{copy(theme.descriptionEn)}</span> :
                      theme.slots.slice(0, length).map((slot, index) => (
                        <span key={index} className="inline-flex items-center gap-1.5">
                          {index > 0 && <ArrowRight aria-hidden="true" className="h-3 w-3 shrink-0 text-[#E04848]" />}
                          <bdi>{getDefaultSlotCaption(slot, captionMode)}</bdi>
                        </span>
                      ))}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Theme Tabs */}
        <div className="flex flex-wrap gap-2 @max-[16rem]:[&>button]:px-[10px]">
          {visibleThemes.map((theme) => {
            const active = theme.id === themeId;
            const isLocalPick = Boolean(
              theme.featuredLocales?.includes(locale as CaptionLanguage)
            );
            return (
              <button
                key={theme.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectTheme(theme.id)}
                className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-extrabold transition-colors cursor-pointer ${
                  active
                    ? "border-2 border-[#1E1B2E] bg-[#1E1B2E] text-white"
                    : isLocalPick
                      ? "border-2 border-[#0F766E]/50 bg-[#E8FAF8] text-[#0F766E] hover:bg-[#D1F5EF]"
                      : "border border-[#1E1B2E]/20 bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                }`}
              >
                <span aria-hidden="true">{theme.emoji}</span>
                <span>{copy(theme.nameEn)}</span>
              </button>
            );
          })}

          <button
            type="button"
            aria-pressed={isCustomTheme}
            onClick={() => handleSelectTheme(CUSTOM_THEME_ID)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-extrabold transition-colors cursor-pointer ${
              isCustomTheme
                ? "border-2 border-[#1E1B2E] bg-[#1E1B2E] text-white"
                : "border-2 border-dashed border-[#0F766E]/55 bg-[#E8FAF8] text-[#0F766E] hover:border-[#0F766E] hover:bg-[#D1F5EF]"
            }`}
          >
            <span>✨</span>
            <span>{copy("Custom")}</span>
          </button>
        </div>

        {/* Active Theme Description or Custom Theme Workbench */}
        {isCustomTheme ? (
          <div className="@container space-y-3.5 rounded-2xl border-2 border-[#1E1B2E]/15 bg-[#FAF8F3] p-[min(1rem,3vw)] [&_svg]:shrink-0">
            {/* AI One-Liner Theme Planner */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="custom-theme-idea" className="flex items-center gap-[6px] text-xs font-black text-[#1E1B2E]">
                  <Wand2 className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>
                    {copy("AI One-Liner Planner ({value0} slots)", { value0: activeSlotCount })}
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-1">
                  {CUSTOM_TONE_OPTIONS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={customTone === t.id}
                      onClick={() => setCustomTone(t.id)}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold transition-colors cursor-pointer ${
                        customTone === t.id
                          ? "bg-[#0F766E] text-white"
                          : "bg-white border border-[#1E1B2E]/15 text-[#645E78] hover:border-[#0F766E]"
                      }`}
                    >
                      {copy(t.en)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  id="custom-theme-idea"
                  type="text"
                  dir="auto"
                  maxLength={160}
                  value={customIdea}
                  onChange={(e) => setCustomIdea(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                      e.preventDefault();
                      if (!planningTheme && !planningRef.current) {
                        handleAiPlanTheme();
                      }
                    }
                  }}
                  placeholder={
                    copy("Describe any theme, e.g., software engineer debugging day, chaotic house cat, cafe shop mascot...")
                  }
                  className="min-w-0 flex-[1_1_16rem] rounded-xl border-2 border-[#1E1B2E]/20 bg-white px-[min(0.875rem,3vw)] py-2 text-xs font-bold text-[#1E1B2E] outline-none focus:border-[#0F766E]"
                />
                <button
                  type="button"
                  onClick={handleAiPlanTheme}
                  disabled={planningTheme}
                  className="inline-flex max-w-full items-center justify-center gap-[6px] rounded-xl border-2 border-[#1E1B2E] bg-[#0F766E] px-[min(1rem,3vw)] py-2 text-xs font-black text-white hover:bg-[#0D655E] cursor-pointer disabled:opacity-60 @max-[32rem]:w-full"
                >
                  {planningTheme ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{copy("Planning...")}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>
                        {copy("AI Plan {value0} Slots", { value0: activeSlotCount })}
                      </span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-[#645E78]">
                  {copy("Try:")}
                </span>
                {CUSTOM_IDEA_CHIPS.map((chip) => (
                  <button
                    key={chip.en}
                    type="button"
                    onClick={() => setCustomIdea(copy(chip.en).replace(/^[^\s]+\s/, ""))}
                    className="rounded-full bg-white border border-[#1E1B2E]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
                  >
                    {copy(chip.en)}
                  </button>
                ))}
              </div>
            </div>

            {planNotice && (
              <div
                role={planNotice.type === "error" ? "alert" : "status"}
                className={`rounded-xl border px-3 py-2 text-xs font-bold ${
                  planNotice.type === "error"
                    ? "border-[#C93636]/40 bg-[#FFF0F0] text-[#C93636]"
                    : "border-[#0F766E]/30 bg-[#E8FAF8] text-[#0F766E]"
                }`}
              >
                {planNotice.text}
              </div>
            )}

            {/* Local Custom Theme Quick Tools */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1E1B2E]/10 pt-3">
              <div className="flex flex-wrap items-center gap-2 @max-[20rem]:[&>button]:gap-[6px] @max-[20rem]:[&>button]:rounded-xl @max-[20rem]:[&>button]:px-[8px]">
                <button
                  type="button"
                  aria-expanded={showBulkPaste}
                  onClick={() => setShowBulkPaste((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#1E1B2E]/25 bg-white px-3 py-1 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
                >
                  <ClipboardList className="h-3.5 w-3.5" />
                  <span>{copy("Bulk Paste Lines")}</span>
                </button>

                <button
                  type="button"
                  onClick={handleFillEmptySlots}
                  disabled={emptySlotCount === 0}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#0F766E]/40 bg-[#E8FAF8] px-3 py-1 text-xs font-extrabold text-[#0F766E] hover:bg-[#D1F5EF] cursor-pointer disabled:opacity-50"
                >
                  <Dices className="h-3.5 w-3.5" />
                  <span>
                    {copy("Auto-Fill Blanks{value0}", { value0: emptySlotCount > 0 ? ` (${emptySlotCount})` : "" })}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleClearCustomSlots}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#1E1B2E]/20 bg-white px-3 py-1 text-xs font-bold text-[#645E78] hover:border-[#E04848] hover:text-[#E04848] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{copy("Clear All")}</span>
                </button>
              </div>

              <span className="text-[11px] font-semibold text-[#645E78]">
                {copy("Or type directly in any slot below, or pick from the library")}
              </span>
            </div>

            {showBulkPaste && (
              <div className="space-y-2 rounded-xl border border-[#1E1B2E]/20 bg-white p-[min(0.75rem,2.5vw)]">
                <label htmlFor="bulk-paste-lines" className="block text-[11px] font-bold text-[#645E78]">
                  {captionMode === "none"
                    ? copy("Enter 1 pose description per line (fills slots 1..9 or 1..16):")
                    : copy("One slot per line. Use \"Pose description | Short caption\" to set both:")}
                </label>
                <textarea
                  id="bulk-paste-lines"
                  dir="auto"
                  rows={5}
                  value={bulkPasteText}
                  onChange={(e) => setBulkPasteText(e.target.value)}
                  placeholder={
                    captionMode === "none"
                      ? copy("Yawning with a coffee mug\nWearing sunglasses giving peace sign\nStaring at screen in shock...")
                      : copy("Yawning with a coffee mug | Need coffee\nWearing sunglasses peace sign | Done!\nStaring at screen in shock | SOS")
                  }
                  className="w-full rounded-lg border border-[#1E1B2E]/25 bg-[#FFFDF7] p-[min(0.625rem,2.5vw)] text-xs font-medium text-[#1E1B2E] outline-none focus:border-[#1E1B2E] focus:bg-white"
                />
                <div className="flex flex-wrap items-center justify-end gap-2 @max-[20rem]:[&>button]:w-full @max-[20rem]:[&>button]:px-[8px]">
                  <button
                    type="button"
                    onClick={() => setShowBulkPaste(false)}
                    className="rounded-lg border border-[#1E1B2E]/20 px-3 py-1 text-xs font-bold text-[#645E78] hover:bg-[#F4EFE6] cursor-pointer"
                  >
                    {copy("Cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyBulkPaste}
                    disabled={!bulkPasteText.trim()}
                    className="rounded-lg border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3.5 py-1 text-xs font-black text-[#1E1B2E] hover:bg-[#FFE891] cursor-pointer disabled:opacity-50"
                  >
                    {copy("Apply to Slots")}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3 rounded-2xl border border-[#1E1B2E]/12 bg-[#FAF8F3] p-[min(1rem,3vw)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-[#1E1B2E]">
                {activeTheme.emoji} {copy(activeTheme.descriptionEn)}
              </div>
              <button
                type="button"
                data-testid="toggle-slot-editor-btn"
                aria-expanded={effectiveShowSlotEditor}
                onClick={() => setShowSlotEditor((prev) => !prev)}
                className="inline-flex items-center gap-[6px] rounded-2xl border-2 border-[#1E1B2E]/25 bg-white px-[min(0.875rem,3vw)] py-1 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] transition-colors cursor-pointer [&_svg]:shrink-0"
              >
                {effectiveShowSlotEditor ? (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" />
                    <span>{copy("Hide Slot Editor")}</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span>{copy("Customize All {value0} Slots", { value0: activeSlotCount })}</span>
                  </>
                )}
              </button>
            </div>

            {storyboard ? (
              <div data-testid="storyboard" className="@container space-y-2">
                <div className="flex flex-wrap gap-x-2 text-xs font-extrabold text-[#0F766E]">
                  <span>{copy("{value0} stickers + {value1} GIFs · No extra credits", {
                    value0: activeSlotCount, value1: storyboard.groups.length,
                  })}</span>
                  {storyboard.remaining.map((slot) => (
                    <span key={slot.index}>{copy("Sticker #{value0} is static only.", { value0: slot.index + 1 })}</span>
                  ))}
                </div>
                <div dir="ltr" className="grid grid-cols-1 gap-1.5 @min-[52rem]:grid-cols-2">
                  {storyboard.groups.map((group, index) => (
                    <div
                      key={index}
                      className={`flex min-w-0 flex-col items-center gap-[6px] rounded-xl border border-[#1E1B2E]/15 bg-white p-[10px] text-xs font-bold ${
                        group.length === 2
                          ? "@min-[16rem]:flex-row @max-[16rem]:[&_svg]:rotate-90"
                          : "@min-[24rem]:flex-row @max-[24rem]:[&_svg]:rotate-90"
                      }`}
                    >
                      <span className="shrink-0 text-[10px] font-black text-[#E04848]">GIF {index + 1}</span>
                      {group.map((slot, position) => {
                        const caption = captionMode !== "none" && slot.caption.trim();
                        const text = caption || slot.customPose || copy(slot.pose);
                        return (
                          <span key={slot.index} className="flex w-full min-w-0 items-center gap-[6px] [flex-direction:inherit]">
                            {position > 0 && <ArrowRight aria-hidden="true" className="h-3 w-3 shrink-0 text-[#645E78]" />}
                            <bdi className="w-full min-w-0 text-center leading-snug" title={text}>
                              {text}
                            </bdi>
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            ) : !effectiveShowSlotEditor && (
              <div className="flex flex-wrap gap-1.5">
                {visibleSlots.map((slot) => (
                  <span
                    key={slot.index}
                    className="inline-flex max-w-full items-center gap-1 rounded-2xl border border-[#1E1B2E]/15 bg-white px-[10px] py-1 text-[11px] font-bold text-[#1E1B2E]"
                  >
                    <span dir="ltr" className="shrink-0 text-[10px] font-black text-[#645E78]">
                      #{slot.index + 1}
                    </span>
                    {captionMode === "none" && getSlotPreviewEmoji(themeId, slot)}
                    <span dir="auto">
                      {captionMode !== "none" && slot.caption.trim()
                        ? slot.caption.trim()
                        : slot.customPose?.trim() || copy(slot.pose)}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Per-Slot Rough Preview Legend & Grid (expanded on demand or for Custom theme) */}
        {effectiveShowSlotEditor && (
        <>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E1B2E]/12 bg-[#FFFDF7] px-[min(0.875rem,3vw)] py-2 text-[11px] font-semibold text-[#645E78]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="inline-flex items-center gap-1 rounded-full border border-[#1E1B2E]/15 bg-white px-2 py-0.5 text-[10px] font-extrabold text-[#1E1B2E]">
              <span>{activeStyle.badgeEmoji}</span>
              <span>{copy(activeStyle.nameEn)}</span>
            </span>
            {captionMode !== "none" && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[#1E1B2E]/15 bg-[#FFF3C4]/70 px-2 py-0.5 text-[10px] font-extrabold text-[#1E1B2E]">
                <Type className="h-3 w-3 shrink-0 text-[#E04848]" />
                <span>{copy(resolvedCaptionFont.nameEn)}</span>
              </span>
            )}
            <span>
              {lockedAnchor
                ? copy("Showing your locked character look — final expressions are freshly drawn by AI")
                : copy("Rough style & font preview — final stickers are freshly drawn by AI")}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed={!slotPreviewDark}
              onClick={() => setSlotPreviewDark(false)}
              className={`rounded-lg border px-2 py-0.5 text-[10px] font-extrabold cursor-pointer ${
                !slotPreviewDark
                  ? "border-[#1E1B2E] bg-[#FFF3C4] text-[#1E1B2E]"
                  : "border-[#1E1B2E]/20 bg-white text-[#645E78] hover:border-[#1E1B2E]"
              }`}
            >
              {copy("Light")}
            </button>
            <button
              type="button"
              aria-pressed={slotPreviewDark}
              onClick={() => setSlotPreviewDark(true)}
              className={`rounded-lg border px-2 py-0.5 text-[10px] font-extrabold cursor-pointer ${
                slotPreviewDark
                  ? "border-[#1E1B2E] bg-[#1E1B2E] text-white"
                  : "border-[#1E1B2E]/20 bg-white text-[#645E78] hover:border-[#1E1B2E]"
              }`}
            >
              {copy("Dark")}
            </button>
          </div>
        </div>

        {/* Keep editor indices aligned with the generated sheet in every writing direction. */}
        <div
          dir="ltr"
          className={`grid grid-cols-1 gap-3 @min-[24rem]:grid-cols-2 ${
            activeSlotCount === 9 ? "@min-[36rem]:grid-cols-3" : "@min-[48rem]:grid-cols-4"
          }`}
        >
          {visibleSlots.map((slot) => {
            const hasCustomPose = Boolean(slot.customPose && slot.customPose.trim().length > 0);
            const sourceTheme = slot.sourceThemeId ? getThemePackById(slot.sourceThemeId) : undefined;
            const isCrossSwapped = Boolean(
              sourceTheme &&
                (sourceTheme.id !== themeId ||
                  (typeof slot.sourceSlotIndex === "number" && slot.sourceSlotIndex !== slot.index))
            );
            const slotBlank = isSlotEmpty(slot);
            const canResetSlot = isCustomTheme
              ? !slotBlank
              : slot.customPose !== undefined || isCrossSwapped;
            const actionValue =
              slot.customPose !== undefined
                ? slot.customPose
                : isCustomCaptionPoseMatch(slot.caption, slot.pose)
                  ? copy("Act out the caption “{value0}”", { value0: slot.caption })
                  : copy(slot.pose);

            return (
              <div
                key={slot.index}
                dir={locale === "ar" ? "rtl" : "ltr"}
                className="sticker-panel min-w-0 space-y-2 bg-[#FFFDF7] p-[min(0.75rem,3vw)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-black text-[#645E78]">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span dir="ltr" className="shrink-0">#{slot.index + 1}</span>
                    {activeTheme.storyMode && storyboard && slot.index < activeSlotCount - storyboard.remaining.length && (
                      <span dir="ltr" className="shrink-0 text-[10px] text-[#E04848]">
                        GIF {Math.floor(slot.index / STORY_LENGTH[activeTheme.storyMode]) + 1}
                      </span>
                    )}
                    {hasCustomPose ? (
                      <span className="rounded bg-[#FFF3C4] px-1.5 py-0.5 text-[10px] font-extrabold text-[#1E1B2E]">
                        {copy("Custom")}
                      </span>
                    ) : isCrossSwapped && sourceTheme ? (
                      <span
                        className="rounded bg-[#E8FAF8] px-1.5 py-0.5 text-[10px] font-extrabold text-[#0F766E]"
                        title={copy(sourceTheme.nameEn)}
                      >
                        {sourceTheme.emoji} {copy(sourceTheme.nameEn)}
                      </span>
                    ) : captionMode === "none" ? (
                      <span className="rounded bg-neutral-200 px-1.5 py-0.5 text-[10px]">
                        {copy("No text")}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleShuffleSingleSlot(slot.index)}
                      title={copy("Try another pose")}
                      aria-label={copy("Cycle pose for slot {value0}", { value0: slot.index + 1 })}
                      className="flex h-6 w-6 items-center justify-center rounded-md border border-[#1E1B2E]/15 bg-white text-[#645E78] hover:border-[#0F766E] hover:text-[#0F766E] cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        // WebKit doesn't focus clicked buttons. Give the dialog a return target.
                        event.currentTarget.focus({ preventScroll: true });
                        setPickerSlotIndex(slot.index);
                      }}
                      title={copy("Replace from library")}
                      aria-label={copy("Pick library action for slot {value0}", { value0: slot.index + 1 })}
                      className="flex h-6 w-6 items-center justify-center rounded-md border border-[#1E1B2E]/15 bg-white text-[#645E78] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] hover:text-[#1E1B2E] cursor-pointer"
                    >
                      <ArrowLeftRight className="h-3 w-3" />
                    </button>
                    {canResetSlot && (
                      <button
                        type="button"
                        onClick={() => handleResetSingleSlot(slot.index)}
                        title={copy("Reset this slot")}
                        aria-label={copy("Reset slot {value0}", { value0: slot.index + 1 })}
                        className="flex h-6 w-6 items-center justify-center rounded-md border border-[#1E1B2E]/15 bg-white text-[#645E78] hover:border-[#E04848] hover:text-[#E04848] cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                <StickerSlotPreview
                  slotIndex={slot.index}
                  pose={slot.pose}
                  poseZh={slot.poseZh}
                  previewEmoji={getSlotPreviewEmoji(themeId, slot)}
                  caption={slot.caption}
                  showCaption={captionMode !== "none"}
                  isEmpty={slotBlank}
                  style={activeStyle}
                  resolvedFont={resolvedCaptionFont}
                  primaryReferenceUrl={primaryReferenceUrl}
                  lockedAnchorUrl={lockedAnchor?.previewUrl}
                  darkBg={slotPreviewDark}
                />

                <textarea
                  dir="auto"
                  rows={2}
                  maxLength={60}
                  value={actionValue}
                  onChange={(e) => handleSlotActionChange(slot.index, e.target.value)}
                  onBlur={() => handleSlotActionBlur(slot.index)}
                  aria-label={copy("Slot {value0} action pose", { value0: slot.index + 1 })}
                  placeholder={
                    isCustomTheme
                      ? copy("Type pose for #{value0} or pick from library...", { value0: slot.index + 1 })
                      : copy("Describe custom pose or reaction...")
                  }
                  className={`w-full resize-none rounded-lg border px-1.5 py-1 text-[11px] font-medium leading-snug text-[#1E1B2E]/85 outline-none hover:border-[#1E1B2E]/25 focus:border-[#1E1B2E] focus:bg-white transition-colors ${
                    slotBlank
                      ? "border-dashed border-[#1E1B2E]/20 bg-white/80"
                      : "border-transparent bg-transparent"
                  }`}
                />

                {captionMode !== "none" && (
                  <input
                    type="text"
                    dir="auto"
                    aria-label={copy("Caption for #{value0}", { value0: slot.index + 1 })}
                    value={slot.caption}
                    onChange={(e) => updateSlotCaption(slot.index, e.target.value)}
                    placeholder={copy("Short text")}
                    className="w-full rounded-lg border border-[#1E1B2E]/30 bg-white px-2.5 py-1 text-xs font-extrabold text-[#1E1B2E] outline-none focus:border-[#1E1B2E] focus:bg-[#FFF3C4]/40"
                  />
                )}
              </div>
            );
          })}
        </div>
        </>
        )}

        {pickerSlotIndex !== null && (
          <SlotActionPickerModal
            open
            targetSlotIndex={pickerSlotIndex}
            currentThemeId={themeId}
            captionMode={captionMode}
            isZh={isZh}
            onClose={() => setPickerSlotIndex(null)}
            onSelect={handlePickSlotFromLibrary}
          />
        )}
      </section>
      </div>
      )}

      {/* Error Message */}
      {error && (
        <div
          ref={errorRef}
          tabIndex={-1}
          role="alert"
          aria-labelledby="studio-generation-error"
          className="flex scroll-mb-32 flex-wrap items-center gap-[8px] rounded-2xl border-2 border-[#C93636] bg-[#FFF0F0] p-[10px] text-xs leading-[1.2] font-bold text-[#942828] focus-visible:outline-2 focus-visible:outline-offset-2 @min-[24rem]:px-4 @min-[24rem]:text-sm"
        >
          <span id="studio-generation-error" className="min-w-0 flex-[1_1_12rem] wrap-anywhere hyphens-auto">
            <AlertCircle className="me-[6px] inline-block size-[18px] align-middle" />
            {typeof error === "string"
              ? error
              : needsSignIn
                ? copy("Please sign in to continue.")
                : copy("Your custom theme still has {value0} empty slot(s). Fill them in, use AI Plan, or click Auto-Fill Blanks.", { value0: emptySlotCount })}
          </span>
          {needsSignIn && (
            <Link href="/auth" className="rounded-full bg-[#C93636] px-3 py-1.5 font-black text-white hover:underline">
              {copy("Sign In")}
            </Link>
          )}
        </div>
      )}

      {/* Failed Job Banner */}
      {activeJob?.status === "FAILED" && (() => {
        const failedHeading = copy("Generation Failed (Credits Auto-Refunded)");
        const failedDetail =
          activeJob.errorMessage || activeJob.errorCode
            ? errorCopy(
                copy,
                activeJob.errorMessage,
                "Generation Failed (Credits Auto-Refunded)",
                activeJob.errorCode
              )
            : "";
        return (
          <section className="sticker-card bg-[#FFF0F0] border-[#C93636] p-6 space-y-3">
            <div className="flex items-center gap-2.5">
              <AlertCircle className="h-6 w-6 text-[#C93636]" />
              <h3 className="text-lg font-black text-[#C93636]">
                {failedHeading}
              </h3>
            </div>
            {failedDetail && failedDetail !== failedHeading && (
              <p className="text-xs font-bold text-[#C93636]">{failedDetail}</p>
            )}
          </section>
        );
      })()}

      {/* Keep the actions within the workspace. Short or narrow views need the full editing area. */}
      {!isGenerating && (
        <div
          ref={studioActionsRef}
          data-testid="studio-bottom-bar"
          className="bottom-3 z-30 mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-[8px] rounded-[24px] border-2 border-[#1E1B2E] bg-white p-[8px] shadow-[4px_4px_0px_#1E1B2E]
            @min-[16rem]:[@media(min-height:36rem)]:sticky @min-[36rem]:gap-2.5 @min-[36rem]:rounded-4xl @min-[36rem]:px-5 @min-[36rem]:py-2.5
            [&_button]:max-w-full [&_button]:scroll-mt-20 [&_button]:justify-center [&_button_span]:min-w-0 [&_button_span]:wrap-break-word [&_button_svg]:shrink-0
            @max-[16rem]:-mx-2 @max-[16rem]:[&_button_svg]:size-[20px]
            @max-[36rem]:[&_button]:rounded-[16px]! @max-[36rem]:[&_button]:gap-[5px] @max-[36rem]:[&_button]:px-[8px]"
        >
          {workflowStep === 1 && (
            <>
              <div className="hidden max-w-full items-center gap-2 text-xs font-extrabold text-[#1E1B2E] @min-[36rem]:flex">
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FFF3C4] border border-[#1E1B2E] text-xs">
                  {activeStyle.badgeEmoji}
                </span>
                <span className="wrap-anywhere">
                  {copy(activeStyle.nameEn)}
                </span>
              </div>

              <div className="ms-auto flex w-full flex-wrap items-center gap-[8px] @max-[36rem]:[&_button]:flex-[1_1_min-content] @min-[36rem]:w-auto">
                <button
                  type="button"
                  data-testid="step1-skip-to-pack-btn"
                  onClick={() => navigateToStep(3)}
                  disabled={anyUploading}
                  className="inline-flex items-center gap-1.5 rounded-full border-2 border-[#1E1B2E]/25 bg-[#FFFDF7] px-3.5 sm:px-4 py-2 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer disabled:opacity-55"
                >
                  <span>{copy("Direct Pack")}</span>
                  <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" />
                </button>
                <button
                  type="button"
                  data-testid="step1-next-btn"
                  onClick={() => navigateToStep(2)}
                  disabled={anyUploading}
                  className="sticker-btn inline-flex items-center gap-2 bg-[#E04848] px-4 sm:px-6 py-2.5 text-xs @min-[36rem]:text-sm font-black text-white cursor-pointer disabled:opacity-55"
                >
                  <Eye className="h-4 w-4" />
                  <span>{copy("Next: Preview Look")}</span>
                  <ArrowRight className="h-4 w-4 rtl:-scale-x-100" />
                </button>
              </div>
            </>
          )}

          {workflowStep === 2 && (
            <>
              <button
                type="button"
                data-testid="step2-back-btn"
                onClick={() => navigateToStep(1, { skipValidation: true })}
                disabled={lookBusy}
                className="inline-flex items-center gap-1.5 rounded-full border-2 border-[#1E1B2E]/20 bg-[#FFFDF7] px-3.5 py-2 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer disabled:opacity-50"
              >
                <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
                <span>{copy("Back")}</span>
              </button>

              <div className="hidden max-w-full items-center gap-2 text-xs font-bold text-[#645E78] @min-[44rem]:flex">
                <span className="wrap-anywhere">
                  {lockedAnchor
                    ? copy("Character Look Locked")
                    : copy("Optional · {value0} cr rebated", { value0: lookExploreCost })}
                </span>
              </div>

              <button
                type="button"
                data-testid="step2-next-btn"
                onClick={() => navigateToStep(3)}
                disabled={lookBusy}
                className={`sticker-btn ms-auto inline-flex items-center gap-2 px-4 @max-[36rem]:flex-[1_1_min-content] sm:px-6 py-2.5 text-xs @min-[36rem]:text-sm font-black cursor-pointer disabled:opacity-55 ${
                  lockedAnchor
                    ? "bg-[#0F766E] text-white"
                    : "bg-[#FFF3C4] text-[#1E1B2E]"
                }`}
              >
                <span>
                  {lockedAnchor
                    ? copy("Next: Direct Expressions")
                    : copy("Skip to Expressions")}
                </span>
                <ArrowRight className="h-4 w-4 rtl:-scale-x-100" />
              </button>
            </>
          )}

          {workflowStep === 3 && (
            <>
              <button
                type="button"
                data-testid="step3-back-btn"
                onClick={() => navigateToStep(2, { skipValidation: true })}
                className="inline-flex items-center gap-1.5 rounded-full border-2 border-[#1E1B2E]/20 bg-[#FFFDF7] px-3.5 py-2 text-xs font-extrabold text-[#1E1B2E] hover:border-[#1E1B2E] hover:bg-[#FFF3C4] cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
                <span className="sr-only @min-[36rem]:not-sr-only">{copy("Back")}</span>
              </button>

              <div className="hidden max-w-full items-center gap-2 text-xs font-extrabold text-[#1E1B2E] @min-[36rem]:flex">
                {lockedAnchor ? (
                  <img
                    src={lockedAnchor.previewUrl}
                    alt={copy("Locked character look")}
                    className="h-7 w-7 shrink-0 rounded-full border border-[#0F766E] bg-white object-cover"
                  />
                ) : (
                  <ImageIcon className="h-4 w-4 shrink-0 text-[#E04848]" />
                )}
                <span className="wrap-anywhere">
                  {`${copy("HD 1:1")} · ${gridSize} · ${
                    copy("{value0} credits", { value0: currentCost })
                  }`}
                </span>
                {activeRebate > 0 && (
                  <span className="rounded-full border border-[#0F766E]/40 bg-[#E8FAF8] px-2 py-0.5 text-[10px] font-black text-[#0F766E]">
                    {copy("-{value0} cr rebate", { value0: activeRebate })}
                  </span>
                )}
              </div>

              <div className="ms-auto flex max-w-full items-center @max-[36rem]:flex-[1_1_min-content] [&_button]:w-full">
                {hasInsufficientCredits ? (
                  <button
                    type="button"
                    disabled
                    className="sticker-btn flex items-center gap-2 bg-[#FFF3C4] px-5 sm:px-6 py-2.5 text-xs @min-[36rem]:text-sm font-black text-[#1E1B2E] opacity-75 cursor-not-allowed"
                  >
                    <Coins className="h-4 w-4 text-[#FB5607]" />
                    <span>
                      {copy("Insufficient credits (needs {value0}).", { value0: currentCost })}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="generate-pack-btn"
                    onClick={handleGenerate}
                    disabled={workflowBusy || anyUploading}
                    className="sticker-btn flex items-center gap-2 bg-[#E04848] px-5 sm:px-7 py-2.5 text-xs @min-[36rem]:text-sm font-black text-white cursor-pointer disabled:opacity-60"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {copy("Generate HD Pack ({value0} Credits)", { value0: currentCost })}
                    </span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
