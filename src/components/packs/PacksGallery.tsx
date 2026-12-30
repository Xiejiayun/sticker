"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavigationLink as Link } from "@/components/NavigationLink";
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
import type { StickerPackStatus } from "@/db/schema";
import { useCopy } from "@/i18n/useCopy";
import { useSession } from "@/lib/auth-client";
import type { PackRemixDetail, RemixSource } from "@/lib/pack-remix";
import { writeRemixDraft } from "@/lib/studio-draft";

interface PackSummary extends RemixSource {
  status: StickerPackStatus;
  masterImageUrl: string | null;
  thumbImageUrl?: string | null;
}

interface PacksPage {
  packs: PackSummary[];
  nextCursor?: string | null;
  totalCount?: number;
  filteredCount?: number;
}

function isPacksPage(value: unknown): value is PacksPage {
  const page = value as Partial<PacksPage> | null;
  if (!Array.isArray(page?.packs)) return false;
  if (page.nextCursor != null) {
    if (typeof page.nextCursor !== "string" || !page.nextCursor.trim() || !page.packs.length) return false;
  }
  // A next cursor means the server found at least one more row. Later pages may omit both counts.
  const minimumCount = page.packs.length + (page.nextCursor ? 1 : 0);
  for (const count of [page.totalCount, page.filteredCount]) {
    if (count !== undefined && (!Number.isSafeInteger(count) || count < minimumCount)) return false;
  }
  if (page.totalCount !== undefined && page.filteredCount !== undefined && page.filteredCount > page.totalCount) {
    return false;
  }

  const ids = new Set<string>();
  for (const pack of page.packs) {
    // Older packs can refer to retired styles and themes. Their IDs still work as labels.
    if (
      !pack ||
      [pack.id, pack.styleId, pack.themeId].some((id) => typeof id !== "string" || !id.trim()) ||
      ids.has(pack.id) ||
      !["PENDING", "PROCESSING", "COMPLETED", "FAILED"].includes(pack.status) ||
      (pack.gridSize !== "3x3" && pack.gridSize !== "4x4") ||
      typeof pack.userPrompt !== "string" ||
      (pack.masterImageUrl !== null && typeof pack.masterImageUrl !== "string") ||
      (pack.thumbImageUrl != null && typeof pack.thumbImageUrl !== "string")
    ) {
      return false;
    }
    ids.add(pack.id);
  }
  return true;
}

async function fetchPacksPage(url: string, signal: AbortSignal) {
  // Let an immediate unmount (including Strict Mode's effect replay) cancel before sending.
  await Promise.resolve();
  signal.throwIfAborted();
  // Each page gets a fresh deadline. A slow page must not cancel its query or later retries.
  const request = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  const response = await fetch(url, { signal: request });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data: unknown = await response.json();
  request.throwIfAborted();
  if (!isPacksPage(data)) throw new Error("Invalid pack list");
  return data;
}

const THUMB_TARGET_SIZE = 480;
const THUMB_WEBP_QUALITY = 0.78;
const THUMB_MAX_BYTES = 256 * 1024;
const MAX_CONCURRENT_THUMB_HEALS = 2;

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

