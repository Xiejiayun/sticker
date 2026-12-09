import JSZip from "jszip";
import { textDirection } from "./text-direction";
import type { GridSize } from "@/db/schema";
import { getGridCellRect } from "./grid";
import { hasTransparentBackgroundBorder, recoverCoverage, sampleBorder, sampleNeutralPaper, type MatteMode } from './matte';
import { normalizeStickerOrder } from "./order";

export interface CaptionOverlayOptions {
  enabled: boolean;
  style: "bold-pop" | "bubble" | "neon-dark";
  position: "bottom" | "top";
  fontId?: string;
  fontFamily?: string;
  fontWeight?: number;
  fontItalic?: boolean;
  captions: string[];
}

export interface CellAdjustment {
  offsetX?: number; // -0.25 .. 0.25 (fraction of cell width)
  offsetY?: number; // -0.25 .. 0.25 (fraction of cell height)
  zoom?: number;    // 0.75 .. 1.5
  removeBackground?: boolean;
  tolerance?: number;
  whiteBorderPx?: number;
}

export interface SliceOptions {
  matteMode?: MatteMode;
  protectPaleColors?: boolean;
  pixelEdges?: boolean;
  gridSize: GridSize;
  removeBackground: boolean;
  tolerance: number; // 0 - 80
  whiteBorderPx: number; // 0 - 24 (in 512px normalized space)
  smartSeam?: boolean;
  autoCenter?: boolean;
  captionOverlay?: CaptionOverlayOptions;
  cellAdjustments?: Record<number, CellAdjustment>;
}

export type ExportPreset =
  | "original"
  | "wechat"
  | "telegram"
  | "whatsapp"
  | "line"
  | "kakaotalk"
  | "imessage"
  | "discord"
  | "discord-sticker"
  | "slack";

export interface ExportPresetDimensions {
  width: number | null;
  height: number | null;
  ext: "png" | "webp";
}

export function getExportPresetDimensions(preset: ExportPreset): ExportPresetDimensions {
  switch (preset) {
    case "wechat":
      return { width: 240, height: 240, ext: "png" };
    case "telegram":
      return { width: 512, height: 512, ext: "png" };
    case "whatsapp":
      return { width: 512, height: 512, ext: "webp" };
    case "line":
      return { width: 370, height: 320, ext: "png" };
    case "kakaotalk":
      return { width: 360, height: 360, ext: "png" };
    case "imessage":
      return { width: 408, height: 408, ext: "png" };
    case "discord":
      return { width: 128, height: 128, ext: "png" };
    case "discord-sticker":
      return { width: 320, height: 320, ext: "png" };
    case "slack":
      return { width: 128, height: 128, ext: "png" };
    case "original":
    default:
      return { width: null, height: null, ext: "png" };
  }
}

export interface ProcessedSticker {
  index: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface SmoothDistCacheEntry {
  width: number;
  height: number;
  smoothDist: Float32Array;
}

interface CutoutCacheEntry {
  canvas: HTMLCanvasElement;
  bounds: BoundingBox | null;
  cropOriginX?: number;
  cropOriginY?: number;
  nativeW: number;
  nativeH: number;
  smoothDistCache?: Map<string, SmoothDistCacheEntry>;
}

export interface CutoutCacheStats {
  hits: number;
  misses: number;
  evictions: number;
  size: number;
}

const MAX_CUTOUT_CACHE_PER_IMAGE = 32;
let cutoutCacheByImage = new WeakMap<HTMLImageElement, Map<string, CutoutCacheEntry>>();
let baseCutoutCacheByImage = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>();
let cutoutCacheHits = 0;
let cutoutCacheMisses = 0;
let cutoutCacheEvictions = 0;
let cutoutCacheTotalEntries = 0;
let smoothDistComputations = 0;
let smoothDistCacheHits = 0;

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

export function getCutoutCacheStats(): CutoutCacheStats {
  return {
    hits: cutoutCacheHits,
    misses: cutoutCacheMisses,
    evictions: cutoutCacheEvictions,
    size: cutoutCacheTotalEntries,
  };
}

export function getSmoothDistCacheStats(): { computations: number; hits: number } {
  return {
    computations: smoothDistComputations,
    hits: smoothDistCacheHits,
  };
}

export function resetCutoutCache(img?: HTMLImageElement): void {
  if (img) {
    const map = cutoutCacheByImage.get(img);
    if (map) {
      for (const entry of map.values()) {
        releaseCanvas(entry.canvas);
        entry.smoothDistCache?.clear();
      }
      cutoutCacheTotalEntries = Math.max(0, cutoutCacheTotalEntries - map.size);
      map.clear();
      cutoutCacheByImage.delete(img);
    }
    const baseMap = baseCutoutCacheByImage.get(img);
    if (baseMap) {
      for (const canvas of baseMap.values()) {
        releaseCanvas(canvas);
      }
      baseMap.clear();
      baseCutoutCacheByImage.delete(img);
    }
    return;
  }
  cutoutCacheByImage = new WeakMap<HTMLImageElement, Map<string, CutoutCacheEntry>>();
  baseCutoutCacheByImage = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>();
  cutoutCacheHits = 0;
  cutoutCacheMisses = 0;
  cutoutCacheEvictions = 0;
  cutoutCacheTotalEntries = 0;
  smoothDistComputations = 0;
  smoothDistCacheHits = 0;
}

function getBaseCutoutCacheKey(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SliceOptions,
  cellIndex: number,
  cellTolerance: number
): string {
  const imageId = img.currentSrc || img.src || `${img.naturalWidth}x${img.naturalHeight}`;
  const matteMode = options.matteMode ?? "classic";
  const protectPaleColors = Boolean(options.protectPaleColors);
  const pixelEdges = Boolean(options.pixelEdges);
  return [
    imageId,
    options.gridSize,
    cellIndex,
    Math.round(sx),
    Math.round(sy),
    Math.round(sw),
    Math.round(sh),
    matteMode,
    protectPaleColors ? 1 : 0,
    pixelEdges ? 1 : 0,
    cellTolerance,
  ].join("|");
}

function getOrCreateBaseCoverageCutout(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SliceOptions,
  cellIndex: number,
  cellTolerance: number
): HTMLCanvasElement {
  const key = getBaseCutoutCacheKey(img, sx, sy, sw, sh, options, cellIndex, cellTolerance);
  let map = baseCutoutCacheByImage.get(img);
  if (map) {
    const hit = map.get(key);
    if (hit) {
      map.delete(key);
      map.set(key, hit);
      return hit;
    }
  } else {
    map = new Map<string, HTMLCanvasElement>();
    baseCutoutCacheByImage.set(img, map);
  }

  const nativeW = Math.max(1, Math.round(sw));
  const nativeH = Math.max(1, Math.round(sh));
  const source = document.createElement("canvas");
  source.width = nativeW;
  source.height = nativeH;
  const ctx = source.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = !options.pixelEdges;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, Math.round(sx), Math.round(sy), nativeW, nativeH, 0, 0, nativeW, nativeH);
  removeSolidBackgroundOnCanvas(
    source,
    cellTolerance,
    "coverage",
    sheetBackground(img),
    Boolean(options.protectPaleColors)
  );

  while (map.size >= MAX_CUTOUT_CACHE_PER_IMAGE) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = map.get(oldestKey);
    if (evicted) releaseCanvas(evicted);
    map.delete(oldestKey);
  }
  map.set(key, source);
  return source;
}

function getCutoutCacheKey(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SliceOptions,
  cellIndex: number,
  cellRemoveBg: boolean,
  cellTolerance: number,
  zoom: number,
  offsetX: number,
  offsetY: number
): string {
  const imageId = img.currentSrc || img.src || `${img.naturalWidth}x${img.naturalHeight}`;
  const matteMode = options.matteMode ?? "classic";
  const protectPaleColors = Boolean(options.protectPaleColors);
  const pixelEdges = Boolean(options.pixelEdges);
  return [
    imageId,
    options.gridSize,
    cellIndex,
    Math.round(sx),
    Math.round(sy),
    Math.round(sw),
    Math.round(sh),
    cellRemoveBg ? 1 : 0,
    matteMode,
    protectPaleColors ? 1 : 0,
    pixelEdges ? 1 : 0,
    cellTolerance,
    zoom,
    offsetX,
    offsetY,
  ].join("|");
}

function getCachedCutout(img: HTMLImageElement, key: string): CutoutCacheEntry | null {
  const map = cutoutCacheByImage.get(img);
  if (!map) return null;
  const hit = map.get(key);
  if (!hit) return null;
  // Refresh LRU order
  map.delete(key);
  map.set(key, hit);
  cutoutCacheHits++;
  return hit;
}

function setCachedCutout(img: HTMLImageElement, key: string, entry: CutoutCacheEntry): void {
  let map = cutoutCacheByImage.get(img);
  if (!map) {
    map = new Map<string, CutoutCacheEntry>();
    cutoutCacheByImage.set(img, map);
  }
  const existing = map.get(key);
  if (existing) {
    releaseCanvas(existing.canvas);
    existing.smoothDistCache?.clear();
    map.delete(key);
    cutoutCacheTotalEntries = Math.max(0, cutoutCacheTotalEntries - 1);
  }
  while (map.size >= MAX_CUTOUT_CACHE_PER_IMAGE) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = map.get(oldestKey);
    if (evicted) {
      releaseCanvas(evicted.canvas);
      evicted.smoothDistCache?.clear();
    }
    map.delete(oldestKey);
    cutoutCacheEvictions++;
    cutoutCacheTotalEntries = Math.max(0, cutoutCacheTotalEntries - 1);
  }
  map.set(key, entry);
  cutoutCacheTotalEntries++;
}

interface PreviewUrlCacheEntry {
  url: string;
  width: number;
  height: number;
}

