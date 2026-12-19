"use client";
import { isCaptionMode, truncateCaption } from "@/config/captions.mjs";
import { useCopy } from "@/i18n/useCopy";


import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import {
  Loader2,
  Scissors,
  Trash2,
  Plus,
  CheckCircle2,
  Clock,
  AlertCircle,
  Sparkles,
  Search,
  Repeat2,
} from "lucide-react";
import { useSession } from "@/lib/auth-client";
import { writeStudioDraft, type SavedDraftReference } from "@/lib/studio-draft";
import { getStylePresetById } from "@/config/styles";
import {
  buildCustomActionPose,
  buildCustomCaptionPose,
  buildDefaultSlots,
  detectPoseVariantIndex,
  getSlotPoseVariant,
  getSlotSourcePreset,
  getThemeDisplayName,
  isCustomThemeId,
  isDefaultSlotCaption,
  normalizePoseVariant,
} from "@/config/themes";
import type {
  CaptionMode,
  GridSize,
  ReferenceImageRecord,
  StickerPackStatus,
  StickerSlotSnapshot,
} from "@/db/schema";

interface PackSummary {
  id: string;
  status: StickerPackStatus;
  gridSize: GridSize;
  styleId: string;
  themeId: string;
  userPrompt: string;
  masterImageUrl: string | null;
  thumbImageUrl?: string | null;
  creditsCost: number;
  createdAt: string;
}

async function fetchPacksPage(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as {
    packs: PackSummary[];
    nextCursor?: string | null;
    totalCount?: number;
    filteredCount?: number;
  };
  if (!Array.isArray(data.packs)) throw new Error("Invalid response");
  return data;
}

const THUMB_TARGET_SIZE = 480;
const THUMB_WEBP_QUALITY = 0.78;
const THUMB_MAX_BYTES = 256 * 1024;
const MAX_CONCURRENT_THUMB_HEALS = 2;

const healedOrQueuedThumbPackIds = new Set<string>();
const pendingThumbHealQueue: Array<() => Promise<void>> = [];
let activeThumbHeals = 0;

function drainThumbHealQueue() {
  while (activeThumbHeals < MAX_CONCURRENT_THUMB_HEALS && pendingThumbHealQueue.length > 0) {
    const task = pendingThumbHealQueue.shift();
    if (!task) break;
    activeThumbHeals++;
    task()
      .catch(() => {})
      .finally(() => {
        activeThumbHeals--;
        drainThumbHealQueue();
      });
  }
}

async function encodeThumbWebpFromImage(img: HTMLImageElement): Promise<Blob | null> {
  const naturalWidth = img.naturalWidth;
  const naturalHeight = img.naturalHeight;
  if (!naturalWidth || !naturalHeight) return null;

  const scale = Math.min(1, THUMB_TARGET_SIZE / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), "image/webp", THUMB_WEBP_QUALITY);
    });
    if (!blob || blob.type !== "image/webp" || blob.size === 0 || blob.size > THUMB_MAX_BYTES) {
      return null;
    }
    return blob;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function scheduleThumbSelfHeal(packId: string, img: HTMLImageElement) {
  if (healedOrQueuedThumbPackIds.has(packId)) return;
  healedOrQueuedThumbPackIds.add(packId);
  pendingThumbHealQueue.push(async () => {
    try {
      const blob = await encodeThumbWebpFromImage(img);
      if (!blob) return;
      await fetch(`/api/packs/${encodeURIComponent(packId)}/thumb`, {
        method: "POST",
        headers: { "Content-Type": "image/webp" },
        body: blob,
      });
    } catch {
      // Non-blocking background optimization; ignore network/browser failures.
    }
  });
  drainThumbHealQueue();
}

interface PackRemixDetail {
  id: string;
  gridSize: GridSize;
  themeId: string;
  captionMode: CaptionMode;
  slotsConfig: StickerSlotSnapshot[];
  referenceImages: ReferenceImageRecord[];
}