function createThumbRepairQueue(signal: AbortSignal) {
  const attempted = new Set<string>();
  const pending: Array<{ packId: string; img: HTMLImageElement }> = [];
  let active = 0;
  signal.addEventListener("abort", () => { pending.length = 0; }, { once: true });

  async function repair(packId: string, img: HTMLImageElement) {
    try {
      const blob = await encodeThumbWebpFromImage(img);
      // Canvas encoding cannot be aborted. Its owner may have left in the meantime.
      if (!blob || signal.aborted) return;
      await fetch(`/api/packs/${encodeURIComponent(packId)}/thumb`, {
        method: "POST",
        headers: { "Content-Type": "image/webp" },
        body: blob,
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
    } catch {
      // Keep showing the original sheet. A later visit can attempt the repair again.
    } finally {
      active--;
      drain();
    }
  }

  function drain() {
    while (!signal.aborted && active < MAX_CONCURRENT_THUMB_HEALS) {
      const task = pending.shift();
      if (!task) break;
      active++;
      void repair(task.packId, task.img);
    }
  }

  return (packId: string, img: HTMLImageElement) => {
    if (signal.aborted || attempted.has(packId)) return;
    attempted.add(packId);
    pending.push({ packId, img });
    drain();
  };
}

interface PacksGalleryProps {
  styleNames: Record<string, string>;
  themeNames: Record<string, string>;
}

function GalleryLoading() {
  return (
    <div className="mx-auto flex min-h-[50vh] max-w-5xl items-center justify-center px-4">
      <Loader2 className="h-6 w-6 animate-spin text-[#FF6B6B]" />
    </div>
  );
}

export function PacksGallery(props: PacksGalleryProps) {
  const copy = useCopy();
  const { data: session, isPending } = useSession();
  const userId = session?.user?.id;
  if (isPending) return <GalleryLoading />;
  if (!userId) {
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

  return <UserPacksGallery key={userId} userId={userId} {...props} />;
}

function UserPacksGallery({ styleNames, themeNames, userId }: PacksGalleryProps & { userId: string }) {
  const copy = useCopy();
  const locale = useLocale();
  const router = useRouter();

  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [filteredCount, setFilteredCount] = useState<number>(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<"initial" | "refresh" | null>("initial");
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<"initial" | "more" | null>(null);
  const queryRequest = useRef<AbortController | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const cancelDeleteButton = useRef<HTMLButtonElement>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteRequest = useRef<AbortController | null>(null);
  const [remixingId, setRemixingId] = useState<string | null>(null);
  const [remixFailedId, setRemixFailedId] = useState<string | null>(null);
  const remixRequest = useRef<AbortController | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "COMPLETED" | "OTHER">("ALL");
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, true>>({});
  const [failedImages, setFailedImages] = useState<Record<string, string>>({});
  const failedThumbIdsRef = useRef<Record<string, true>>({});
  const scheduleThumbRepair = useRef<ReturnType<typeof createThumbRepairQueue> | null>(null);

  function markThumbFailed(packId: string) {
    if (failedThumbIdsRef.current[packId]) return;
    failedThumbIdsRef.current = { ...failedThumbIdsRef.current, [packId]: true };
    setFailedThumbIds(failedThumbIdsRef.current);
  }

  useLayoutEffect(() => {
    const repairs = new AbortController();
    scheduleThumbRepair.current = createThumbRepairQueue(repairs.signal);
    return () => {
      repairs.abort();
      scheduleThumbRepair.current = null;
      remixRequest.current?.abort();
      deleteRequest.current?.abort();
    };
  }, []);

  async function handleRemix(pack: PackSummary) {
    if (remixingId) return;
    const controller = new AbortController();
    remixRequest.current = controller;
    setRemixingId(pack.id);
    setRemixFailedId(null);

    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      const [res, { buildRemixDraft }] = await Promise.all([
        fetch(`/api/packs/${encodeURIComponent(pack.id)}`, { signal }),
        import("@/lib/pack-remix"),
      ]);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { pack: detail } = (await res.json()) as { pack?: PackRemixDetail };
      signal.throwIfAborted();
      const saved = writeRemixDraft(buildRemixDraft(pack, detail, userId));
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

  function presetTitle(names: Record<string, string>, id: string) {
    return Object.hasOwn(names, id) ? copy(names[id]) : id;
  }

  function formatStatus(status: StickerPackStatus) {
    if (status === "PENDING") return copy("Queued");
    if (status === "PROCESSING") return copy("Generating");
    if (status === "FAILED") return copy("Failed");
    return copy("Completed");
  }

  useEffect(() => {
    setLoadError(null);
    setLoadingMore(false);
    setNextCursor(null);
    const controller = new AbortController();
    queryRequest.current = controller;
    setLoading((current) => current ?? "refresh");
    fetchPacksPage(buildPacksUrl(), controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setPacks(data.packs);
        setFailedImages({});
        setNextCursor(data.nextCursor ?? null);
        setTotalCount(data.totalCount ?? data.packs.length);
        setFilteredCount(data.filteredCount ?? data.packs.length);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError("initial");
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoading(null);
      });
    return () => controller.abort();
  }, [loadAttempt, statusFilter, debouncedQuery, locale]);

  async function handleLoadMore() {
    const signal = queryRequest.current?.signal;
    if (!signal || signal.aborted || !nextCursor || loading || loadingMore) return;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const data = await fetchPacksPage(buildPacksUrl(nextCursor), signal);
      if (signal.aborted) return;
      if (data.nextCursor === nextCursor) throw new Error("Pack cursor did not advance");
      setPacks((prev) => {
        const seen = new Set(prev.map((pack) => pack.id));
        const appended = data.packs.filter((pack) => !seen.has(pack.id));
        return [...prev, ...appended];
      });
      setNextCursor(data.nextCursor ?? null);
      if (data.totalCount !== undefined) setTotalCount(data.totalCount);
      if (data.filteredCount !== undefined) setFilteredCount(data.filteredCount);
    } catch {
      if (!signal.aborted) setLoadError("more");
    } finally {
      if (!signal.aborted) setLoadingMore(false);
    }
  }

  async function handleDelete(pack: PackSummary) {
    const originalQuery = queryRequest.current?.signal;
    if (!originalQuery || originalQuery.aborted || deleteRequest.current) return;
    const controller = new AbortController();
    deleteRequest.current = controller;
    setDeleteError(null);
    setDeletingId(pack.id);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      const res = await fetch(`/api/packs/${encodeURIComponent(pack.id)}`, { method: "DELETE", signal });
      signal.throwIfAborted();
      if (res.status === 409) {
        setDeleteError(copy("This pack is still generating. Wait for it to finish before deleting."));
        return;
      }
      if (res.status === 401 || res.status === 403) {
        setDeleteError(copy("Failed to delete pack. Please try again."));
        return;
      }
      const body = (await res.json()) as { ok?: boolean; retryable?: boolean } | null;
      signal.throwIfAborted();
      if (res.status === 502 && body?.retryable === true) {
        setDeleteError(copy("Cloud storage cleanup failed. The pack was kept so you can retry deletion."));
        return;
      }
      if (!res.ok || body?.ok !== true) throw new Error("Unconfirmed deletion");
      setConfirmDeleteId(null);
      if (originalQuery.aborted || (packs.length === 1 && nextCursor)) {
        setLoadAttempt((attempt) => attempt + 1);
        return;
      }
      setPacks((prev) => prev.filter((item) => item.id !== pack.id));
      setTotalCount((prev) => Math.max(0, prev - 1));
      setFilteredCount((prev) => Math.max(0, prev - 1));
    } catch {
      if (controller.signal.aborted) return;
      // The server may already have removed the pack. Recheck the current list without replaying DELETE.
      setConfirmDeleteId(null);
      setDeleteError(copy("Deletion wasn’t confirmed. Check your packs before trying again."));
      setLoadAttempt((attempt) => attempt + 1);
    } finally {
      if (!controller.signal.aborted) {
        deleteRequest.current = null;
        setDeletingId(null);
      }
    }
  }

  if (loading === "initial") return <GalleryLoading />;
  const showFilters = totalCount > 0 || Boolean(debouncedQuery) || statusFilter !== "ALL";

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
          className="flex items-center justify-between gap-3 rounded-2xl border-2 border-[#EE5253] bg-[#FFF0F0] px-4 py-3 text-sm font-bold text-[#B42318]"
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

      {showFilters && (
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
      ) : !showFilters && !loading ? (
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
          {loading ? (
            <p role="status" className="p-10 text-center text-sm font-bold text-[#645E78]">{copy("Loading...")}</p>
          ) : packs.length === 0 ? (
            <div className="sticker-panel p-10 text-center text-sm font-bold text-[#645E78]">
              {copy("No matching sticker packs found.")}
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {packs.map((pack) => {
                const styleTitle = presetTitle(styleNames, pack.styleId);
                const themeTitle = presetTitle(themeNames, pack.themeId);
                const useThumb = Boolean(pack.thumbImageUrl && !failedThumbIds[pack.id]);
                const imageSrc = useThumb ? pack.thumbImageUrl! : pack.masterImageUrl;
                const confirmingDelete = confirmDeleteId === pack.id;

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
                              scheduleThumbRepair.current?.(pack.id, event.currentTarget);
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
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#1E1B2E]/10">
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

                        <div
                          className="ms-auto flex flex-wrap items-center justify-end gap-1.5"
                          role={confirmingDelete ? "group" : undefined}
                          aria-label={confirmingDelete ? copy("Delete pack") : undefined}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape" || !confirmingDelete || deletingId) return;
                            event.preventDefault();
                            cancelDeleteButton.current?.focus();
                            setConfirmDeleteId(null);
                          }}
                        >
                          {confirmingDelete && (
                            <button
                              type="button"
                              onClick={() => handleDelete(pack)}
                              disabled={deletingId === pack.id}
                              className="inline-flex min-h-9 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border-2 border-[#1E1B2E] bg-coral-dark px-3 py-1 text-xs font-extrabold text-white disabled:opacity-60"
                            >
                              {deletingId === pack.id && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>{copy("Confirm")}</span>
                            </button>
                          )}
                          <button
                            key="delete-toggle"
                            ref={confirmingDelete ? cancelDeleteButton : null}
                            type="button"
                            onClick={() => setConfirmDeleteId(confirmingDelete ? null : pack.id)}
                            disabled={deletingId !== null}
                            aria-label={confirmingDelete ? undefined : copy("Delete pack")}
                            className={confirmingDelete
                              ? "min-h-9 cursor-pointer whitespace-nowrap rounded-full border-2 border-[#1E1B2E]/30 bg-white px-3 py-1 text-xs font-bold text-[#645E78] hover:border-[#1E1B2E] hover:text-[#1E1B2E]"
                              : "flex h-8 w-8 items-center justify-center rounded-full border-2 border-[#1E1B2E]/30 text-[#645E78] hover:border-[#EE5253] hover:text-[#EE5253] cursor-pointer disabled:opacity-50"}
                            title={confirmingDelete ? undefined : copy("Delete")}
                          >
                            {confirmingDelete ? copy("Cancel") : <Trash2 className="h-3.5 w-3.5" />}
                          </button>
                        </div>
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