const MAX_PREVIEW_URL_CACHE_PER_IMAGE = 32;
let previewUrlCacheByImage = new WeakMap<HTMLImageElement, Map<string, PreviewUrlCacheEntry>>();
const trackedPreviewImages = new Set<HTMLImageElement>();
const previewUrlRefCount = new Map<string, number>();

export function revokePreviewUrl(url: string | null | undefined): void {
  if (!url || !url.startsWith("blob:")) return;
  const remaining = previewUrlRefCount.get(url);
  if (remaining !== undefined) {
    if (remaining > 1) {
      previewUrlRefCount.set(url, remaining - 1);
      return;
    }
    previewUrlRefCount.delete(url);
  }
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors on already-revoked or synthetic URLs
    }
  }
}

export function revokeStickerPreviews(stickers: ReadonlyArray<{ dataUrl: string }>): void {
  for (const sticker of stickers) {
    revokePreviewUrl(sticker.dataUrl);
  }
}

function retainPreviewUrl(url: string): void {
  if (!url.startsWith("blob:")) return;
  previewUrlRefCount.set(url, (previewUrlRefCount.get(url) ?? 0) + 1);
}

function getPreviewUrlCacheKey(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SliceOptions,
  cellIndex: number
): string {
  const adj = options.cellAdjustments?.[cellIndex];
  const cellRemoveBg = adj?.removeBackground ?? options.removeBackground;
  const cellTolerance = adj?.tolerance ?? options.tolerance;
  const cellWhiteBorderPx = adj?.whiteBorderPx ?? options.whiteBorderPx;
  const zoom = Math.max(0.75, Math.min(1.5, adj?.zoom ?? 1));
  const offsetX = Math.max(-0.25, Math.min(0.25, adj?.offsetX ?? 0));
  const offsetY = Math.max(-0.25, Math.min(0.25, adj?.offsetY ?? 0));
  const overlay = options.captionOverlay?.enabled ? options.captionOverlay : null;
  const caption = overlay ? (overlay.captions[cellIndex] ?? "").trim() : "";
  return [
    getCutoutCacheKey(
      img,
      sx,
      sy,
      sw,
      sh,
      options,
      cellIndex,
      cellRemoveBg,
      cellTolerance,
      zoom,
      offsetX,
      offsetY
    ),
    Boolean(options.autoCenter) ? 1 : 0,
    cellWhiteBorderPx,
    overlay ? `${overlay.style}:${overlay.position}:${overlay.fontId ?? ""}:${caption}` : "",
  ].join("||");
}

function getCachedPreviewUrl(img: HTMLImageElement, key: string): PreviewUrlCacheEntry | null {
  const map = previewUrlCacheByImage.get(img);
  if (!map) return null;
  const hit = map.get(key);
  if (!hit) return null;
  // Refresh LRU order
  map.delete(key);
  map.set(key, hit);
  return hit;
}

function setCachedPreviewUrl(img: HTMLImageElement, key: string, entry: PreviewUrlCacheEntry): void {
  let map = previewUrlCacheByImage.get(img);
  if (!map) {
    map = new Map<string, PreviewUrlCacheEntry>();
    previewUrlCacheByImage.set(img, map);
  }
  const existing = map.get(key);
  if (existing) {
    map.delete(key);
    revokePreviewUrl(existing.url);
  }
  while (map.size >= MAX_PREVIEW_URL_CACHE_PER_IMAGE) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = map.get(oldestKey);
    map.delete(oldestKey);
    if (evicted) revokePreviewUrl(evicted.url);
  }
  retainPreviewUrl(entry.url);
  map.set(key, entry);
  trackedPreviewImages.add(img);
}

export function resetPreviewUrlCache(img?: HTMLImageElement): void {
  if (img) {
    const map = previewUrlCacheByImage.get(img);
    if (map) {
      for (const entry of map.values()) {
        revokePreviewUrl(entry.url);
      }
      map.clear();
      previewUrlCacheByImage.delete(img);
    }
    trackedPreviewImages.delete(img);
    return;
  }
  for (const tracked of Array.from(trackedPreviewImages)) {
    const map = previewUrlCacheByImage.get(tracked);
    if (map) {
      for (const entry of map.values()) {
        revokePreviewUrl(entry.url);
      }
      map.clear();
    }
  }
  trackedPreviewImages.clear();
  previewUrlCacheByImage = new WeakMap<HTMLImageElement, Map<string, PreviewUrlCacheEntry>>();
}

export async function canvasToPreviewUrl(
  canvas: HTMLCanvasElement,
  mimeType: "image/webp" | "image/png" | "image/jpeg" = "image/webp",
  quality = 0.9
): Promise<string> {
  const canUseObjectUrl =
    typeof canvas.toBlob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function";

  if (canUseObjectUrl) {
    const encoded = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), mimeType, quality);
      } catch {
        resolve(null);
      }
    });
    if (encoded && encoded.size > 0) {
      return URL.createObjectURL(encoded);
    }
    if (mimeType !== "image/png") {
      const pngFallback = await new Promise<Blob | null>((resolve) => {
        try {
          canvas.toBlob((b) => resolve(b), "image/png");
        } catch {
          resolve(null);
        }
      });
      if (pngFallback && pngFallback.size > 0) {
        return URL.createObjectURL(pngFallback);
      }
    }
  }

  return canvas.toDataURL(mimeType === "image/jpeg" ? "image/jpeg" : "image/png", quality);
}

const MAX_IMAGE_CACHE = 5;
const imageCache = new Map<string, Promise<HTMLImageElement>>();

function evictCachedImage(promise: Promise<HTMLImageElement> | undefined): void {
  if (!promise) return;
  promise
    .then((evictedImg) => {
      resetPreviewUrlCache(evictedImg);
      resetCutoutCache(evictedImg);
    })
    .catch(() => {
      // Ignore images that failed to load
    });
}

export function clearImageCache(): void {
  for (const promise of imageCache.values()) {
    evictCachedImage(promise);
  }
  imageCache.clear();
}

export function loadStickerImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached) {
    imageCache.delete(src);
    imageCache.set(src, cached);
    return cached;
  }

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to load image"));
    img.src = src;
  }).catch((err) => {
    imageCache.delete(src);
    throw err;
  });

  if (imageCache.size >= MAX_IMAGE_CACHE) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evictedPromise = imageCache.get(oldestKey);
      imageCache.delete(oldestKey);
      evictCachedImage(evictedPromise);
    }
  }
  imageCache.set(src, promise);
  return promise;
}

function estimateBackgroundColor(
  data: Uint8ClampedArray,
  w: number,
  h: number
): [number, number, number] {
  const samples = [
    0,
    (w - 1) * 4,
    (h - 1) * w * 4,
    ((h - 1) * w + (w - 1)) * 4,
    Math.floor(w / 2) * 4,
    ((h - 1) * w + Math.floor(w / 2)) * 4,
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (const offset of samples) {
    if (data[offset + 3] < 200) continue;
    r += data[offset];
    g += data[offset + 1];
    b += data[offset + 2];
    count++;
  }
  if (count === 0) return [255, 255, 255];
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

function hasImageNativeAlpha(imageData: ImageData): boolean {
  return hasTransparentBackgroundBorder(imageData);
}

/**
 * Edge-connected BFS flood fill to remove solid outer background while preserving
 * interior white highlights (eyes, teeth, reflections) and decontaminating feather edges.
 */
function floodFillRemoveBackground(imageData: ImageData, tolerance: number, protectPaleColors = false): void {
  if (hasImageNativeAlpha(imageData)) return;
  const { width: w, height: h, data } = imageData;
  const paper = protectPaleColors ? sampleNeutralPaper(imageData) : null;
  const [bgR, bgG, bgB] = paper?.color ?? sampleBorder(imageData) ?? estimateBackgroundColor(data, w, h);
  // Keep the fill wide enough for measured paper noise, but not wide enough to erase a pale neutral object.
  const paperLimit = paper ? Math.min(tolerance, Math.max(tolerance / 4, paper.noise + 2)) : tolerance;
  const brightnessWeight = paperLimit > 0 ? (tolerance / paperLimit) ** 2 : 1;
  const tolSq = tolerance * tolerance * 3;
  const softTolSq = (tolerance + 16) * (tolerance + 16) * 3;

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const colorDistSq = (pixelIdx: number) => {
    const o = pixelIdx * 4;
    if (data[o + 3] < 20) return 0;
    const dr = data[o] - bgR;
    const dg = data[o + 1] - bgG;
    const db = data[o + 2] - bgB;
    const distance = dr * dr + dg * dg + db * db;
    if (!paper) return distance;
    // On neutral paper, a change in hue is stronger evidence of material than an equally small change in brightness.
    const tint = 3 * (Math.max(dr, dg, db) - Math.min(dr, dg, db));
    return Math.max(distance * brightnessWeight, 3 * tint * tint);
  };

  const enqueueIfBg = (x: number, y: number) => {
    const idx = y * w + x;
    if (visited[idx]) return;
    if (colorDistSq(idx) <= tolSq) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    enqueueIfBg(x, 0);
    enqueueIfBg(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    enqueueIfBg(0, y);
    enqueueIfBg(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const o = idx * 4;
    data[o] = 0;
    data[o + 1] = 0;
    data[o + 2] = 0;
    data[o + 3] = 0;

    const x = idx % w;
    const y = (idx - x) / w;

    if (x > 0) enqueueIfBg(x - 1, y);
    if (x < w - 1) enqueueIfBg(x + 1, y);
    if (y > 0) enqueueIfBg(x, y - 1);
    if (y < h - 1) enqueueIfBg(x, y + 1);
  }

  // Crisp 1px anti-aliasing feather + background color decontamination on boundary pixels
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (visited[idx]) continue;
      const touchesBg =
        visited[idx - 1] || visited[idx + 1] || visited[idx - w] || visited[idx + w];
      if (!touchesBg) continue;

      const distSq = colorDistSq(idx);
      if (distSq <= softTolSq) {
        const ratio = Math.max(0, Math.min(1, (distSq - tolSq) / Math.max(1, softTolSq - tolSq)));
        const o = idx * 4;
        const nextAlpha = Math.round(data[o + 3] * ratio);
        data[o + 3] = nextAlpha;

        if (nextAlpha > 10 && ratio > 0.08 && ratio < 0.96) {
          const inv = 1 - ratio;
          const denom = Math.max(0.28, ratio);
          data[o] = Math.max(0, Math.min(255, Math.round((data[o] - bgR * inv) / denom)));
          data[o + 1] = Math.max(0, Math.min(255, Math.round((data[o + 1] - bgG * inv) / denom)));
          data[o + 2] = Math.max(0, Math.min(255, Math.round((data[o + 2] - bgB * inv) / denom)));
        }
      }
    }
  }
}

/**
 * Convenience helper for cutting out solid outer background on any standalone canvas.
 */
const sheetColors = new WeakMap<HTMLImageElement, ReturnType<typeof sampleBorder>>();
const sheetNativeAlpha = new WeakMap<HTMLImageElement, boolean>();
function inspectSheetSurface(image: HTMLImageElement): void {
  if (sheetColors.has(image) && sheetNativeAlpha.has(image)) return;
  const surface = document.createElement('canvas');
  surface.width = surface.height = 96;
  const ctx = surface.getContext('2d')!;
  ctx.drawImage(image, 0, 0, 96, 96);
  const imgData = ctx.getImageData(0, 0, 96, 96);
  sheetColors.set(image, sampleBorder(imgData));
  sheetNativeAlpha.set(image, hasImageNativeAlpha(imgData));
  surface.width = surface.height = 0;
}
export function sheetBackground(image: HTMLImageElement) {
  inspectSheetSurface(image);
  return sheetColors.get(image);
}
export function sheetHasNativeAlpha(image: HTMLImageElement): boolean {
  inspectSheetSurface(image);
  return Boolean(sheetNativeAlpha.get(image));
}

export function removeSolidBackgroundOnCanvas(
  canvas: HTMLCanvasElement,
  tolerance = 32,
  mode: MatteMode = 'classic',
  background?: ReturnType<typeof sampleBorder>,
  protectPaleColors = false
): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (mode === 'coverage') {
    const status = recoverCoverage(imgData, tolerance, background, protectPaleColors);
    if (status === 'uncertain-background' && tolerance > 0) {
      floodFillRemoveBackground(imgData, tolerance, protectPaleColors);
    }
  } else {
    floodFillRemoveBackground(imgData, tolerance, protectPaleColors);
  }
  ctx.putImageData(imgData, 0, 0);
}

export function findAlphaBounds(
  imageData: ImageData, threshold = 128
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const { width: w, height: h, data } = imageData;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] >= threshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { minX, minY, maxX, maxY };
}

