"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import { Archive, ChevronRight, Clapperboard, Download, Loader2, Play, Square, X } from "lucide-react";
import { STORY_THEMES } from "@/config/themes";
import { useCopy } from "@/i18n/useCopy";
import { groupStories, STORY_LENGTH, type StoryMode } from "@/lib/stories";
import type { ProcessedSticker, SliceOptions } from "@/lib/slicer/sticker-processor";
import { ExportActionError } from "./ExportActionError";

const DOWNLOAD_BUTTON = "sticker-btn flex w-full cursor-pointer items-center justify-center gap-1 px-1 py-2.5 disabled:opacity-50 max-sm:flex-wrap sm:gap-2 sm:px-2";

interface StoryWorkshopProps {
  initialMode?: StoryMode;
  stickerOrder: readonly number[];
  stickers: ProcessedSticker[];
  masterImageUrl: string;
  sliceOptions: SliceOptions;
  slicing: boolean;
  downloadPrefix: string;
  onDownload: (blob: Blob, filename: string) => void;
}

export function StoryWorkshop({
  initialMode, stickerOrder, stickers, masterImageUrl, sliceOptions, slicing, downloadPrefix, onDownload,
}: StoryWorkshopProps) {
  const copy = useCopy();
  const stickerCount = stickerOrder.length;
  const [mode, setMode] = useState(initialMode);
  const [selected, setSelected] = useState(0);
  const [playing, setPlaying] = useState(() =>
    typeof window !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  const [retry, setRetry] = useState(0);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [exportError, setExportError] = useState<{ id: number; message: string } | null>(null);
  const activeArchive = useRef<AbortSignal | null>(null);
  const [progress, setProgress] = useState(0);
  // Group display positions up front so loading the images doesn't move the tools below.
  const storyboard = useMemo(() => mode && groupStories(
    Array.from({ length: stickerCount }, (_, position) => position), mode
  ), [stickerCount, mode]);
  const groups = storyboard?.groups;
  const ready = stickers.length === stickerCount;
  const job = useMemo(() => {
    if (!mode || !groups?.[selected] || !ready || slicing) return null;
    return {
      async render(index: number, signal: AbortSignal) {
        const { renderStoryGif } = await import("@/lib/slicer/story-gif");
        const frames = groups[index].map((position) => stickerOrder[position]);
        return renderStoryGif(masterImageUrl, sliceOptions, mode, frames, signal);
      },
    };
  }, [masterImageUrl, sliceOptions, groups, mode, selected, ready, stickerOrder, slicing]);
  const [preview, setPreview] = useState<{
    job: NonNullable<typeof job>; blob: Blob; url: string; posterUrl: string; signal: AbortSignal;
  } | null>(null);
  const current = preview?.job === job ? preview : null;

  useEffect(() => {
    setPreview(null);
    setPreviewFailed(false);
    setExportError(null);
    setProgress(0);
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    let posterUrl: string | undefined;
    job.render(selected, signal).then(({ blob, poster }) => {
      if (signal.aborted) return;
      url = URL.createObjectURL(blob);
      posterUrl = URL.createObjectURL(poster);
      setPreview({ job, blob, url, posterUrl, signal });
    }).catch(() => {
      if (!signal.aborted) setPreviewFailed(true);
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      if (posterUrl) URL.revokeObjectURL(posterUrl);
    };
  }, [job, selected, retry]);

  function filename(index: number) {
    return `${mode}_${String(index + 1).padStart(2, "0")}.gif`;
  }

  function reportExportError(message: string) {
    setExportError(previous => ({ id: (previous?.id ?? 0) + 1, message }));
  }

  function saveFile(blob: Blob, name: string) {
    try {
      onDownload(blob, name);
      setExportError(null);
    } catch {
      reportExportError(copy("Could not start the download. Please try again."));
    }
  }

  async function downloadAll() {
    // A replacement preview can start a new archive while the old one cancels.
    if (!groups || !current || activeArchive.current === current.signal) return;
    const { signal } = current;
    activeArchive.current = signal;
    setExportError(null);
    try {
      const zip = new JSZip();
      for (const index of groups.keys()) {
        signal.throwIfAborted();
        setProgress(index + 1);
        const { blob } = index === selected ? current : await current.job.render(index, signal);
        zip.file(filename(index), await blob.arrayBuffer());
      }
      const archive = await zip.generateAsync({ type: "blob" });
      if (!signal.aborted) saveFile(archive, `${downloadPrefix}_${mode}.zip`);
    } catch {
      if (!signal.aborted) reportExportError(copy("ZIP export failed. Please try again."));
    } finally {
      if (activeArchive.current === signal) {
        activeArchive.current = null;
        if (!signal.aborted) setProgress(0);
      }
    }
  }

  return (
    <section data-testid="story-workshop" className="sticker-card space-y-4 bg-[#FFFDF7] px-[12px] py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-black">
          <Clapperboard className="h-5 w-5 text-[#E04848]" />
          {copy("Story GIFs")}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {STORY_THEMES.map((theme) => (
            <button
              key={theme.id}
              type="button"
              data-testid={`export-${theme.id}`}
              aria-pressed={mode === theme.storyMode}
              onClick={() => {
                setMode(mode === theme.storyMode ? undefined : theme.storyMode);
                setSelected(0);
              }}
              className={`inline-flex cursor-pointer flex-wrap items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-xs font-extrabold ${
                mode === theme.storyMode ? "border-[#1E1B2E] bg-[#FFF3C4]" : "border-[#1E1B2E]/15 bg-white hover:border-[#1E1B2E]"
              }`}
            >
              <span aria-hidden="true">{theme.emoji}</span>
              {copy(theme.nameEn)}
              <span dir="ltr" className="text-[10px] text-[#645E78]">× {Math.floor(stickerCount / STORY_LENGTH[theme.storyMode])}</span>
            </button>
          ))}
          {mode && (
            <button type="button" aria-label={copy("Close")} onClick={() => setMode(undefined)}
              className="cursor-pointer rounded-full p-2 hover:bg-[#F4EFE6]">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
      {groups && storyboard && (
        <div className="grid grid-cols-1 items-center gap-4 border-t border-[#1E1B2E]/10 pt-4 lg:grid-cols-[minmax(0,1fr)_390px]">
          <div className="@container min-w-0 space-y-3">
            <div className="space-y-1 text-xs font-bold text-[#645E78]">
              <p className="font-black text-[#0F766E]">
                {copy("{value0} stickers + {value1} GIFs · No extra credits", { value0: stickerCount, value1: groups.length })}
              </p>
              <p>
                {copy("Reorder the stickers below to change the story.")}{" "}
                {storyboard.remaining.length > 0 && copy("Sticker #{value0} is static only.", { value0: stickerCount })}
              </p>
            </div>
            {/* The preview takes a separate column on desktop, leaving less room for groups. */}
            <div dir="ltr" className={`grid grid-cols-1 gap-2 ${
              mode === "flip" ? "@min-[9rem]:grid-cols-2 @md:grid-cols-4" : "@2xs:grid-cols-2 @md:grid-cols-3"
            }`}>
              {groups.map((group, index) => (
                <button
                  key={index}
                  type="button"
                  data-testid={`story-group-${index}`}
                  aria-label={copy("Preview story {value0}", { value0: index + 1 })}
                  aria-pressed={index === selected}
                  disabled={!ready || progress > 0}
                  onClick={() => setSelected(index)}
                  className={`flex min-w-0 cursor-pointer items-center justify-center gap-0.5 rounded-xl border-2 p-1 disabled:cursor-wait @md:gap-1 @md:p-1.5 ${
                    index === selected ? "border-[#1E1B2E] bg-[#FFF3C4]" : "border-[#1E1B2E]/10 bg-white hover:border-[#1E1B2E]/50"
                  }`}
                >
                  <span className="text-[10px] font-black text-[#645E78]">{index + 1}</span>
                  {group.map((position, frame) => (
                    <span key={position} className="contents">
                      {frame > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-[#E04848]" />}
                      <span className={`aspect-square w-10 min-w-0 ${ready ? "" : "rounded-lg bg-[#F4EFE6]"}`}>
                        {ready && <img src={stickers[position].dataUrl} alt="" className="h-full w-full object-contain" />}
                      </span>
                    </span>
                  ))}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-4 rounded-2xl bg-[#F4EFE6] p-3 max-sm:px-[8px]">
            <div className="grid aspect-square w-40 max-w-full grid-cols-1 grid-rows-1 place-items-center overflow-hidden rounded-xl bg-white">
              {current ? (
                <img data-testid="story-preview" src={playing ? current.url : current.posterUrl}
                  alt={`${copy("Story GIFs")} ${selected + 1}`} className="h-full w-full object-contain" />
              ) : previewFailed ? (
                <button type="button" className="sticker-btn bg-white px-3 py-2 text-xs font-bold" onClick={() => setRetry(retry + 1)}>
                  {copy("Retry")}
                </button>
              ) : <Loader2 role="status" aria-label={copy("Rendering preview...")} className="h-6 w-6 animate-spin text-[#E04848]" />}
            </div>
            <div className="min-w-0 flex-1 basis-36 space-y-2 text-xs font-black">
              <div dir="ltr" className="flex min-h-7 items-center justify-center gap-1.5 text-center text-[11px] leading-3.5 text-[#645E78]">
                {current && (
                  <button type="button" onClick={() => setPlaying(!playing)}
                    aria-label={playing ? copy("Stop preview") : copy("Play preview")}
                    className="shrink-0 cursor-pointer rounded-full bg-[#1E1B2E] p-2 text-white">
                    {playing ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  </button>
                )}
                <span>GIF {selected + 1} · 240×240{current && <span className="whitespace-nowrap"> · {Math.ceil(current.blob.size / 1024)} KB</span>}</span>
              </div>
              <button type="button" data-testid="download-story" disabled={!current || !!progress}
                onClick={() => current && saveFile(current.blob, `${downloadPrefix}_${filename(selected)}`)}
                className={`${DOWNLOAD_BUTTON} bg-[#FF6B6B]`}>
                <Download className="h-4 w-4 shrink-0" /> {copy("Download GIF")}
              </button>
              <button type="button" data-testid="download-stories" disabled={!current} onClick={downloadAll}
                aria-disabled={progress > 0 || undefined} aria-busy={progress > 0 || undefined}
                className={`${DOWNLOAD_BUTTON} bg-white aria-disabled:opacity-50`}>
                {progress > 0 ? <span role="status">{copy("Packaging ZIP...")} {progress}/{groups.length}</span> : (
                  <><Archive className="h-4 w-4 shrink-0" /> {copy("All GIFs (ZIP)")}</>
                )}
              </button>
              {previewFailed && <p role="alert" className="text-[#B53838]">{copy("Could not create the GIF. Check your stickers and try again.")}</p>}
              {exportError && <ExportActionError key={exportError.id} message={exportError.message} />}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