export function PacksGallery() {
  const copy = useCopy();
  const locale = useLocale();
  const router = useRouter();
  const { data: session, isPending: sessionLoading } = useSession();
  const userId = session?.user?.id ?? null;

  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [filteredCount, setFilteredCount] = useState<number>(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<"initial" | "more" | null>(null);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const queryRequest = useRef<AbortController | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [remixingId, setRemixingId] = useState<string | null>(null);
  const [remixFailedId, setRemixFailedId] = useState<string | null>(null);
  const remixRequest = useRef<AbortController | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "COMPLETED" | "OTHER">("ALL");
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, true>>({});
  const [failedImages, setFailedImages] = useState<Record<string, string>>({});
  const failedThumbIdsRef = useRef<Record<string, true>>({});

  function markThumbFailed(packId: string) {
    if (failedThumbIdsRef.current[packId]) return;
    failedThumbIdsRef.current = { ...failedThumbIdsRef.current, [packId]: true };
    setFailedThumbIds(failedThumbIdsRef.current);
  }

  useEffect(() => {
    setRemixingId(null);
    setRemixFailedId(null);
    return () => remixRequest.current?.abort();
  }, [userId]);

  async function handleRemix(pack: PackSummary) {
    if (remixingId || !userId) return;
    const controller = new AbortController();
    remixRequest.current = controller;
    setRemixingId(pack.id);
    setRemixFailedId(null);

    try {
      const res = await fetch(`/api/packs/${encodeURIComponent(pack.id)}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { pack: detail } = (await res.json()) as { pack?: PackRemixDetail };
      if (controller.signal.aborted) return;
      if (
        detail?.id !== pack.id || detail.gridSize !== pack.gridSize || detail.themeId !== pack.themeId ||
        !isCaptionMode(detail.captionMode) || !Array.isArray(detail.slotsConfig) ||
        !Array.isArray(detail.referenceImages)
      ) {
        throw new Error("Invalid remix detail");
      }

      const { captionMode } = detail;
      const nextVariant = normalizePoseVariant(detectPoseVariantIndex(pack.themeId, detail.slotsConfig) + 1);
      const variantDefaults = buildDefaultSlots(pack.themeId, pack.gridSize, captionMode, nextVariant);
      const editedIndices: number[] = [];
      const nextSlots = variantDefaults.map((def, idx) => {
        const prevSlot = detail.slotsConfig[idx];
        const caption =
          captionMode === "none"
            ? ""
            : truncateCaption((prevSlot?.caption ?? def.caption).trim());

        if (prevSlot?.customPose?.trim()) {
          const customAction = buildCustomActionPose(prevSlot.customPose, nextVariant);
          return {
            index: idx,
            pose: customAction.pose,
            poseZh: customAction.poseZh,
            caption,
            customPose: prevSlot.customPose.trim(),
          };
        }

        if (prevSlot?.sourceThemeId && typeof prevSlot.sourceSlotIndex === "number") {
          const source = getSlotSourcePreset(pack.themeId, {
            index: idx,
            sourceThemeId: prevSlot.sourceThemeId,
            sourceSlotIndex: prevSlot.sourceSlotIndex,
          });
          if (source) {
            const chosen = getSlotPoseVariant(source.slotPreset, nextVariant);
            return {
              index: idx,
              pose: chosen.pose,
              poseZh: chosen.poseZh,
              caption,
              sourceThemeId: source.theme.id,
              sourceSlotIndex: source.slotIndex,
            };
          }
        }

        if (
          captionMode !== "none" &&
          caption.length > 0 &&
          !isDefaultSlotCaption(pack.themeId, idx, captionMode, caption)
        ) {
          editedIndices.push(idx);
          const customPose = buildCustomCaptionPose(caption, nextVariant);
          return {
            index: idx,
            pose: customPose.pose,
            poseZh: customPose.poseZh,
            caption,
          };
        }

        return {
          ...def,
          caption,
        };
      });
      const anchor = detail.referenceImages.find((ref) => ref.role === "character_anchor");
      const references = detail.referenceImages.filter(
        (ref): ref is SavedDraftReference => ref.role !== "character_anchor"
      );
      const saved = writeStudioDraft({
        ownerUserId: userId,
        userPrompt: pack.userPrompt,
        styleId: pack.styleId,
        themeId: pack.themeId,
        gridSize: pack.gridSize,
        captionMode,
        poseVariant: nextVariant,
        slots: nextSlots,
        editedIndices,
        references,
        lockedAnchor: anchor && { url: anchor.url, mimeType: anchor.mimeType, styleId: pack.styleId },
        workflowStep: 2,
      });
      if (!saved) throw new Error("Draft storage unavailable");
    } catch {
      if (!controller.signal.aborted) setRemixFailedId(pack.id);
      return;
    } finally {
      if (!controller.signal.aborted) {
        remixRequest.current = null;
        setRemixingId(null);
      }
    }

    router.push(
      `/studio?style=${encodeURIComponent(pack.styleId)}&theme=${encodeURIComponent(pack.themeId)}&remix=1`
    );
  }

  // Debounce server-side search input so typing does not spam /api/packs
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  function buildPacksUrl(cursor?: string | null) {
    const params = new URLSearchParams();
    params.set("limit", "24");
    if (statusFilter !== "ALL") params.set("status", statusFilter);
    if (debouncedQuery) {
      params.set("q", debouncedQuery);
      params.set("locale", locale);
    }
    if (cursor) params.set("cursor", cursor);
    return `/api/packs?${params.toString()}`;
  }

  function formatStatus(status: StickerPackStatus) {
    if (status === "PENDING") return copy("Queued");
    if (status === "PROCESSING") return copy("Generating");
    if (status === "FAILED") return copy("Failed");
    return copy("Completed");
  }

  useEffect(() => {
    if (sessionLoading) return;
    setLoadError(null);
    setLoadingMore(false);
    setNextCursor(null);
    if (!userId) {
      setLoadedUserId(null);
      setPacks([]);
      setTotalCount(0);
      setFilteredCount(0);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    queryRequest.current = controller;
    setLoading(true);
    fetchPacksPage(buildPacksUrl(), controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setPacks(data.packs);
        setFailedImages({});
        setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
        setTotalCount(typeof data.totalCount === "number" ? data.totalCount : data.packs.length);
        setFilteredCount(
          typeof data.filteredCount === "number" ? data.filteredCount : data.packs.length
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError("initial");
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoadedUserId(userId);
        setLoading(false);
      });
    return () => controller.abort();
  }, [userId, sessionLoading, loadAttempt, statusFilter, debouncedQuery, locale]);

  async function handleLoadMore() {
    const signal = queryRequest.current?.signal;
    if (!signal || signal.aborted || !nextCursor || loading || loadingMore) return;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const data = await fetchPacksPage(buildPacksUrl(nextCursor), signal);
      if (signal.aborted) return;
      setPacks((prev) => {
        const seen = new Set(prev.map((pack) => pack.id));
        const appended = data.packs.filter((pack) => !seen.has(pack.id));
        return [...prev, ...appended];
      });
      setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      if (typeof data.totalCount === "number") setTotalCount(data.totalCount);
      if (typeof data.filteredCount === "number") setFilteredCount(data.filteredCount);
    } catch {
      if (!signal.aborted) setLoadError("more");
    } finally {
      if (!signal.aborted) setLoadingMore(false);
    }
  }

  async function handleDelete(pack: PackSummary) {
    setDeleteError(null);
    setDeletingId(pack.id);
    try {
      const res = await fetch(`/api/packs/${encodeURIComponent(pack.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { retryable?: boolean } | null;
        if (res.status === 409) {
          setDeleteError(
            copy("This pack is still generating. Wait for it to finish before deleting.")
          );
          return;
        }
        if (body?.retryable) {
          setDeleteError(
            copy("Cloud storage cleanup failed. The pack was kept so you can retry deletion.")
          );
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      setPacks((prev) => prev.filter((p) => p.id !== pack.id));
      setTotalCount((prev) => Math.max(0, prev - 1));
      setFilteredCount((prev) => Math.max(0, prev - 1));
      setConfirmDeleteId((prev) => (prev === pack.id ? null : prev));
    } catch {
      setDeleteError(copy("Failed to delete pack. Please try again."));
    } finally {
      setDeletingId(null);
    }
  }

  if (sessionLoading || (userId && loadedUserId !== userId)) {
    return (
      <div className="mx-auto flex min-h-[50vh] max-w-5xl items-center justify-center px-4">
        <Loader2 className="h-6 w-6 animate-spin text-[#FF6B6B]" />
      </div>
    );
  }

  if (!session?.user) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
        <div className="sticker-card p-10 text-center space-y-4">
          <Sparkles className="mx-auto h-10 w-10 text-[#FF6B6B]" />
          <h1 className="text-2xl font-black">
            {copy("Sign in to view your Sticker Packs")}
          </h1>
          <Link
            href="/auth"
            className="sticker-btn inline-flex items-center gap-2 bg-[#FF6B6B] px-6 py-2.5 text-sm font-extrabold text-white"
          >
            {copy("Sign In")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black">{copy("My Sticker Packs")}</h1>
          <p className="text-sm font-medium text-[#645E78]">
            {copy("All your expressions, in one place. Open a finished sheet to save individual PNGs or download the full ZIP.")}
          </p>
        </div>

        <Link
          href="/studio"
          className="sticker-btn inline-flex items-center gap-2 bg-[#FF6B6B] px-5 py-2.5 text-sm font-extrabold text-white"
        >
          <Plus className="h-4 w-4" />
          <span>{copy("New Sticker Pack")}</span>
        </Link>
      </div>

      {deleteError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border-2 border-[#EE5253] bg-[#FFF0F0] px-4 py-3 text-sm font-bold text-[#EE5253]"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{deleteError}</span>
          </span>
          <button
            type="button"
            onClick={() => setDeleteError(null)}
            className="cursor-pointer text-xs underline"
          >
            {copy("Dismiss")}
          </button>
        </div>
      )}

      {loadError === "initial" ? (
        <div role="alert" className="sticker-card p-8 text-center space-y-4">
          <p>{copy("Could not load your packs. The service may have reached its resource limit. Please retry later.")}</p>
          <button
            type="button"
            className="sticker-btn bg-white px-5 py-2"
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            {copy("Retry")}
          </button>
        </div>
      ) : totalCount === 0 && !debouncedQuery && statusFilter === "ALL" ? (
        <div className="sticker-card p-12 text-center space-y-4">
          <p className="text-base font-bold text-[#645E78]">
            {copy("No sticker packs yet. Create your first one!")}
          </p>
          <Link
            href="/studio"
            className="sticker-btn inline-flex items-center gap-2 bg-[#FFF3C4] px-6 py-2.5 text-sm font-extrabold text-[#1E1B2E]"
          >
            <Sparkles className="h-4 w-4" />
            <span>{copy("Open Studio")}</span>
          </Link>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Search & Status Filters */}
          <div className="sticker-panel flex flex-wrap items-center justify-between gap-3 p-3.5">
            <div className="flex flex-1 min-w-[220px] items-center gap-2 rounded-xl border border-[#1E1B2E]/20 bg-[#FFFDF7] px-3 py-2 focus-within:border-[#1E1B2E] focus-within:bg-white">
              <Search className="h-4 w-4 shrink-0 text-[#645E78]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label={copy("Search prompt, style, or theme...")}
                placeholder={copy("Search prompt, style, or theme...")}
                className="w-full bg-transparent text-xs font-bold text-[#1E1B2E] outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "ALL", label: copy("All ({value0})", { value0: totalCount }) },
                  { id: "COMPLETED", label: copy("Completed") },
                  { id: "OTHER", label: copy("In Progress / Failed") },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={statusFilter === tab.id}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-full px-3 py-1.5 text-xs font-extrabold transition-colors cursor-pointer ${
                    statusFilter === tab.id
                      ? "bg-[#1E1B2E] text-white"
                      : "bg-[#F4EFE6] text-[#1E1B2E] hover:bg-[#FFF3C4]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <p role="status" className="p-10 text-center text-sm font-bold text-[#645E78]">{copy("Loading...")}</p>
          ) : packs.length === 0 ? (
            <div className="sticker-panel p-10 text-center text-sm font-bold text-[#645E78]">
              {copy("No matching sticker packs found.")}
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {packs.map((pack) => {
                const style = getStylePresetById(pack.styleId);
                const styleTitle = style ? (copy(style.nameEn)) : pack.styleId;
                const themeTitle = isCustomThemeId(pack.themeId) ? copy("Custom") : copy(getThemeDisplayName(pack.themeId, false));
                const useThumb = Boolean(pack.thumbImageUrl && !failedThumbIds[pack.id]);
                const imageSrc = useThumb ? pack.thumbImageUrl! : pack.masterImageUrl;

                return (
                  <div key={pack.id} className="sticker-card overflow-hidden flex flex-col">
                    <Link
                      href={`/packs/view?id=${encodeURIComponent(pack.id)}`}
                      className="relative aspect-square bg-[#FFFDF7] border-b-2 border-[#1E1B2E] flex items-center justify-center overflow-hidden"
                    >
                      {imageSrc && failedImages[pack.id] !== imageSrc ? (
                        <img
                          src={imageSrc}
                          alt={copy("Your finished sticker sheet")}
                          width={THUMB_TARGET_SIZE}
                          height={THUMB_TARGET_SIZE}
                          loading="lazy"
                          decoding="async"
                          onError={() => {
                            if (useThumb && pack.masterImageUrl) {
                              markThumbFailed(pack.id);
                            } else {
                              setFailedImages((prev) => ({ ...prev, [pack.id]: imageSrc }));
                            }
                          }}
                          onLoad={(event) => {
                            if (
                              !useThumb &&
                              failedThumbIdsRef.current[pack.id] &&
                              pack.status === "COMPLETED" &&
                              pack.thumbImageUrl
                            ) {
                              scheduleThumbSelfHeal(pack.id, event.currentTarget);
                            }
                          }}
                          className="h-full w-full object-cover hover:scale-[1.02] transition-transform"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-2 text-xs font-bold text-[#645E78]">
                          {pack.status === "FAILED" || pack.status === "COMPLETED" ? (
                            <AlertCircle className="h-8 w-8 text-[#EE5253]" />
                          ) : (
                            <Loader2 className="h-8 w-8 animate-spin text-[#FF6B6B]" />
                          )}
                          <span>{pack.status === "COMPLETED" ? copy("Sticker sheet unavailable.") : formatStatus(pack.status)}</span>
                        </div>
                      )}

                      <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-white px-2.5 py-0.5 text-[11px] font-black">
                        {pack.status === "COMPLETED" && (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#2EC4B6]" />
                        )}
                        {(pack.status === "PENDING" || pack.status === "PROCESSING") && (
                          <Clock className="h-3.5 w-3.5 text-[#FB5607]" />
                        )}
                        {pack.status === "FAILED" && (
                          <AlertCircle className="h-3.5 w-3.5 text-[#EE5253]" />
                        )}
                        <span>{pack.gridSize}</span>
                      </span>
                    </Link>

                    <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                      <div className="space-y-1">
                        <div className="font-black text-sm">
                          {styleTitle} · {themeTitle}
                        </div>
                        <p className="line-clamp-2 text-xs font-medium text-[#645E78]">
                          {pack.userPrompt || (copy("Reference photo pack"))}
                        </p>
                      </div>

                      {remixFailedId === pack.id && (
                        <p role="alert" className="text-xs font-bold text-[#B42318]">
                          {copy("Could not start the remix. Your draft is unchanged. Please try again.")}
                        </p>
                      )}
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#1E1B2E]/10">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/packs/view?id=${encodeURIComponent(pack.id)}`}
                            className="inline-flex items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1 text-xs font-extrabold hover:bg-[#FFE680]"
                          >
                            <Scissors className="h-3.5 w-3.5" />
                            <span>{copy("Slice")}</span>
                          </Link>
                          <button
                            type="button"
                            onClick={() => handleRemix(pack)}
                            disabled={remixingId !== null}
                            className="inline-flex items-center gap-1 rounded-full border border-[#0F766E]/40 bg-[#E8FAF8] px-3 py-1 text-xs font-extrabold text-[#0F766E] hover:bg-[#D1F5EF] cursor-pointer disabled:opacity-60"
                            title={copy("Keep character & captions, generate with fresh poses")}
                          >
                            {remixingId === pack.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Repeat2 className="h-3.5 w-3.5" />
                            )}
                            <span>{copy("Remix")}</span>
                          </button>
                        </div>

                        {confirmDeleteId === pack.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleDelete(pack)}
                              disabled={deletingId === pack.id}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-[#EE5253] px-2.5 py-1 text-[11px] font-extrabold text-white disabled:opacity-60"
                            >
                              {deletingId === pack.id && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>{copy("Confirm")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={deletingId === pack.id}
                              className="cursor-pointer rounded-full border-2 border-[#1E1B2E]/30 bg-white px-2.5 py-1 text-[11px] font-bold text-[#645E78] hover:border-[#1E1B2E] hover:text-[#1E1B2E]"
                            >
                              {copy("Cancel")}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(pack.id)}
                            disabled={deletingId !== null}
                            aria-label={copy("Delete pack")}
                            className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[#1E1B2E]/30 text-[#645E78] hover:border-[#EE5253] hover:text-[#EE5253] cursor-pointer disabled:opacity-50"
                            title={copy("Delete")}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {nextCursor && (
            <div className="flex flex-col items-center gap-2 pt-2">
              {loadError === "more" && (
                <p role="alert" className="text-sm font-bold text-[#B42318]">
                  {copy("Failed to load more packs. Please retry.")}
                </p>
              )}
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={loadingMore || searchQuery.trim() !== debouncedQuery}
                className="sticker-btn inline-flex items-center gap-2 bg-white px-6 py-2.5 text-xs font-extrabold text-[#1E1B2E] cursor-pointer disabled:opacity-60"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {loadingMore
                    ? copy("Loading...")
                    : copy("Load more ({value0} of {value1})", { value0: packs.length, value1: filteredCount })}
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