function findNonBgBounds(
  imageData: ImageData,
  tolerance: number
): BoundingBox | null {
  const { width: w, height: h, data } = imageData;
  const [bgR, bgG, bgB] = estimateBackgroundColor(data, w, h);
  const tolSq = Math.max(18, tolerance) ** 2 * 3;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  const isForeground = (x: number, y: number): boolean => {
    const o = (y * w + x) * 4;
    if (data[o + 3] < 128) return false;
    const dr = data[o] - bgR;
    const dg = data[o + 1] - bgG;
    const db = data[o + 2] - bgB;
    return dr * dr + dg * dg + db * db > tolSq;
  };

  if (w > 256 && h > 256) {
    // Fast coarse scan (stride 2 -> 4x fewer pixels) followed by exact boundary refinement
    const step = 2;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        if (isForeground(x, y)) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      // Refine top strip [max(0, minY - step + 1) .. minY - 1]
      for (let y = Math.max(0, minY - step + 1); y < minY; y++) {
        for (let x = 0; x < w; x++) {
          if (isForeground(x, y)) {
            minY = y;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            break;
          }
        }
      }
      // Refine bottom strip [maxY + 1 .. min(h - 1, maxY + step - 1)]
      for (let y = Math.min(h - 1, maxY + step - 1); y > maxY; y--) {
        for (let x = 0; x < w; x++) {
          if (isForeground(x, y)) {
            maxY = y;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            break;
          }
        }
      }
      // Refine left strip [max(0, minX - step + 1) .. minX - 1]
      for (let x = Math.max(0, minX - step + 1); x < minX; x++) {
        for (let y = minY; y <= maxY; y++) {
          if (isForeground(x, y)) {
            minX = x;
            break;
          }
        }
      }
      // Refine right strip [maxX + 1 .. min(w - 1, maxX + step - 1)]
      for (let x = Math.min(w - 1, maxX + step - 1); x > maxX; x--) {
        for (let y = minY; y <= maxY; y++) {
          if (isForeground(x, y)) {
            maxX = x;
            break;
          }
        }
      }
      return { minX, minY, maxX, maxY };
    }
    // Coarse scan found nothing (e.g. 1px detail strictly on odd coords); fall through to exact scan
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (isForeground(x, y)) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { minX, minY, maxX, maxY };
}

interface SeamBounds {
  xBounds: number[];
  yBounds: number[];
}

const seamCache = new WeakMap<HTMLImageElement, Partial<Record<GridSize, SeamBounds>>>();

export function computeSmartGridSeams(img: HTMLImageElement, gridSize: GridSize): SeamBounds {
  const existing = seamCache.get(img)?.[gridSize];
  if (existing) return existing;

  const dims = gridSize === "4x4" ? 4 : 3;
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const xBounds = Array.from({ length: dims + 1 }, (_, i) => Math.floor((i * w) / dims));
  const yBounds = Array.from({ length: dims + 1 }, (_, i) => Math.floor((i * h) / dims));

  const maxSide = 512;
  const aw = Math.min(maxSide, w);
  const ah = Math.min(maxSide, h);
  if (aw < dims * 4 || ah < dims * 4) {
    return { xBounds, yBounds };
  }

  const probe = document.createElement("canvas");
  probe.width = aw;
  probe.height = ah;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { xBounds, yBounds };
  ctx.drawImage(img, 0, 0, aw, ah);
  const { data } = ctx.getImageData(0, 0, aw, ah);
  const [bgR, bgG, bgB] = estimateBackgroundColor(data, aw, ah);

  // Compute optimal vertical interior cuts within +/- 5% of nominal grid line
  const xWindow = Math.max(2, Math.round(aw * 0.05));
  for (let c = 1; c < dims; c++) {
    const nominalAx = Math.round((c * aw) / dims);
    let bestAx = nominalAx;
    let bestScore = Infinity;
    const minAx = Math.max(1, nominalAx - xWindow);
    const maxAx = Math.min(aw - 2, nominalAx + xWindow);

    for (let ax = minAx; ax <= maxAx; ax++) {
      let energy = 0;
      for (let ay = 0; ay < ah; ay++) {
        const o = (ay * aw + ax) * 4;
        if (data[o + 3] < 40) continue;
        const dist = Math.abs(data[o] - bgR) + Math.abs(data[o + 1] - bgG) + Math.abs(data[o + 2] - bgB);
        if (dist > 36) energy += dist;
      }
      // Subtle center bias so uniform white margins keep exact nominal split
      const score = energy + Math.abs(ax - nominalAx) * 1.5;
      if (score < bestScore) {
        bestScore = score;
        bestAx = ax;
      }
    }
    xBounds[c] = Math.round((bestAx / aw) * w);
  }

  // Compute optimal horizontal interior cuts within +/- 5% of nominal grid line
  const yWindow = Math.max(2, Math.round(ah * 0.05));
  for (let r = 1; r < dims; r++) {
    const nominalAy = Math.round((r * ah) / dims);
    let bestAy = nominalAy;
    let bestScore = Infinity;
    const minAy = Math.max(1, nominalAy - yWindow);
    const maxAy = Math.min(ah - 2, nominalAy + yWindow);

    for (let ay = minAy; ay <= maxAy; ay++) {
      let energy = 0;
      for (let ax = 0; ax < aw; ax++) {
        const o = (ay * aw + ax) * 4;
        if (data[o + 3] < 40) continue;
        const dist = Math.abs(data[o] - bgR) + Math.abs(data[o + 1] - bgG) + Math.abs(data[o + 2] - bgB);
        if (dist > 36) energy += dist;
      }
      const score = energy + Math.abs(ay - nominalAy) * 1.5;
      if (score < bestScore) {
        bestScore = score;
        bestAy = ay;
      }
    }
    yBounds[r] = Math.round((bestAy / ah) * h);
  }

  probe.width = 0;
  probe.height = 0;

  const entry = seamCache.get(img) ?? {};
  entry[gridSize] = { xBounds, yBounds };
  seamCache.set(img, entry);
  return { xBounds, yBounds };
}

function resolveCellRect(img: HTMLImageElement, options: SliceOptions, cellIndex: number) {
  if (!options.smartSeam) {
    return getGridCellRect(img.naturalWidth, img.naturalHeight, options.gridSize, cellIndex);
  }
  const dims = options.gridSize === "4x4" ? 4 : 3;
  const col = cellIndex % dims;
  const row = Math.floor(cellIndex / dims);
  const { xBounds, yBounds } = computeSmartGridSeams(img, options.gridSize);
  return {
    x: xBounds[col],
    y: yBounds[row],
    width: Math.max(1, xBounds[col + 1] - xBounds[col]),
    height: Math.max(1, yBounds[row + 1] - yBounds[row]),
  };
}

/**
 * 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, O(n)).
 */
function edt1d(f: Float32Array, n: number, d: Float32Array, v: Int32Array, z: Float32Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;

  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const diff = q - v[k];
    d[q] = diff * diff + f[v[k]];
  }
}

/**
 * 2D exact Euclidean distance transform from binary foreground mask (1 = fg, 0 = bg).
 */
function computeDistanceField(fgMask: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12;
  const grid = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    grid[i] = fgMask[i] ? 0 : INF;
  }

  const maxDim = Math.max(w, h);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) f[x] = grid[rowOff + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[rowOff + x] = Math.sqrt(d[x]);
  }

  return grid;
}

function computeSmoothDistanceFieldForAlpha(
  sData: Uint8ClampedArray,
  w: number,
  h: number
): Float32Array {
  smoothDistComputations++;
  const rawMask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    rawMask[i] = sData[i * 4 + 3] >= 128 ? 1 : 0;
  }

  const cleanMask = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = rowOff + x;
      if (!rawMask[idx]) continue;
      const neighbors =
        rawMask[idx - 1] +
        rawMask[idx + 1] +
        rawMask[idx - w] +
        rawMask[idx + w] +
        rawMask[idx - w - 1] +
        rawMask[idx - w + 1] +
        rawMask[idx + w - 1] +
        rawMask[idx + w + 1];
      if (neighbors >= 2) cleanMask[idx] = 1;
    }
  }

  const dist = computeDistanceField(cleanMask, w, h);
  // One separable 3x3 tent pass softens binary pixel-grid staircase kinks in the distance field.
  const horiz = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < w - 1 ? x + 1 : w - 1;
      horiz[rowOff + x] = 0.25 * dist[rowOff + xm] + 0.5 * dist[rowOff + x] + 0.25 * dist[rowOff + xp];
    }
  }
  const smoothDist = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    const rowOff = y * w;
    const rowM = ym * w;
    const rowP = yp * w;
    for (let x = 0; x < w; x++) {
      smoothDist[rowOff + x] = 0.25 * horiz[rowM + x] + 0.5 * horiz[rowOff + x] + 0.25 * horiz[rowP + x];
    }
  }
  return smoothDist;
}

/**
 * Renders a silky-smooth, anti-aliased die-cut white border underneath a transparent sticker
 * using an exact 2D Euclidean Distance Field (zero stair-steps, zero fuzzy gray halo).
 * Optionally accepts a cached `smoothDist` field to make `whiteBorderPx` slider drags instant (<2ms).
 */
export function applyDieCutWhiteBorder(
  sourceCanvas: HTMLCanvasElement,
  borderRadius: number,
  cachedSmoothDist?: Float32Array
): HTMLCanvasElement {
  if (borderRadius <= 0) return sourceCanvas;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;

  let smoothDist: Float32Array;
  if (cachedSmoothDist && cachedSmoothDist.length === w * h) {
    smoothDist = cachedSmoothDist;
    smoothDistCacheHits++;
  } else {
    const srcCtx = sourceCanvas.getContext("2d", { willReadFrequently: true })!;
    const srcImg = srcCtx.getImageData(0, 0, w, h);
    smoothDist = computeSmoothDistanceFieldForAlpha(srcImg.data, w, h);
  }

  const borderCanvas = document.createElement("canvas");
  borderCanvas.width = w;
  borderCanvas.height = h;
  const borderCtx = borderCanvas.getContext("2d")!;
  const borderImg = borderCtx.createImageData(w, h);
  const bData = borderImg.data;

  const innerEdge = borderRadius - 0.85;
  const outerEdge = borderRadius + 0.85;
  const span = outerEdge - innerEdge;

  for (let i = 0; i < w * h; i++) {
    const d = smoothDist[i];
    if (d <= outerEdge) {
      const o = i * 4;
      bData[o] = 255;
      bData[o + 1] = 255;
      bData[o + 2] = 255;
      if (d <= innerEdge) {
        bData[o + 3] = 255;
      } else {
        const t = (outerEdge - d) / span;
        bData[o + 3] = Math.round(t * t * (3 - 2 * t) * 255);
      }
    }
  }
  borderCtx.putImageData(borderImg, 0, 0);
  borderCtx.drawImage(sourceCanvas, 0, 0);
  return borderCanvas;
}

/**
 * Renders a white border onto an output canvas by reusing a cached `smoothDist` computed on
 * the cutout at a canonical `(dx, dy, dw, dh)` or directly in cutout space scaled by `scale`.
 */
function applyCachedCutoutWhiteBorder(
  cutout: CutoutCacheEntry,
  sourceCanvas: HTMLCanvasElement,
  borderRadius: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  srcW: number,
  srcH: number
): HTMLCanvasElement {
  if (borderRadius <= 0) return sourceCanvas;
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;

  // Build or reuse the cutout-space smoothDist ONCE per cutout alpha mask so dragging
  // `whiteBorderPx` across ANY radius/output size never recomputes the O(W*H) EDT!
  // We pad the cutout by a fixed margin in cutout space so distances up to max border (24/512)
  // are exact without boundary clipping, and sample/scale into output space in a single O(N) pass.
  const cw = cutout.canvas.width;
  const ch = cutout.canvas.height;
  const cacheKey = `${cw}x${ch}`;
  if (!cutout.smoothDistCache) {
    cutout.smoothDistCache = new Map<string, SmoothDistCacheEntry>();
  }

  // Only use the cutout-space distance field when the draw scale is reasonably uniform and
  // the border radius fits comfortably within the padded cutout distance margin.
  // Scale factor is at most 1 (since processSingleCell uses Math.min(1, availW / bw, availH / bh)),
  // and max whiteBorderPx is 24/512 (~4.7% of output side). Because availW = outW * (0.9 - 2*border/outW),
  // borderRadius / scaleX <= Math.ceil(Math.max(cw, ch) * 0.08) + 16 whenever cw/ch fit at scale <= 1.
  const scaleX = dw / Math.max(1, srcW);
  const scaleY = dh / Math.max(1, srcH);
  const uniformScale = Math.abs(scaleX - scaleY) < 0.02 && scaleX > 0;
  const padInCutout = Math.ceil(Math.max(cw, ch) * 0.1) + 16;
  const maxBorderInCutout = borderRadius / Math.max(0.01, scaleX) + 2;

  if (uniformScale && maxBorderInCutout <= padInCutout && srcW === cw && srcH === ch) {
    let cached = cutout.smoothDistCache.get(cacheKey);
    if (!cached) {
      const paddedW = cw + padInCutout * 2;
      const paddedH = ch + padInCutout * 2;
      const padCanvas = document.createElement("canvas");
      padCanvas.width = paddedW;
      padCanvas.height = paddedH;
      const padCtx = padCanvas.getContext("2d", { willReadFrequently: true })!;
      padCtx.drawImage(cutout.canvas, padInCutout, padInCutout);
      const padImg = padCtx.getImageData(0, 0, paddedW, paddedH);
      releaseCanvas(padCanvas);
      const smoothDist = computeSmoothDistanceFieldForAlpha(padImg.data, paddedW, paddedH);
      cached = { width: paddedW, height: paddedH, smoothDist };
      cutout.smoothDistCache.set(cacheKey, cached);
    } else {
      smoothDistCacheHits++;
    }

    const paddedW = cached.width;
    const paddedH = cached.height;
    const distField = cached.smoothDist;
    const invScale = 1 / scaleX;

    const borderCanvas = document.createElement("canvas");
    borderCanvas.width = w;
    borderCanvas.height = h;
    const borderCtx = borderCanvas.getContext("2d")!;
    const borderImg = borderCtx.createImageData(w, h);
    const bData = borderImg.data;

    const innerEdge = borderRadius - 0.85;
    const outerEdge = borderRadius + 0.85;
    const span = outerEdge - innerEdge;

    for (let y = 0; y < h; y++) {
      const cy = (y + 0.5 - dy) * invScale + padInCutout - 0.5;
      if (cy < 0 || cy > paddedH - 1) continue;
      const y0 = cy | 0;
      const y1 = y0 < paddedH - 1 ? y0 + 1 : y0;
      const fy = cy - y0;
      const fy1 = 1 - fy;
      const row0 = y0 * paddedW;
      const row1 = y1 * paddedW;
      const dstRow = y * w;

      for (let x = 0; x < w; x++) {
        const cx = (x + 0.5 - dx) * invScale + padInCutout - 0.5;
        if (cx < 0 || cx > paddedW - 1) continue;
        const x0 = cx | 0;
        const x1 = x0 < paddedW - 1 ? x0 + 1 : x0;
        const fx = cx - x0;
        const fx1 = 1 - fx;

        const dCutout =
          (distField[row0 + x0] * fx1 + distField[row0 + x1] * fx) * fy1 +
          (distField[row1 + x0] * fx1 + distField[row1 + x1] * fx) * fy;
        const d = dCutout * scaleX;
        if (d <= outerEdge) {
          const o = (dstRow + x) * 4;
          bData[o] = 255;
          bData[o + 1] = 255;
          bData[o + 2] = 255;
          if (d <= innerEdge) {
            bData[o + 3] = 255;
          } else {
            const t = (outerEdge - d) / span;
            bData[o + 3] = Math.round(t * t * (3 - 2 * t) * 255);
          }
        }
      }
    }

    borderCtx.putImageData(borderImg, 0, 0);
    borderCtx.drawImage(sourceCanvas, 0, 0);
    return borderCanvas;
  }

  // Fallback: cache exact output-space smoothDist keyed by output placement
  const outKey = `out:${w}x${h}:${dx}:${dy}:${dw}:${dh}`;
  let outCached = cutout.smoothDistCache.get(outKey);
  if (!outCached) {
    const srcCtx = sourceCanvas.getContext("2d", { willReadFrequently: true })!;
    const srcImg = srcCtx.getImageData(0, 0, w, h);
    const smoothDist = computeSmoothDistanceFieldForAlpha(srcImg.data, w, h);
    outCached = { width: w, height: h, smoothDist };
    cutout.smoothDistCache.set(outKey, outCached);
  }
  return applyDieCutWhiteBorder(sourceCanvas, borderRadius, outCached.smoothDist);
}

function drawRoundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawCaptionOverlay(
  canvas: HTMLCanvasElement,
  rawText: string,
  style: CaptionOverlayOptions["style"],
  position: CaptionOverlayOptions["position"],
  fontOptions?: {
    fontFamily?: string;
    fontWeight?: number;
    fontItalic?: boolean;
  }
): HTMLCanvasElement {
  const text = rawText.trim();
  if (!text) return canvas;

  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const w = canvas.width;
  const h = canvas.height;
  const maxWidth = w * 0.86;
  let fontSize = Math.max(14, Math.round(Math.min(w, h) * 0.145));

  ctx.save();
  ctx.direction = textDirection(text);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const fontFamily =
    fontOptions?.fontFamily ||
    '"Plus Jakarta Sans", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  const fontWeight = fontOptions?.fontWeight ?? 900;
  const fontStylePrefix = fontOptions?.fontItalic ? "italic " : "";

  while (fontSize > 12) {
    ctx.font = `${fontStylePrefix}${fontWeight} ${fontSize}px ${fontFamily}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    fontSize -= 2;
  }

  const metrics = ctx.measureText(text);
  const textWidth = Math.min(maxWidth, metrics.width);
  const padX = Math.max(10, Math.round(fontSize * 0.55));
  const padY = Math.max(5, Math.round(fontSize * 0.3));
  const cy =
    position === "top"
      ? Math.round(Math.max(fontSize * 0.85, h * 0.115))
      : Math.round(Math.min(h - fontSize * 0.85, h * 0.885));
  const cx = Math.round(w / 2);

  if (style === "bubble") {
    const boxW = textWidth + padX * 2;
    const boxH = fontSize + padY * 2;
    const bx = Math.round(cx - boxW / 2);
    const by = Math.round(cy - boxH / 2);
    const strokeW = Math.max(2, Math.round(fontSize * 0.11));

    drawRoundRectPath(ctx, bx, by, boxW, boxH, Math.round(boxH / 2));
    ctx.fillStyle = "#FFFDF7";
    ctx.fill();
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = "#1E1B2E";
    ctx.stroke();

    ctx.fillStyle = "#1E1B2E";
    ctx.fillText(text, cx, cy, maxWidth);
  } else {
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.24));
    ctx.strokeStyle = "#1E1B2E";
    ctx.strokeText(text, cx, cy, maxWidth);
    ctx.fillStyle = style === "neon-dark" ? "#FFF3C4" : "#FFFFFF";
    ctx.fillText(text, cx, cy, maxWidth);
  }

  ctx.restore();
  return canvas;
}

function finalizeCellCanvas(
  canvas: HTMLCanvasElement,
  options: SliceOptions,
  cellIndex: number
): HTMLCanvasElement {
  const overlay = options.captionOverlay;
  if (!overlay?.enabled) return canvas;
  const text = overlay.captions[cellIndex] ?? "";
  if (!text.trim()) return canvas;
  return drawCaptionOverlay(canvas, text, overlay.style, overlay.position, {
    fontFamily: overlay.fontFamily,
    fontWeight: overlay.fontWeight,
    fontItalic: overlay.fontItalic,
  });
}

function createCutoutEntry(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SliceOptions,
  cellIndex: number,
  cellTolerance: number,
  zoom: number,
  offsetX: number,
  offsetY: number
): CutoutCacheEntry {
  const hasCropAdjustment = zoom !== 1 || offsetX !== 0 || offsetY !== 0;
  const nativeW = Math.max(1, Math.round(sw));
  const nativeH = Math.max(1, Math.round(sh));
  const cellCanvas = document.createElement("canvas");
  cellCanvas.width = nativeW;
  cellCanvas.height = nativeH;
  const cellCtx = cellCanvas.getContext("2d", { willReadFrequently: true })!;

  const soft = options.matteMode === "coverage";
  cellCtx.imageSmoothingEnabled = !options.pixelEdges;
  cellCtx.imageSmoothingQuality = "high";
  let alreadyMatted = false;

  if (soft) {
    // Cache the unshifted coverage cutout independently from zoom/offsetX/offsetY
    // so dragging Zoom / Shift X / Shift Y sliders never re-runs recoverCoverage!
    const baseCutout = getOrCreateBaseCoverageCutout(
      img,
      sx,
      sy,
      sw,
      sh,
      options,
      cellIndex,
      cellTolerance
    );
    if (hasCropAdjustment) {
      cellCtx.drawImage(
        baseCutout,
        nativeW * ((1 - zoom) / 2 + offsetX * zoom),
        nativeH * ((1 - zoom) / 2 + offsetY * zoom),
        nativeW * zoom,
        nativeH * zoom
      );
    } else {
      cellCtx.drawImage(baseCutout, 0, 0, nativeW, nativeH);
    }
    alreadyMatted = true;
  } else if (!hasCropAdjustment) {
    cellCtx.drawImage(img, Math.round(sx), Math.round(sy), nativeW, nativeH, 0, 0, nativeW, nativeH);
  } else {
    // Fill canvas with sheet background color for opaque sheets before shifted/zoomed draw so edges remain clean
    if (!sheetHasNativeAlpha(img)) {
      const sheetBg = sheetBackground(img);
      cellCtx.fillStyle = sheetBg ? `rgb(${sheetBg[0]}, ${sheetBg[1]}, ${sheetBg[2]})` : "#FFFFFF";
      cellCtx.fillRect(0, 0, nativeW, nativeH);
    }
    const cropW = nativeW / zoom;
    const cropH = nativeH / zoom;
    const centerX = sx + sw / 2 - offsetX * sw;
    const centerY = sy + sh / 2 - offsetY * sh;
    const desiredSx = centerX - cropW / 2;
    const desiredSy = centerY - cropH / 2;
    const clampedSx = Math.max(0, desiredSx);
    const clampedSy = Math.max(0, desiredSy);
    const clampedEx = Math.min(img.naturalWidth, desiredSx + cropW);
    const clampedEy = Math.min(img.naturalHeight, desiredSy + cropH);
    if (clampedEx > clampedSx && clampedEy > clampedSy) {
      const dstX = ((clampedSx - desiredSx) / cropW) * nativeW;
      const dstY = ((clampedSy - desiredSy) / cropH) * nativeH;
      const dstW = ((clampedEx - clampedSx) / cropW) * nativeW;
      const dstH = ((clampedEy - clampedSy) / cropH) * nativeH;
      cellCtx.imageSmoothingQuality = "high";
      cellCtx.drawImage(
        img,
        clampedSx,
        clampedSy,
        clampedEx - clampedSx,
        clampedEy - clampedSy,
        dstX,
        dstY,
        dstW,
        dstH
      );
    }
  }

  const imgData = cellCtx.getImageData(0, 0, nativeW, nativeH);
  if (!alreadyMatted) {
    floodFillRemoveBackground(imgData, cellTolerance, options.protectPaleColors);
    cellCtx.putImageData(imgData, 0, 0);
  }
  const bounds = findAlphaBounds(imgData, soft ? 1 : 128);

  if (bounds) {
    const bw = bounds.maxX - bounds.minX + 1;
    const bh = bounds.maxY - bounds.minY + 1;
    // Store the tightly cropped transparent cutout canvas to reduce memory footprint & speed up drawImage
    if (bw < nativeW || bh < nativeH) {
      const cropped = document.createElement("canvas");
      cropped.width = bw;
      cropped.height = bh;
      const croppedCtx = cropped.getContext("2d")!;
      croppedCtx.drawImage(cellCanvas, bounds.minX, bounds.minY, bw, bh, 0, 0, bw, bh);
      releaseCanvas(cellCanvas);
      return {
        canvas: cropped,
        bounds: { minX: 0, minY: 0, maxX: bw - 1, maxY: bh - 1 },
        cropOriginX: bounds.minX,
        cropOriginY: bounds.minY,
        nativeW,
        nativeH,
      };
    }
  }

  return { canvas: cellCanvas, bounds, cropOriginX: 0, cropOriginY: 0, nativeW, nativeH };
}

function getOrCreateCutoutEntry(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  options: SliceOptions,
  cellIndex: number,
  cellTolerance: number,
  zoom: number,
  offsetX: number,
  offsetY: number
): CutoutCacheEntry {
  const key = getCutoutCacheKey(
    img,
    sx,
    sy,
    sw,
    sh,
    options,
    cellIndex,
    true,
    cellTolerance,
    zoom,
    offsetX,
    offsetY
  );
  const cached = getCachedCutout(img, key);
  if (cached) return cached;

  cutoutCacheMisses++;
  const entry = createCutoutEntry(
    img,
    sx,
    sy,
    sw,
    sh,
    options,
    cellIndex,
    cellTolerance,
    zoom,
    offsetX,
    offsetY
  );
  setCachedCutout(img, key, entry);
  return entry;
}

function processSingleCell(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetSize: number | { width: number; height: number } | null,
  options: SliceOptions,
  cellIndex = 0
): HTMLCanvasElement {
  const adj = options.cellAdjustments?.[cellIndex];
  const cellRemoveBg = adj?.removeBackground ?? options.removeBackground;
  const cellTolerance = adj?.tolerance ?? options.tolerance;
  const cellWhiteBorderPx = adj?.whiteBorderPx ?? options.whiteBorderPx;
  const zoom = Math.max(0.75, Math.min(1.5, adj?.zoom ?? 1));
  const offsetX = Math.max(-0.25, Math.min(0.25, adj?.offsetX ?? 0));
  const offsetY = Math.max(-0.25, Math.min(0.25, adj?.offsetY ?? 0));
  const hasCropAdjustment = zoom !== 1 || offsetX !== 0 || offsetY !== 0;

  const targetDims =
    targetSize === null
      ? null
      : typeof targetSize === "number"
        ? { width: targetSize, height: targetSize }
        : targetSize;

  // Faithful lossless crop when background removal is off
  if (!cellRemoveBg) {
    const nativeW = Math.max(1, Math.round(sw));
    const nativeH = Math.max(1, Math.round(sh));
    const cellCanvas = document.createElement("canvas");
    cellCanvas.width = nativeW;
    cellCanvas.height = nativeH;
    const cellCtx = cellCanvas.getContext("2d", { willReadFrequently: true })!;
    cellCtx.imageSmoothingEnabled = !options.pixelEdges;

    if (!hasCropAdjustment) {
      cellCtx.drawImage(img, Math.round(sx), Math.round(sy), nativeW, nativeH, 0, 0, nativeW, nativeH);
    } else {
      if (!sheetHasNativeAlpha(img)) {
        const sheetBg = sheetBackground(img);
        cellCtx.fillStyle = sheetBg ? `rgb(${sheetBg[0]}, ${sheetBg[1]}, ${sheetBg[2]})` : "#FFFFFF";
        cellCtx.fillRect(0, 0, nativeW, nativeH);
      }
      const cropW = nativeW / zoom;
      const cropH = nativeH / zoom;
      const centerX = sx + sw / 2 - offsetX * sw;
      const centerY = sy + sh / 2 - offsetY * sh;
      const desiredSx = centerX - cropW / 2;
      const desiredSy = centerY - cropH / 2;
      const clampedSx = Math.max(0, desiredSx);
      const clampedSy = Math.max(0, desiredSy);
      const clampedEx = Math.min(img.naturalWidth, desiredSx + cropW);
      const clampedEy = Math.min(img.naturalHeight, desiredSy + cropH);
      if (clampedEx > clampedSx && clampedEy > clampedSy) {
        const dstX = ((clampedSx - desiredSx) / cropW) * nativeW;
        const dstY = ((clampedSy - desiredSy) / cropH) * nativeH;
        const dstW = ((clampedEx - clampedSx) / cropW) * nativeW;
        const dstH = ((clampedEy - clampedSy) / cropH) * nativeH;
        cellCtx.imageSmoothingQuality = "high";
        cellCtx.drawImage(
          img,
          clampedSx,
          clampedSy,
          clampedEx - clampedSx,
          clampedEy - clampedSy,
          dstX,
          dstY,
          dstW,
          dstH
        );
      }
    }

    if (!options.autoCenter) {
      if (targetDims === null) return finalizeCellCanvas(cellCanvas, options, cellIndex);
      const output = document.createElement("canvas");
      output.width = targetDims.width;
      output.height = targetDims.height;
      const ctx = output.getContext("2d")!;
      const scale = Math.min(1, targetDims.width / nativeW, targetDims.height / nativeH);
      const width = Math.round(nativeW * scale);
      const height = Math.round(nativeH * scale);
      drawScaledRegion(
        ctx,
        cellCanvas,
        0,
        0,
        nativeW,
        nativeH,
        Math.floor((targetDims.width - width) / 2),
        Math.floor((targetDims.height - height) / 2),
        width,
        height,
        Boolean(options.pixelEdges)
      );
      releaseCanvas(cellCanvas);
      return finalizeCellCanvas(output, options, cellIndex);
    }

    // Optional autoCenter for cells (preserves native transparency; trims opaque background margins)
    const imgData = cellCtx.getImageData(0, 0, nativeW, nativeH);
    const nativeAlpha = hasImageNativeAlpha(imgData);
    const [bgR, bgG, bgB] = nativeAlpha
      ? [0, 0, 0]
      : estimateBackgroundColor(imgData.data, nativeW, nativeH);
    const bounds = nativeAlpha
      ? findAlphaBounds(imgData, 1)
      : findNonBgBounds(imgData, cellTolerance);
    if (!bounds) {
      if (targetDims === null) return finalizeCellCanvas(cellCanvas, options, cellIndex);
      const output = document.createElement("canvas");
      output.width = targetDims.width;
      output.height = targetDims.height;
      const ctx = output.getContext("2d")!;
      if (!nativeAlpha) {
        ctx.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`;
        ctx.fillRect(0, 0, targetDims.width, targetDims.height);
      }
      const scale = Math.min(1, targetDims.width / nativeW, targetDims.height / nativeH);
      const w = Math.round(nativeW * scale);
      const h = Math.round(nativeH * scale);
      drawScaledRegion(
        ctx,
        cellCanvas,
        0,
        0,
        nativeW,
        nativeH,
        Math.floor((targetDims.width - w) / 2),
        Math.floor((targetDims.height - h) / 2),
        w,
        h,
        Boolean(options.pixelEdges)
      );
      releaseCanvas(cellCanvas);
      return finalizeCellCanvas(output, options, cellIndex);
    }

    const bw = bounds.maxX - bounds.minX + 1;
    const bh = bounds.maxY - bounds.minY + 1;
    if (targetDims === null) {
      const baseSide = Math.max(bw, bh);
      const pad = Math.round(baseSide * 0.05);
      const outSide = baseSide + pad * 2;
      const output = document.createElement("canvas");
      output.width = outSide;
      output.height = outSide;
      const ctx = output.getContext("2d")!;
      if (!nativeAlpha) {
        ctx.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`;
        ctx.fillRect(0, 0, outSide, outSide);
      }
      const dx = Math.round((outSide - bw) / 2);
      const dy = Math.round((outSide - bh) / 2);
      drawScaledRegion(ctx, cellCanvas, bounds.minX, bounds.minY, bw, bh, dx, dy, bw, bh, Boolean(options.pixelEdges));
      releaseCanvas(cellCanvas);
      return finalizeCellCanvas(output, options, cellIndex);
    }

    const outW = targetDims.width;
    const outH = targetDims.height;
    const pad = Math.round(Math.min(outW, outH) * 0.05);
    const availW = Math.max(1, outW - pad * 2);
    const availH = Math.max(1, outH - pad * 2);
    const scale = Math.min(1, availW / bw, availH / bh);
    const dw = Math.round(bw * scale);
    const dh = Math.round(bh * scale);
    const dx = Math.round((outW - dw) / 2);
    const dy = Math.round((outH - dh) / 2);

    const output = document.createElement("canvas");
    output.width = outW;
    output.height = outH;
    const ctx = output.getContext("2d")!;
    if (!nativeAlpha) {
      ctx.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`;
      ctx.fillRect(0, 0, outW, outH);
    }
    drawScaledRegion(ctx, cellCanvas, bounds.minX, bounds.minY, bw, bh, dx, dy, dw, dh, Boolean(options.pixelEdges));
    releaseCanvas(cellCanvas);
    return finalizeCellCanvas(output, options, cellIndex);
  }

  // Step 2: Cached unshifted transparent cutout (skips BFS / recoverCoverage when only border,
  // caption, targetSize, zoom, or offsetX/offsetY changes).
  // Apply zoom and offsetX/offsetY during output placement so tight-cropping and auto-centering
  // never cancel out the user's manual Zoom / Shift X / Shift Y framing adjustments!
  const cutout = getOrCreateCutoutEntry(
    img,
    sx,
    sy,
    sw,
    sh,
    options,
    cellIndex,
    cellTolerance,
    1,
    0,
    0
  );
  const { canvas: cutoutCanvas, bounds, nativeW, nativeH } = cutout;
  const cropOriginX = cutout.cropOriginX ?? 0;
  const cropOriginY = cutout.cropOriginY ?? 0;
  const useAutoCenter = options.autoCenter !== false;

  // Step 3: Place cached cutout into output canvas with zoom + offsetX/offsetY + autoCenter honored
  if (targetDims === null) {
    const bw = bounds ? bounds.maxX - bounds.minX + 1 : nativeW;
    const bh = bounds ? bounds.maxY - bounds.minY + 1 : nativeH;
    const baseSide = useAutoCenter ? Math.max(bw, bh) : Math.max(nativeW, nativeH);
    const borderPx = Math.round((cellWhiteBorderPx / 512) * baseSide);
    const pad = Math.round(baseSide * 0.04) + borderPx;
    const outSide = baseSide + pad * 2;

    const centeredCanvas = document.createElement("canvas");
    centeredCanvas.width = outSide;
    centeredCanvas.height = outSide;
    const centeredCtx = centeredCanvas.getContext("2d")!;
    centeredCtx.imageSmoothingEnabled = !options.pixelEdges;
    centeredCtx.imageSmoothingQuality = "high";

    const srcW = bounds ? bw : cutoutCanvas.width;
    const srcH = bounds ? bh : cutoutCanvas.height;
    const srcX = bounds ? bounds.minX : 0;
    const srcY = bounds ? bounds.minY : 0;

    let baseDx: number;
    let baseDy: number;
    let baseDw: number;
    let baseDh: number;
    if (useAutoCenter || !bounds) {
      baseDw = bounds ? bw : nativeW;
      baseDh = bounds ? bh : nativeH;
      baseDx = (outSide - baseDw) / 2;
      baseDy = (outSide - baseDh) / 2;
    } else {
      const cellDx = (outSide - nativeW) / 2;
      const cellDy = (outSide - nativeH) / 2;
      baseDx = cellDx + cropOriginX;
      baseDy = cellDy + cropOriginY;
      baseDw = bw;
      baseDh = bh;
    }

    const dw = Math.max(1, Math.round(baseDw * zoom));
    const dh = Math.max(1, Math.round(baseDh * zoom));
    const baseCenterX = baseDx + baseDw / 2;
    const baseCenterY = baseDy + baseDh / 2;
    const outCenterX = outSide / 2;
    const outCenterY = outSide / 2;
    const dx = Math.round(
      outCenterX + (baseCenterX - outCenterX) * zoom - dw / 2 + offsetX * outSide
    );
    const dy = Math.round(
      outCenterY + (baseCenterY - outCenterY) * zoom - dh / 2 + offsetY * outSide
    );

    if (dw === srcW && dh === srcH) {
      centeredCtx.drawImage(cutoutCanvas, srcX, srcY, srcW, srcH, dx, dy, dw, dh);
    } else {
      drawScaledRegion(centeredCtx, cutoutCanvas, srcX, srcY, srcW, srcH, dx, dy, dw, dh, Boolean(options.pixelEdges));
    }

    const res =
      borderPx > 0
        ? applyCachedCutoutWhiteBorder(
            cutout,
            centeredCanvas,
            borderPx,
            dx,
            dy,
            dw,
            dh,
            srcW,
            srcH
          )
        : centeredCanvas;
    if (res !== centeredCanvas) releaseCanvas(centeredCanvas);
    return finalizeCellCanvas(res, options, cellIndex);
  }

  const outW = targetDims.width;
  const outH = targetDims.height;
  const minOut = Math.min(outW, outH);
  const scaledBorder = Math.round((cellWhiteBorderPx / 512) * minOut);
  const padding = Math.round(minOut * 0.05) + scaledBorder;

  const centeredCanvas = document.createElement("canvas");
  centeredCanvas.width = outW;
  centeredCanvas.height = outH;
  const centeredCtx = centeredCanvas.getContext("2d")!;
  centeredCtx.imageSmoothingEnabled = !options.pixelEdges;
  centeredCtx.imageSmoothingQuality = "high";

  const availW = Math.max(1, outW - padding * 2);
  const availH = Math.max(1, outH - padding * 2);
  const srcX = bounds ? bounds.minX : 0;
  const srcY = bounds ? bounds.minY : 0;
  const srcW = bounds ? bounds.maxX - bounds.minX + 1 : cutoutCanvas.width;
  const srcH = bounds ? bounds.maxY - bounds.minY + 1 : cutoutCanvas.height;

  let baseDx: number;
  let baseDy: number;
  let baseDw: number;
  let baseDh: number;

  if (bounds && useAutoCenter) {
    const scale = Math.min(1, availW / srcW, availH / srcH);
    baseDw = srcW * scale;
    baseDh = srcH * scale;
    baseDx = (outW - baseDw) / 2;
    baseDy = (outH - baseDh) / 2;
  } else if (bounds && !useAutoCenter) {
    const scale = Math.min(1, availW / nativeW, availH / nativeH);
    const cellW = nativeW * scale;
    const cellH = nativeH * scale;
    const cellDx = (outW - cellW) / 2;
    const cellDy = (outH - cellH) / 2;
    baseDx = cellDx + cropOriginX * scale;
    baseDy = cellDy + cropOriginY * scale;
    baseDw = srcW * scale;
    baseDh = srcH * scale;
  } else {
    const scale = Math.min(1, availW / nativeW, availH / nativeH);
    baseDw = nativeW * scale;
    baseDh = nativeH * scale;
    baseDx = (outW - baseDw) / 2;
    baseDy = (outH - baseDh) / 2;
  }

  const placedDw = Math.max(1, Math.round(baseDw * zoom));
  const placedDh = Math.max(1, Math.round(baseDh * zoom));
  const baseCenterX = baseDx + baseDw / 2;
  const baseCenterY = baseDy + baseDh / 2;
  const outCenterX = outW / 2;
  const outCenterY = outH / 2;
  const placedDx = Math.round(
    outCenterX + (baseCenterX - outCenterX) * zoom - placedDw / 2 + offsetX * outW
  );
  const placedDy = Math.round(
    outCenterY + (baseCenterY - outCenterY) * zoom - placedDh / 2 + offsetY * outH
  );

  drawScaledRegion(
    centeredCtx,
    cutoutCanvas,
    srcX,
    srcY,
    srcW,
    srcH,
    placedDx,
    placedDy,
    placedDw,
    placedDh,
    Boolean(options.pixelEdges)
  );

  const res =
    scaledBorder > 0
      ? applyCachedCutoutWhiteBorder(
          cutout,
          centeredCanvas,
          scaledBorder,
          placedDx,
          placedDy,
          placedDw,
          placedDh,
          srcW,
          srcH
        )
      : centeredCanvas;
  if (res !== centeredCanvas) releaseCanvas(centeredCanvas);
  return finalizeCellCanvas(res, options, cellIndex);
}

function sameCellAdjustment(a?: CellAdjustment, b?: CellAdjustment): boolean {
  return (
    (a?.offsetX ?? 0) === (b?.offsetX ?? 0) &&
    (a?.offsetY ?? 0) === (b?.offsetY ?? 0) &&
    (a?.zoom ?? 1) === (b?.zoom ?? 1) &&
    a?.removeBackground === b?.removeBackground &&
    a?.tolerance === b?.tolerance &&
    a?.whiteBorderPx === b?.whiteBorderPx
  );
}

/**
 * Determines which preview cell indices must be re-rendered after a SliceOptions
 * change. Returns "all" when any global option changed, or the minimal array of
 * modified cell indices when only per-cell adjustments or per-cell captions changed.
 */
export function computeDirtyPreviewCells(
  prev: SliceOptions | null,
  next: SliceOptions
): number[] | "all" {
  if (!prev) return "all";
  const prevOverlayOn = Boolean(prev.captionOverlay?.enabled);
  const nextOverlayOn = Boolean(next.captionOverlay?.enabled);

  if (
    prev.gridSize !== next.gridSize ||
    (prev.matteMode ?? "classic") !== (next.matteMode ?? "classic") ||
    Boolean(prev.protectPaleColors) !== Boolean(next.protectPaleColors) ||
    Boolean(prev.pixelEdges) !== Boolean(next.pixelEdges) ||
    prev.removeBackground !== next.removeBackground ||
    prev.tolerance !== next.tolerance ||
    prev.whiteBorderPx !== next.whiteBorderPx ||
    Boolean(prev.smartSeam) !== Boolean(next.smartSeam) ||
    Boolean(prev.autoCenter) !== Boolean(next.autoCenter) ||
    prevOverlayOn !== nextOverlayOn
  ) {
    return "all";
  }

  if (
    nextOverlayOn &&
    (prev.captionOverlay?.style !== next.captionOverlay?.style ||
      prev.captionOverlay?.position !== next.captionOverlay?.position ||
      (prev.captionOverlay?.fontId ?? "") !== (next.captionOverlay?.fontId ?? ""))
  ) {
    return "all";
  }

  const count = next.gridSize === "4x4" ? 16 : 9;
  const dirty: number[] = [];
  for (let i = 0; i < count; i++) {
    const adjChanged = !sameCellAdjustment(
      prev.cellAdjustments?.[i],
      next.cellAdjustments?.[i]
    );
    const captionChanged =
      nextOverlayOn &&
      (prev.captionOverlay?.captions?.[i] ?? "") !== (next.captionOverlay?.captions?.[i] ?? "");
    if (adjChanged || captionChanged) {
      dirty.push(i);
    }
  }
  return dirty;
}

function yieldToMain(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderPreviewCell(
  img: HTMLImageElement,
  options: SliceOptions,
  index: number
): Promise<ProcessedSticker> {
  const cell = resolveCellRect(img, options, index);
  const cacheKey = getPreviewUrlCacheKey(
    img,
    cell.x,
    cell.y,
    cell.width,
    cell.height,
    options,
    index
  );
  const cached = getCachedPreviewUrl(img, cacheKey);
  if (cached) {
    retainPreviewUrl(cached.url);
    return { index, dataUrl: cached.url, width: cached.width, height: cached.height };
  }

  const canvas = processSingleCell(img, cell.x, cell.y, cell.width, cell.height, 384, options, index);
  const width = canvas.width;
  const height = canvas.height;
  try {
    const dataUrl = await canvasToPreviewUrl(canvas, "image/webp", 0.9);
    // Cache holds one ref, and the caller receives one ref (to release via revokePreviewUrl)
    setCachedPreviewUrl(img, cacheKey, { url: dataUrl, width, height });
    retainPreviewUrl(dataUrl);
    return { index, dataUrl, width, height };
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * Generates preview thumbnails only for the specified cell indices.
 * Uses async WebP Blob encoding + controlled batching so the UI stays responsive.
 */
export async function sliceStickerPreviewCells(
  masterImageUrl: string,
  options: SliceOptions,
  cellIndices: number[]
): Promise<ProcessedSticker[]> {
  if (cellIndices.length === 0) return [];
  const img = await loadStickerImage(masterImageUrl);
  const results: ProcessedSticker[] = [];
  for (let i = 0; i < cellIndices.length; i++) {
    const index = cellIndices[i];
    const encoded = await renderPreviewCell(img, options, index);
    results.push(encoded);
    if (i + 1 < cellIndices.length) {
      await yieldToMain();
    }
  }
  return results;
}

/**
 * Generates preview thumbnails for all cells in the grid for fast interactive UI.
 */
export async function sliceStickerPreview(
  masterImageUrl: string,
  options: SliceOptions
): Promise<ProcessedSticker[]> {
  const dims = options.gridSize === "4x4" ? 4 : 3;
  const indices = Array.from({ length: dims * dims }, (_, i) => i);
  return sliceStickerPreviewCells(masterImageUrl, options, indices);
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: "image/png" | "image/webp", quality?: number): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`${mimeType} encoding failed`))),
      mimeType,
      quality
    );
  });
}

export async function encodeCanvasToWhatsappWebp(canvas: HTMLCanvasElement): Promise<Blob> {
  const MAX_BYTES = 100 * 1024;
  const qualities = [0.92, 0.82, 0.72, 0.62, 0.52, 0.42, 0.34];
  const first = await canvasToBlob(canvas, "image/webp", qualities[0]);
  if (first.type !== "image/webp") {
    throw new Error("WebP export is not supported in this browser");
  }
  if (first.size <= MAX_BYTES) return first;

  let best = first;
  let bestFitting: Blob | null = null;
  let lo = 1;
  let hi = qualities.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = await canvasToBlob(canvas, "image/webp", qualities[mid]);
    if (candidate.type !== "image/webp") {
      throw new Error("WebP export is not supported in this browser");
    }
    if (candidate.size < best.size) best = candidate;
    if (candidate.size <= MAX_BYTES) {
      bestFitting = candidate;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return bestFitting ?? best;
}

async function encodeCanvasForPreset(canvas: HTMLCanvasElement, preset: ExportPreset): Promise<{ blob: Blob; ext: "png" | "webp" }> {
  const dims = getExportPresetDimensions(preset);
  if (dims.ext === "webp") {
    return { blob: await encodeCanvasToWhatsappWebp(canvas), ext: "webp" };
  }
  return { blob: await canvasToBlob(canvas, "image/png"), ext: "png" };
}

/**
 * Exports all stickers in the chosen preset resolution packaged into a single ZIP Blob.
 * When `cellOrder` is provided, files are numbered 01..N in that order while preserving
 * each sticker's source cell, adjustment, and caption.
 */
export async function exportStickerPackZip(
  masterImageUrl: string,
  options: SliceOptions,
  preset: ExportPreset,
  captions?: string[],
  cellOrder?: readonly number[]
): Promise<Blob> {
  const img = await loadStickerImage(masterImageUrl);
  const dims = options.gridSize === "4x4" ? 4 : 3;
  const presetDims = getExportPresetDimensions(preset);
  const targetSize =
    presetDims.width && presetDims.height
      ? { width: presetDims.width, height: presetDims.height }
      : null;

  const zip = new JSZip();
  const cellCount = dims * dims;
  const orderedCells = normalizeStickerOrder(cellOrder, cellCount);
  const BATCH_SIZE = 4;
  const entries: Array<{ name: string; blob: Blob }> = [];

  for (let start = 0; start < cellCount; start += BATCH_SIZE) {
    const end = Math.min(cellCount, start + BATCH_SIZE);
    const batchPositions = Array.from({ length: end - start }, (_, k) => start + k);
    const batchEntries = await Promise.all(
      batchPositions.map(async (exportPos) => {
        const cellIndex = orderedCells[exportPos];
        const cell = resolveCellRect(img, options, cellIndex);
        const canvas = processSingleCell(
          img,
          cell.x,
          cell.y,
          cell.width,
          cell.height,
          targetSize,
          options,
          cellIndex
        );

        const { blob, ext } = await encodeCanvasForPreset(canvas, preset);
        releaseCanvas(canvas);

        const num = String(exportPos + 1).padStart(2, "0");
        // Retain letters from every script, but exclude path separators, controls,
        // punctuation and emoji from filenames. Never cut a combining character.
        const filenameText = (captions?.[cellIndex] ?? "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}_-]/gu, "");
        const filenameCaption = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(filenameText))
          .slice(0, 10).map(({ segment }) => segment).join("");
        const safeCaption = filenameCaption ? `_${filenameCaption}` : "";
        return { name: `sticker_${num}${safeCaption}.${ext}`, blob };
      })
    );
    entries.push(...batchEntries);
    if (end < cellCount) {
      await yieldToMain();
    }
  }

  for (const entry of entries) {
    zip.file(entry.name, entry.blob);
  }

  // Include platform companion icon assets (Tray / Main / Tab) from first ordered cell
  if (preset === "whatsapp" || preset === "line") {
    const firstCellIndex = orderedCells[0] ?? 0;
    const firstCell = resolveCellRect(img, options, firstCellIndex);
    const companionSpecs =
      preset === "whatsapp"
        ? [{ name: "tray_icon_96x96.png", width: 96, height: 96 }]
        : [
            { name: "main_240x240.png", width: 240, height: 240 },
            { name: "tab_96x74.png", width: 96, height: 74 },
          ];
    for (const spec of companionSpecs) {
      const c = processSingleCell(
        img,
        firstCell.x,
        firstCell.y,
        firstCell.width,
        firstCell.height,
        { width: spec.width, height: spec.height },
        { ...options, captionOverlay: undefined },
        firstCellIndex
      );
      const blob = await canvasToBlob(c, "image/png");
      releaseCanvas(c);
      zip.file(spec.name, blob);
    }
  }

  return zip.generateAsync({ type: "blob" });
}

/**
 * Renders one processed sticker cell onto a standalone HTMLCanvasElement.
 */
export async function renderSingleStickerCanvas(
  masterImageUrl: string,
  cellIndex: number,
  options: SliceOptions,
  targetSize: number | { width: number; height: number } | null = null
): Promise<HTMLCanvasElement> {
  const img = await loadStickerImage(masterImageUrl);
  const cell = resolveCellRect(img, options, cellIndex);
  return processSingleCell(
    img,
    cell.x,
    cell.y,
    cell.width,
    cell.height,
    targetSize,
    options,
    cellIndex
  );
}

/**
 * Progressive halving downscale into a destination rectangle to prevent aliasing /
 * jagged stair-steps when shrinking high-res cells (>2x ratio, e.g. 1024px -> 240px or 50px).
 */
export function drawScaledRegion(
  targetCtx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  pixelEdges = false
): void {
  targetCtx.imageSmoothingEnabled = !pixelEdges;
  targetCtx.imageSmoothingQuality = "high";

  if (pixelEdges || dw <= 0 || dh <= 0 || (sw <= dw * 2 && sh <= dh * 2)) {
    targetCtx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }

  let curCanvas: HTMLCanvasElement = source;
  let curX = sx;
  let curY = sy;
  let curW = sw;
  let curH = sh;
  const temps: HTMLCanvasElement[] = [];

  try {
    while (curW > dw * 2 || curH > dh * 2) {
      const nextW = curW > dw * 2 ? Math.max(dw, Math.ceil(curW / 2)) : Math.max(1, Math.round(curW));
      const nextH = curH > dh * 2 ? Math.max(dh, Math.ceil(curH / 2)) : Math.max(1, Math.round(curH));
      const step = document.createElement("canvas");
      step.width = nextW;
      step.height = nextH;
      const stepCtx = step.getContext("2d")!;
      stepCtx.imageSmoothingEnabled = true;
      stepCtx.imageSmoothingQuality = "high";
      stepCtx.drawImage(curCanvas, curX, curY, curW, curH, 0, 0, nextW, nextH);
      temps.push(step);
      curCanvas = step;
      curX = 0;
      curY = 0;
      curW = nextW;
      curH = nextH;
    }
    targetCtx.drawImage(curCanvas, curX, curY, curW, curH, dx, dy, dw, dh);
  } finally {
    for (const temp of temps) {
      releaseCanvas(temp);
    }
  }
}

/**
 * Downscales or fits an already-rendered sticker/cutout canvas onto a target canvas
 * using progressive high-quality image smoothing (avoids aliasing and repeating cutouts).
 */
export function downscaleStickerCanvas(
  source: HTMLCanvasElement,
  targetWidth: number,
  targetHeight: number,
  pixelEdges = false
): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = targetWidth;
  out.height = targetHeight;
  const ctx = out.getContext("2d")!;
  ctx.imageSmoothingEnabled = !pixelEdges;
  ctx.imageSmoothingQuality = "high";
  if (source.width === targetWidth && source.height === targetHeight) {
    ctx.drawImage(source, 0, 0);
    return out;
  }
  const scale = Math.min(targetWidth / source.width, targetHeight / source.height);
  const dw = Math.round(source.width * scale);
  const dh = Math.round(source.height * scale);
  const dx = Math.round((targetWidth - dw) / 2);
  const dy = Math.round((targetHeight - dh) / 2);
  drawScaledRegion(ctx, source, 0, 0, source.width, source.height, dx, dy, dw, dh, pixelEdges);
  return out;
}

/**
 * Exports one specific sticker at the chosen preset resolution in its target format (PNG or WebP).
 */
export async function exportSingleStickerFile(
  masterImageUrl: string,
  cellIndex: number,
  options: SliceOptions,
  preset: ExportPreset
): Promise<{ blob: Blob; ext: "png" | "webp" }> {
  const img = await loadStickerImage(masterImageUrl);
  const cell = resolveCellRect(img, options, cellIndex);
  const presetDims = getExportPresetDimensions(preset);
  const targetSize =
    presetDims.width && presetDims.height
      ? { width: presetDims.width, height: presetDims.height }
      : null;

  const canvas = processSingleCell(
    img,
    cell.x,
    cell.y,
    cell.width,
    cell.height,
    targetSize,
    options,
    cellIndex
  );

  const encoded = await encodeCanvasForPreset(canvas, preset);
  canvas.width = 0;
  canvas.height = 0;
  return encoded;
}

/**
 * Exports one specific sticker at the chosen preset resolution as a PNG Blob.
 */
export async function exportSingleStickerPng(
  masterImageUrl: string,
  cellIndex: number,
  options: SliceOptions,
  preset: ExportPreset
): Promise<Blob> {
  const img = await loadStickerImage(masterImageUrl);
  const cell = resolveCellRect(img, options, cellIndex);
  const presetDims = getExportPresetDimensions(preset);
  const targetSize =
    presetDims.width && presetDims.height
      ? { width: presetDims.width, height: presetDims.height }
      : null;

  const canvas = processSingleCell(
    img,
    cell.x,
    cell.y,
    cell.width,
    cell.height,
    targetSize,
    options,
    cellIndex
  );

  const blob = await canvasToBlob(canvas, "image/png");
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}
