import JSZip from "jszip";
import { encodeLosslessPng } from "./png-encoder";
import type { GridSize } from "@/db/schema";
import { normalizeStickerOrder } from "./order";
import {
  STORE_PLATFORM_SPECS,
  type DiscordMode,
  type StorePlatformId,
} from "./platform-specs";
import {
  downscaleStickerCanvas,
  drawScaledRegion,
  findAlphaBounds,
  loadStickerImage,
  removeSolidBackgroundOnCanvas,
  renderSingleStickerCanvas,
  type SliceOptions,
} from "./sticker-processor";

export type BannerTemplateId = "sunny-pop" | "mint-breeze" | "lavender-dream" | "warm-stage";

export const BANNER_TEMPLATES: Array<{
  id: BannerTemplateId;
  zh: string;
  en: string;
  swatch: string;
  bgStart: string;
  bgEnd: string;
  accent: string;
}> = [
  {
    id: "sunny-pop",
    zh: "暖阳波普",
    en: "Sunny Pop",
    swatch: "#FFD166",
    bgStart: "#FFF3C4",
    bgEnd: "#FFD6A5",
    accent: "#FF8FAB",
  },
  {
    id: "mint-breeze",
    zh: "薄荷微风",
    en: "Mint Breeze",
    swatch: "#2EC4B6",
    bgStart: "#D4FAF4",
    bgEnd: "#B8E1FF",
    accent: "#FFF3C4",
  },
  {
    id: "lavender-dream",
    zh: "甜酷粉紫",
    en: "Sweet Berry",
    swatch: "#FF8FAB",
    bgStart: "#FFE1EA",
    bgEnd: "#E6DCFF",
    accent: "#FFD166",
  },
  {
    id: "warm-stage",
    zh: "奶霜舞台",
    en: "Cream Stage",
    swatch: "#FB5607",
    bgStart: "#FFF8EB",
    bgEnd: "#FFE2D4",
    accent: "#8ECAE6",
  },
];

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: "image/png" | "image/jpeg" | "image/webp",
  quality?: number
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`${mimeType} encoding failed`))),
      mimeType,
      quality
    );
  });
}

function yieldToMain(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function quantizeAndEncodePng(
  srcData: Uint8ClampedArray,
  w: number,
  h: number,
  levels: number,
  scratch: HTMLCanvasElement,
  sCtx: CanvasRenderingContext2D,
  out: ImageData
): Promise<Blob> {
  const dst = out.data;
  const step = 255 / (levels - 1);
  // Precompute 256-entry LUT instead of per-pixel float divisions & Math.round calls
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    lut[v] = Math.round(Math.round(v / step) * step);
  }
  for (let i = 0; i < srcData.length; i += 4) {
    const a = srcData[i + 3];
    if (a === 0) {
      dst[i] = 0;
      dst[i + 1] = 0;
      dst[i + 2] = 0;
      dst[i + 3] = 0;
    } else {
      dst[i] = lut[srcData[i]];
      dst[i + 1] = lut[srcData[i + 1]];
      dst[i + 2] = lut[srcData[i + 2]];
      dst[i + 3] = a;
    }
  }
  sCtx.putImageData(out, 0, 0);
  return canvasToBlob(scratch, "image/png");
}

export async function encodePngWithinBudget(
  canvas: HTMLCanvasElement,
  maxBytes: number
): Promise<Blob> {
  const original = await canvasToBlob(canvas, "image/png");
  if (original.size <= maxBytes) return original;

  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return original;
  const image = ctx.getImageData(0, 0, w, h);
  const lossless = await encodeLosslessPng(image);
  if (lossless.size <= maxBytes) return lossless;
  const srcData = image.data;

  const scratch = document.createElement("canvas");
  scratch.width = w;
  scratch.height = h;
  const sCtx = scratch.getContext("2d", { willReadFrequently: true })!;
  const out = sCtx.createImageData(w, h);

  let best = lossless.size < original.size ? lossless : original;
  // Binary search across descending quality tiers [64, 32, 24, 16, 12, 8] -> at most 3 encodes instead of 6!
  const tiers = [64, 32, 24, 16, 12, 8];
  let lo = 0;
  let hi = tiers.length - 1;
  let bestFitting: Blob | null = null;

  try {
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const browserBlob = await quantizeAndEncodePng(srcData, w, h, tiers[mid], scratch, sCtx, out);
      let candidate = browserBlob;
      if (candidate.size > maxBytes) {
        const customBlob = await encodeLosslessPng(out);
        if (customBlob.size < candidate.size) {
          candidate = customBlob;
        }
      }
      if (candidate.size < best.size) best = candidate;
      if (candidate.size <= maxBytes) {
        bestFitting = candidate;
        // Try higher quality (lower index) to preserve maximum visual fidelity within budget
        hi = mid - 1;
      } else {
        // Still over budget -> need stronger quantization (higher index)
        lo = mid + 1;
      }
    }
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }

  return bestFitting ?? best;
}

export async function encodeJpegWithinBudget(
  canvas: HTMLCanvasElement,
  maxBytes: number
): Promise<Blob> {
  const flat = document.createElement("canvas");
  flat.width = canvas.width;
  flat.height = canvas.height;
  const ctx = flat.getContext("2d")!;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, flat.width, flat.height);
  ctx.drawImage(canvas, 0, 0);

  const qualities = [0.92, 0.85, 0.78, 0.7, 0.6, 0.5, 0.42];
  try {
    // Fast-path: check highest quality first (hits ~95% of images in 1 encode)
    const first = await canvasToBlob(flat, "image/jpeg", qualities[0]);
    if (first.size <= maxBytes) return first;

    let best = first;
    let bestFitting: Blob | null = null;
    let lo = 1;
    let hi = qualities.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = await canvasToBlob(flat, "image/jpeg", qualities[mid]);
      if (candidate.size < best.size) best = candidate;
      if (candidate.size <= maxBytes) {
        bestFitting = candidate;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    return bestFitting ?? best;
  } finally {
    flat.width = 0;
    flat.height = 0;
  }
}

export async function encodeWebpWithinBudget(
  canvas: HTMLCanvasElement,
  maxBytes: number
): Promise<Blob> {
  const qualities = [0.92, 0.82, 0.72, 0.62, 0.52, 0.42, 0.34];
  // Fast-path: check highest quality first (hits majority of stickers in 1 encode)
  const first = await canvasToBlob(canvas, "image/webp", qualities[0]);
  if (first.type !== "image/webp") {
    throw new Error("WebP export is not supported in this browser");
  }
  if (first.size <= maxBytes) return first;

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
    if (candidate.size <= maxBytes) {
      bestFitting = candidate;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return bestFitting ?? best;
}

function fitCutoutOntoSquareCanvas(
  img: HTMLImageElement,
  targetSize: number,
  options?: Pick<SliceOptions, "matteMode" | "protectPaleColors" | "pixelEdges" | "tolerance">
): HTMLCanvasElement {
  const workSide = Math.min(768, Math.max(targetSize, img.naturalWidth, img.naturalHeight));
  const scale = Math.min(workSide / img.naturalWidth, workSide / img.naturalHeight);
  const dw = Math.max(1, Math.round(img.naturalWidth * scale));
  const dh = Math.max(1, Math.round(img.naturalHeight * scale));
  const work = document.createElement("canvas");
  work.width = dw;
  work.height = dh;
  const wCtx = work.getContext("2d", { willReadFrequently: true })!;
  wCtx.imageSmoothingQuality = "high";
  wCtx.drawImage(img, 0, 0, dw, dh);
  const matteMode = options?.matteMode ?? "coverage";
  const tolerance = options?.tolerance ?? 30;
  removeSolidBackgroundOnCanvas(
    work,
    tolerance,
    matteMode,
    undefined,
    Boolean(options?.protectPaleColors)
  );

  const imgData = wCtx.getImageData(0, 0, dw, dh);
  const bounds = findAlphaBounds(imgData, matteMode === "coverage" ? 1 : 128);

  const out = document.createElement("canvas");
  out.width = targetSize;
  out.height = targetSize;
  const oCtx = out.getContext("2d")!;
  const pad = Math.round(targetSize * 0.06);
  const avail = Math.max(1, targetSize - pad * 2);
  const pixelEdges = Boolean(options?.pixelEdges);

  if (bounds) {
    const bw = bounds.maxX - bounds.minX + 1;
    const bh = bounds.maxY - bounds.minY + 1;
    const fit = Math.min(avail / bw, avail / bh);
    const rw = Math.round(bw * fit);
    const rh = Math.round(bh * fit);
    drawScaledRegion(
      oCtx,
      work,
      bounds.minX,
      bounds.minY,
      bw,
      bh,
      Math.round((targetSize - rw) / 2),
      Math.round((targetSize - rh) / 2),
      rw,
      rh,
      pixelEdges
    );
  } else {
    const fit = Math.min(avail / dw, avail / dh);
    const rw = Math.round(dw * fit);
    const rh = Math.round(dh * fit);
    drawScaledRegion(
      oCtx,
      work,
      0,
      0,
      dw,
      dh,
      Math.round((targetSize - rw) / 2),
      Math.round((targetSize - rh) / 2),
      rw,
      rh,
      pixelEdges
    );
  }

  work.width = 0;
  work.height = 0;
  return out;
}

export async function renderStoreCoverCanvas(params: {
  masterImageUrl: string;
  sliceOptions: SliceOptions;
  coverCellIndex: number;
  aiCoverUrl?: string | null;
  size?: number;
  preRenderedCanvas?: HTMLCanvasElement | null;
}): Promise<HTMLCanvasElement> {
  const size = params.size ?? 240;
  if (params.aiCoverUrl) {
    const img = await loadStickerImage(params.aiCoverUrl);
    return fitCutoutOntoSquareCanvas(img, size, params.sliceOptions);
  }
  if (params.preRenderedCanvas) {
    return downscaleStickerCanvas(
      params.preRenderedCanvas,
      size,
      size,
      Boolean(params.sliceOptions.pixelEdges)
    );
  }
  return renderSingleStickerCanvas(
    params.masterImageUrl,
    params.coverCellIndex,
    { ...params.sliceOptions, removeBackground: true, captionOverlay: undefined },
    size
  );
}

export async function renderStoreIconCanvas(params: {
  masterImageUrl: string;
  sliceOptions: SliceOptions;
  iconCellIndex: number;
  aiIconUrl?: string | null;
  width: number;
  height: number;
  headCrop?: boolean;
  focusX?: number; // -0.3 .. 0.3
  focusY?: number; // -0.3 .. 0.3
  zoom?: number;   // 0.8 .. 2.2
  preRenderedCanvas?: HTMLCanvasElement | null;
}): Promise<HTMLCanvasElement> {
  const ownsSource = !(params.preRenderedCanvas && !params.aiIconUrl);
  const sourceCanvas = params.aiIconUrl
    ? fitCutoutOntoSquareCanvas(await loadStickerImage(params.aiIconUrl), 256, params.sliceOptions)
    : params.preRenderedCanvas
      ? params.preRenderedCanvas
      : await renderSingleStickerCanvas(
          params.masterImageUrl,
          params.iconCellIndex,
          { ...params.sliceOptions, removeBackground: true, captionOverlay: undefined },
          256
        );

  const sCtx = sourceCanvas.getContext("2d", { willReadFrequently: true })!;
  const imgData = sCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
  const bounds = findAlphaBounds(imgData, params.sliceOptions.matteMode === "coverage" ? 1 : 128);

  const out = document.createElement("canvas");
  out.width = params.width;
  out.height = params.height;
  const oCtx = out.getContext("2d")!;
  const pixelEdges = Boolean(params.sliceOptions.pixelEdges);

  if (!bounds) {
    const fit = Math.min(params.width / sourceCanvas.width, params.height / sourceCanvas.height);
    const dw = Math.round(sourceCanvas.width * fit);
    const dh = Math.round(sourceCanvas.height * fit);
    drawScaledRegion(
      oCtx,
      sourceCanvas,
      0,
      0,
      sourceCanvas.width,
      sourceCanvas.height,
      Math.round((params.width - dw) / 2),
      Math.round((params.height - dh) / 2),
      dw,
      dh,
      pixelEdges
    );
    if (ownsSource) {
      sourceCanvas.width = 0;
      sourceCanvas.height = 0;
    }
    return out;
  }

  const bw = bounds.maxX - bounds.minX + 1;
  const bh = bounds.maxY - bounds.minY + 1;
  const headCrop = params.headCrop ?? true;
  const cropH = headCrop ? Math.max(8, bh * 0.62) : bh;
  const cropW = bw;
  const zoom = Math.max(0.8, Math.min(2.2, params.zoom ?? (headCrop ? 1.05 : 1)));
  const fx = params.focusX ?? 0;
  const fy = params.focusY ?? 0;

  const pad = Math.max(2, Math.round(Math.min(params.width, params.height) * 0.04));
  const availW = Math.max(1, params.width - pad * 2);
  const availH = Math.max(1, params.height - pad * 2);
  const baseScale = Math.min(availW / cropW, availH / cropH) * zoom;
  const dw = Math.round(bw * baseScale);
  const dh = Math.round(bh * baseScale);

  const centerTargetX = params.width / 2 + fx * params.width;
  const cropAnchorY = headCrop ? cropH * 0.5 : bh * 0.5;
  const centerTargetY = params.height / 2 + fy * params.height;
  const dx = Math.round(centerTargetX - (bw * baseScale) / 2);
  const dy = Math.round(centerTargetY - cropAnchorY * baseScale);

  drawScaledRegion(oCtx, sourceCanvas, bounds.minX, bounds.minY, bw, bh, dx, dy, dw, dh, pixelEdges);
  if (ownsSource) {
    sourceCanvas.width = 0;
    sourceCanvas.height = 0;
  }
  return out;
}

function drawSparkle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(r * 0.2, -r * 0.2, r, 0);
  ctx.quadraticCurveTo(r * 0.2, r * 0.2, 0, r);
  ctx.quadraticCurveTo(-r * 0.2, r * 0.2, -r, 0);
  ctx.quadraticCurveTo(-r * 0.2, -r * 0.2, 0, -r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHeart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  rot = 0
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = color;
  ctx.beginPath();
  const topCurve = size * 0.3;
  ctx.moveTo(0, topCurve);
  ctx.bezierCurveTo(0, 0, -size, 0, -size, topCurve);
  ctx.bezierCurveTo(-size, size * 0.78, 0, size * 1.05, 0, size * 1.32);
  ctx.bezierCurveTo(0, size * 1.05, size, size * 0.78, size, topCurve);
  ctx.bezierCurveTo(size, 0, 0, 0, 0, topCurve);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export async function renderTemplateBannerCanvas(params: {
  masterImageUrl: string;
  sliceOptions: SliceOptions;
  cellIndices: [number, number, number];
  templateId: BannerTemplateId;
  width?: number;
  height?: number;
  preRenderedCanvases?: ReadonlyMap<number, HTMLCanvasElement>;
}): Promise<HTMLCanvasElement> {
  const width = params.width ?? 750;
  const height = params.height ?? 400;
  const tpl = BANNER_TEMPLATES.find((t) => t.id === params.templateId) ?? BANNER_TEMPLATES[0];

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  // Rich contrasting backdrop with zero text (WeChat compliant)
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, tpl.bgStart);
  grad.addColorStop(1, tpl.bgEnd);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Soft decorative geometric backdrop elements
  ctx.fillStyle = `${tpl.accent}55`;
  ctx.beginPath();
  ctx.arc(width * 0.14, height * 0.22, 68, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(width * 0.87, height * 0.24, 52, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  ctx.beginPath();
  ctx.ellipse(width * 0.5, height * 0.96, width * 0.56, height * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();

  drawSparkle(ctx, width * 0.26, height * 0.2, 16, "#FFFFFF");
  drawSparkle(ctx, width * 0.74, height * 0.18, 14, "#FFFFFF");
  drawSparkle(ctx, width * 0.5, height * 0.12, 11, tpl.swatch);

  const cleanOpts: SliceOptions = {
    ...params.sliceOptions,
    removeBackground: true,
    captionOverlay: undefined,
  };

  const placements: Array<{ idx: number; cx: number; cy: number; box: number; rot: number }> = [
    { idx: params.cellIndices[0], cx: width * 0.24, cy: height * 0.56, box: 215, rot: -0.09 },
    { idx: params.cellIndices[2], cx: width * 0.76, cy: height * 0.56, box: 215, rot: 0.09 },
    { idx: params.cellIndices[1], cx: width * 0.5, cy: height * 0.5, box: 270, rot: 0 },
  ];

  for (const p of placements) {
    const reused = params.preRenderedCanvases?.get(p.idx);
    const stickerCanvas =
      reused ??
      (await renderSingleStickerCanvas(
        params.masterImageUrl,
        p.idx,
        cleanOpts,
        320
      ));
    ctx.save();
    ctx.translate(p.cx, p.cy);
    ctx.rotate(p.rot);
    ctx.shadowColor = "rgba(30, 27, 46, 0.12)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    ctx.drawImage(stickerCanvas, -p.box / 2, -p.box / 2, p.box, p.box);
    ctx.restore();
    if (!reused) {
      stickerCanvas.width = 0;
      stickerCanvas.height = 0;
    }
  }

  return canvas;
}

export async function renderAiSceneCanvas(params: {
  aiImageUrl: string;
  width: number;
  height: number;
}): Promise<HTMLCanvasElement> {
  const { width, height } = params;
  const img = await loadStickerImage(params.aiImageUrl);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";

  const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
  const dw = Math.round(img.naturalWidth * scale);
  const dh = Math.round(img.naturalHeight * scale);
  ctx.drawImage(img, Math.round((width - dw) / 2), Math.round((height - dh) / 2), dw, dh);
  return canvas;
}

export async function renderAiBannerCanvas(params: {
  aiBannerUrl: string;
  width?: number;
  height?: number;
}): Promise<HTMLCanvasElement> {
  return renderAiSceneCanvas({
    aiImageUrl: params.aiBannerUrl,
    width: params.width ?? 750,
    height: params.height ?? 400,
  });
}

export async function renderAiRewardGuideCanvas(params: {
  aiRewardGuideUrl: string;
  width?: number;
  height?: number;
}): Promise<HTMLCanvasElement> {
  return renderAiSceneCanvas({
    aiImageUrl: params.aiRewardGuideUrl,
    width: params.width ?? 750,
    height: params.height ?? 560,
  });
}

export async function renderAiRewardThanksCanvas(params: {
  aiRewardThanksUrl: string;
  width?: number;
  height?: number;
}): Promise<HTMLCanvasElement> {
  return renderAiSceneCanvas({
    aiImageUrl: params.aiRewardThanksUrl,
    width: params.width ?? 750,
    height: params.height ?? 750,
  });
}

export async function renderTemplateRewardGuideCanvas(params: {
  masterImageUrl: string;
  sliceOptions: SliceOptions;
  cellIndices: [number, number];
  templateId: BannerTemplateId;
  width?: number;
  height?: number;
  preRenderedCanvases?: ReadonlyMap<number, HTMLCanvasElement>;
}): Promise<HTMLCanvasElement> {
  const width = params.width ?? 750;
  const height = params.height ?? 560;
  const tpl = BANNER_TEMPLATES.find((t) => t.id === params.templateId) ?? BANNER_TEMPLATES[0];

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, tpl.bgStart);
  grad.addColorStop(1, tpl.bgEnd);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Soft warm stage elements — zero text, zero unrelated graphics
  ctx.fillStyle = `${tpl.accent}48`;
  ctx.beginPath();
  ctx.arc(width * 0.16, height * 0.22, 86, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(width * 0.85, height * 0.24, 72, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(255, 255, 255, 0.58)";
  ctx.beginPath();
  ctx.ellipse(width * 0.5, height * 0.9, width * 0.48, height * 0.24, 0, 0, Math.PI * 2);
  ctx.fill();

  drawHeart(ctx, width * 0.5, height * 0.14, 16, tpl.accent, -0.06);
  drawHeart(ctx, width * 0.14, height * 0.68, 12, "#FFFFFF", -0.22);
  drawHeart(ctx, width * 0.86, height * 0.64, 12, "#FFFFFF", 0.2);
  drawSparkle(ctx, width * 0.26, height * 0.16, 15, "#FFFFFF");
  drawSparkle(ctx, width * 0.74, height * 0.18, 14, "#FFFFFF");
  drawSparkle(ctx, width * 0.5, height * 0.27, 11, tpl.swatch);

  const cleanOpts: SliceOptions = {
    ...params.sliceOptions,
    removeBackground: true,
    captionOverlay: undefined,
  };

  const maxCellIndex = Math.max(0, (params.sliceOptions.gridSize === "4x4" ? 16 : 9) - 1);
  const clampCell = (idx: number) => Math.max(0, Math.min(maxCellIndex, idx));
  const placements: Array<{ idx: number; cx: number; cy: number; box: number; rot: number }> = [
    { idx: clampCell(params.cellIndices[0]), cx: width * 0.31, cy: height * 0.57, box: 280, rot: -0.06 },
    { idx: clampCell(params.cellIndices[1]), cx: width * 0.69, cy: height * 0.55, box: 292, rot: 0.06 },
  ];

  for (const p of placements) {
    const reused = params.preRenderedCanvases?.get(p.idx);
    const stickerCanvas =
      reused ??
      (await renderSingleStickerCanvas(params.masterImageUrl, p.idx, cleanOpts, 360));
    ctx.save();
    ctx.translate(p.cx, p.cy);
    ctx.rotate(p.rot);
    ctx.shadowColor = "rgba(30, 27, 46, 0.12)";
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 8;
    ctx.drawImage(stickerCanvas, -p.box / 2, -p.box / 2, p.box, p.box);
    ctx.restore();
    if (!reused) {
      stickerCanvas.width = 0;
      stickerCanvas.height = 0;
    }
  }

  return canvas;
}

export async function renderTemplateRewardThanksCanvas(params: {
  masterImageUrl: string;
  sliceOptions: SliceOptions;
  cellIndex: number;
  templateId: BannerTemplateId;
  width?: number;
  height?: number;
  preRenderedCanvases?: ReadonlyMap<number, HTMLCanvasElement>;
}): Promise<HTMLCanvasElement> {
  const width = params.width ?? 750;
  const height = params.height ?? 750;
  const tpl = BANNER_TEMPLATES.find((t) => t.id === params.templateId) ?? BANNER_TEMPLATES[0];

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, tpl.bgStart);
  grad.addColorStop(1, tpl.bgEnd);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Celebratory radial medallion & subtle hearts/sparkles — zero text, zero unrelated content
  ctx.fillStyle = "rgba(255, 255, 255, 0.52)";
  ctx.beginPath();
  ctx.arc(width * 0.5, height * 0.5, Math.min(width, height) * 0.37, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = `${tpl.accent}42`;
  ctx.beginPath();
  ctx.arc(width * 0.17, height * 0.18, 76, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(width * 0.84, height * 0.82, 84, 0, Math.PI * 2);
  ctx.fill();

  drawHeart(ctx, width * 0.22, height * 0.24, 18, tpl.accent, -0.22);
  drawHeart(ctx, width * 0.78, height * 0.22, 16, tpl.swatch, 0.24);
  drawHeart(ctx, width * 0.2, height * 0.76, 14, "#FFFFFF", -0.18);
  drawHeart(ctx, width * 0.8, height * 0.72, 15, "#FFFFFF", 0.22);
  drawSparkle(ctx, width * 0.5, height * 0.11, 18, "#FFFFFF");
  drawSparkle(ctx, width * 0.84, height * 0.44, 15, "#FFFFFF");
  drawSparkle(ctx, width * 0.16, height * 0.52, 14, tpl.swatch);

  const cleanOpts: SliceOptions = {
    ...params.sliceOptions,
    removeBackground: true,
    captionOverlay: undefined,
  };

  const maxCellIndex = Math.max(0, (params.sliceOptions.gridSize === "4x4" ? 16 : 9) - 1);
  const safeCellIndex = Math.max(0, Math.min(maxCellIndex, params.cellIndex));
  const reused = params.preRenderedCanvases?.get(safeCellIndex);
  const stickerCanvas =
    reused ??
    (await renderSingleStickerCanvas(params.masterImageUrl, safeCellIndex, cleanOpts, 480));
  const box = Math.round(Math.min(width, height) * 0.62);
  ctx.save();
  ctx.translate(width * 0.5, height * 0.52);
  ctx.shadowColor = "rgba(30, 27, 46, 0.14)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 8;
  ctx.drawImage(stickerCanvas, -box / 2, -box / 2, box, box);
  ctx.restore();
  if (!reused) {
    stickerCanvas.width = 0;
    stickerCanvas.height = 0;
  }

  return canvas;
}

export interface OversizedStoreFile {
  path: string;
  bytes: number;
  maxBytes: number;
}

export interface StoreExportResult {
  blob: Blob;
  filename: string;
  fileCount: number;
  maxFileBytes: number;
  allWithinLimits: boolean;
  oversizedFiles: OversizedStoreFile[];
}

function buildReadme(
  platform: StorePlatformId,
  stickerCount: number,
  discordMode: DiscordMode,
  includeAppreciation = true
): string {
  const spec = STORE_PLATFORM_SPECS[platform];
  if (platform === "wechat") {
    const lines = [
      "=== 微信表情开放平台 (sticker.weixin.qq.com) 投稿文件对照指南 ===",
      "",
      `1. 01_表情主图_240x240/ : ${stickerCount} 张 PNG (透明底，≤100KB)，对应微信后台「表情主图」`,
      `2. 02_表情缩略图_120x120/ : ${stickerCount} 张 PNG (120×120 透明底，≤50KB)，与主图 01~${String(stickerCount).padStart(2, "0")} 一一对应`,
      "3. 03_表情封面_240x240.png : 透明底半身/全身封面图 (240×240，≤80KB)",
      "4. 04_聊天页图标_50x50.png : 透明底正面图标 (50×50，≤30KB)",
      "5. 05_详情页横幅_750x400.jpg : 详情页横幅 (750×400 无文字，≤80KB)",
    ];
    if (includeAppreciation) {
      lines.push(
        "6. 06_赞赏引导图_750x560.jpg : 赞赏金额选择页引导图 (750×560，JPG/GIF/PNG 均支持，≤500KB；与表情风格一致，无无关内容)",
        "7. 07_赞赏致谢图_750x750.jpg : 赞赏致谢与分享页配图 (750×750，JPG/GIF/PNG 均支持，≤500KB；与表情风格一致，无无关内容)"
      );
    } else {
      lines.push(
        "（可选）赞赏引导图 / 赞赏致谢图：本次导出未勾选赞赏配图；如需在微信开通赞赏，可在导出面板开启后重新打包。"
      );
    }
    lines.push(
      "",
      "注意：微信表情专辑要求整套为 16 或 24 张；如当前为 9 张（3×3），可用于「表情单品」投稿。"
    );
    return lines.join("\n");
  }
  if (platform === "line") {
    return [
      "=== LINE Creators Market Submission Guide ===",
      `1. stickers/ : ${stickerCount} transparent PNGs (370×320 max, even pixels, ≤1MB). LINE accepts sets of 8, 16, 24, 32, or 40.`,
      "2. main_240x240.png : Main store image (240×240 transparent PNG).",
      "3. tab_96x74.png : Chat room tab icon (96×74 transparent PNG).",
    ].join("\n");
  }
  if (platform === "kakaotalk") {
    return [
      "=== KakaoTalk Emoticon Studio Guide ===",
      `1. stickers/ : ${stickerCount} transparent PNGs (360×360, ≤200KB each).`,
      "2. Static emoticon proposals require 24 or 32 images — combine two 4×4 packs to reach 32.",
    ].join("\n");
  }
  if (platform === "imessage") {
    return [
      "=== Apple iMessage Stickers Guide ===",
      `1. stickers/ : ${stickerCount} transparent PNGs (408×408 Medium spec, ≤500KB each).`,
      "2. Import into Xcode Sticker Pack Extension or save to iPhone Photos and long-press to add as iMessage stickers.",
    ].join("\n");
  }
  if (platform === "whatsapp") {
    return [
      "=== WhatsApp Sticker Pack Guide ===",
      `1. stickers/ : ${stickerCount} transparent WebP files (512×512, ≤100KB each).`,
      "2. tray_icon_96x96.png : Pack tray icon (96×96 transparent PNG, ≤50KB).",
    ].join("\n");
  }
  if (platform === "telegram") {
    return [
      "=== Telegram Stickers (@Stickers Bot) Guide ===",
      `1. stickers/ : ${stickerCount} transparent PNG files (512×512, ≤512KB).`,
      "2. pack_icon_100x100.png : Optional pack icon (100×100 transparent PNG).",
    ].join("\n");
  }
  return [
    `=== ${spec.nameEn} Export Guide ===`,
    platform === "discord" && discordMode === "sticker"
      ? "Server Stickers: 320×320 PNG (≤512KB)"
      : `Custom Emoji: 128×128 PNG (≤${Math.round(spec.stickerMaxBytes / 1024)}KB)`,
  ].join("\n");
}

type StickerFileOptions = { masterImageUrl: string; sliceOptions: SliceOptions; platform: StorePlatformId; discordMode?: DiscordMode };

export function getStoreStickerTarget(params: Pick<StickerFileOptions, 'platform' | 'discordMode'>) {
  const spec = STORE_PLATFORM_SPECS[params.platform];
  const discordSticker = params.platform === 'discord' && params.discordMode === 'sticker';
  const width = discordSticker ? 320 : spec.stickerWidth, height = discordSticker ? 320 : spec.stickerHeight;
  const maxBytes = discordSticker ? 512 * 1024 : spec.stickerMaxBytes;
  const ext = spec.stickerFormat;
  return { width, height, ext, maxBytes };
}

export async function renderStoreStickerFile(params: StickerFileOptions, index: number) {
  const { width, height, ext, maxBytes } = getStoreStickerTarget(params);
  const tile = await renderSingleStickerCanvas(params.masterImageUrl, index, params.sliceOptions, { width, height });
  try {
    const blob = ext === 'webp' ? await encodeWebpWithinBudget(tile, maxBytes) : await encodePngWithinBudget(tile, maxBytes);
    return { blob, ext, maxBytes };
  } finally { tile.width = tile.height = 0; }
}

export async function exportStoreSubmissionZip(params: {
  packId: string;
  masterImageUrl: string;
  gridSize: GridSize;
  sliceOptions: SliceOptions;
  platform: StorePlatformId;
  discordMode?: DiscordMode;
  coverCellIndex: number;
  iconCellIndex: number;
  iconHeadCrop: boolean;
  iconFocusX: number;
  iconFocusY: number;
  iconZoom: number;
  bannerCells: [number, number, number];
  bannerTemplateId: BannerTemplateId;
  useAiCover: boolean;
  useAiIcon: boolean;
  useAiBanner: boolean;
  aiCoverUrl?: string | null;
  aiIconUrl?: string | null;
  aiBannerUrl?: string | null;
  includeAppreciation?: boolean;
  rewardGuideCells?: [number, number];
  rewardThanksCellIndex?: number;
  rewardTemplateId?: BannerTemplateId;
  useAiRewardGuide?: boolean;
  useAiRewardThanks?: boolean;
  aiRewardGuideUrl?: string | null;
  aiRewardThanksUrl?: string | null;
  cellOrder?: readonly number[];
}): Promise<StoreExportResult> {
  const spec = STORE_PLATFORM_SPECS[params.platform];
  const dims = params.gridSize === "4x4" ? 4 : 3;
  const count = dims * dims;
  const maxCellIndex = Math.max(0, count - 1);
  const orderedCells = normalizeStickerOrder(params.cellOrder, count);
  const discordMode = params.discordMode ?? "emoji";
  const includeAppreciation = params.includeAppreciation ?? true;
  const clampCell = (idx: number) => Math.max(0, Math.min(maxCellIndex, idx));
  const rewardGuideCells: [number, number] = params.rewardGuideCells
    ? [clampCell(params.rewardGuideCells[0]), clampCell(params.rewardGuideCells[1])]
    : [0, Math.min(1, maxCellIndex)];
  const rewardThanksCellIndex = clampCell(
    params.rewardThanksCellIndex ?? Math.min(2, maxCellIndex)
  );
  const rewardTemplateId = params.rewardTemplateId ?? params.bannerTemplateId;

  const zip = new JSZip();
  let fileCount = 0;
  let maxFileBytes = 0;
  let allWithinLimits = true;
  const oversizedFiles: OversizedStoreFile[] = [];

  const addBlob = (path: string, blob: Blob, limitBytes: number) => {
    zip.file(path, blob);
    fileCount++;
    if (blob.size > maxFileBytes) maxFileBytes = blob.size;
    if (blob.size > limitBytes) {
      allWithinLimits = false;
      oversizedFiles.push({ path, bytes: blob.size, maxBytes: limitBytes });
    }
  };

  const mainFolder = params.platform === "wechat" ? "01_表情主图_240x240" : "stickers";
  const target = getStoreStickerTarget(params);
  const pixelEdges = Boolean(params.sliceOptions.pixelEdges);
  const hasOverlay = Boolean(params.sliceOptions.captionOverlay?.enabled);

  // Determine which sticker cells are also needed by companion assets (cover / icon / banner)
  // so we can reuse the already-rendered sticker canvas directly (0 duplicate cutouts!).
  const companionReusableIndices = new Set<number>();
  const canReuseMainForCompanion = (idx: number): boolean => {
    if (hasOverlay) return false;
    const adj = params.sliceOptions.cellAdjustments?.[idx];
    const cellRemoveBg = adj?.removeBackground ?? params.sliceOptions.removeBackground;
    return cellRemoveBg;
  };
  if (spec.cover && !(params.useAiCover && params.aiCoverUrl) && canReuseMainForCompanion(params.coverCellIndex)) {
    companionReusableIndices.add(params.coverCellIndex);
  }
  if (spec.icon && !(params.useAiIcon && params.aiIconUrl) && canReuseMainForCompanion(params.iconCellIndex)) {
    companionReusableIndices.add(params.iconCellIndex);
  }
  if (spec.banner && !(params.useAiBanner && params.aiBannerUrl)) {
    for (const idx of params.bannerCells) {
      if (canReuseMainForCompanion(idx)) companionReusableIndices.add(idx);
    }
  }
  if (
    includeAppreciation &&
    spec.rewardGuide &&
    !(params.useAiRewardGuide && params.aiRewardGuideUrl)
  ) {
    for (const idx of rewardGuideCells) {
      if (canReuseMainForCompanion(idx)) companionReusableIndices.add(idx);
    }
  }
  if (
    includeAppreciation &&
    spec.rewardThanks &&
    !(params.useAiRewardThanks && params.aiRewardThanksUrl) &&
    canReuseMainForCompanion(rewardThanksCellIndex)
  ) {
    companionReusableIndices.add(rewardThanksCellIndex);
  }

  const reusedCanvases = new Map<number, HTMLCanvasElement>();
  const BATCH_SIZE = 4;

  try {
    // Cut & encode all sticker cells (and optional WeChat 120x120 thumbnails) in bounded async batches.
    // Each cell is cut ONCE (reusing the cached cutout in sticker-processor.ts) and thumbnails
    // are derived by fast drawImage downscaling whenever caption overlay is off.
    for (let start = 0; start < count; start += BATCH_SIZE) {
      const end = Math.min(count, start + BATCH_SIZE);
      const batchPositions = Array.from({ length: end - start }, (_, k) => start + k);
      const batchResults = await Promise.all(
        batchPositions.map(async (exportPos) => {
          const cellIndex = orderedCells[exportPos];
          const num = String(exportPos + 1).padStart(2, "0");
          const tile = await renderSingleStickerCanvas(
            params.masterImageUrl,
            cellIndex,
            params.sliceOptions,
            { width: target.width, height: target.height }
          );

          const shouldKeepForCompanion = companionReusableIndices.has(cellIndex);
          try {
            const mainBlob =
              target.ext === "webp"
                ? await encodeWebpWithinBudget(tile, target.maxBytes)
                : await encodePngWithinBudget(tile, target.maxBytes);

            let thumbBlob: Blob | null = null;
            if (spec.thumbnails) {
              const cellCaption = hasOverlay
                ? (params.sliceOptions.captionOverlay?.captions?.[cellIndex] ?? "").trim()
                : "";
              const thumbCanvas = !cellCaption
                ? downscaleStickerCanvas(
                    tile,
                    spec.thumbnails.width,
                    spec.thumbnails.height,
                    pixelEdges
                  )
                : await renderSingleStickerCanvas(
                    params.masterImageUrl,
                    cellIndex,
                    { ...params.sliceOptions, captionOverlay: undefined },
                    { width: spec.thumbnails.width, height: spec.thumbnails.height }
                  );
              try {
                thumbBlob = await encodePngWithinBudget(thumbCanvas, spec.thumbnails.maxBytes);
              } finally {
                thumbCanvas.width = 0;
                thumbCanvas.height = 0;
              }
            }

            if (shouldKeepForCompanion) {
              reusedCanvases.set(cellIndex, tile);
            }
            return { num, mainBlob, thumbBlob };
          } finally {
            if (!shouldKeepForCompanion) {
              tile.width = 0;
              tile.height = 0;
            }
          }
        })
      );

      for (const item of batchResults) {
        addBlob(`${mainFolder}/${item.num}.${target.ext}`, item.mainBlob, target.maxBytes);
        if (item.thumbBlob && spec.thumbnails) {
          addBlob(
            `02_表情缩略图_120x120/${item.num}.png`,
            item.thumbBlob,
            spec.thumbnails.maxBytes
          );
        }
      }

      if (end < count) {
        await yieldToMain();
      }
    }

    if (spec.cover) {
      const coverCanvas = await renderStoreCoverCanvas({
        masterImageUrl: params.masterImageUrl,
        sliceOptions: params.sliceOptions,
        coverCellIndex: params.coverCellIndex,
        aiCoverUrl: params.useAiCover ? params.aiCoverUrl : null,
        size: spec.cover.width,
        preRenderedCanvas: params.useAiCover ? null : (reusedCanvases.get(params.coverCellIndex) ?? null),
      });
      const coverBlob = await encodePngWithinBudget(coverCanvas, spec.cover.maxBytes);
      coverCanvas.width = 0;
      coverCanvas.height = 0;
      const coverName =
        params.platform === "wechat" ? "03_表情封面_240x240.png" : "main_240x240.png";
      addBlob(coverName, coverBlob, spec.cover.maxBytes);
    }

    if (spec.icon) {
      const iconCanvas = await renderStoreIconCanvas({
        masterImageUrl: params.masterImageUrl,
        sliceOptions: params.sliceOptions,
        iconCellIndex: params.iconCellIndex,
        aiIconUrl: params.useAiIcon ? params.aiIconUrl : null,
        width: spec.icon.width,
        height: spec.icon.height,
        headCrop: params.iconHeadCrop,
        focusX: params.iconFocusX,
        focusY: params.iconFocusY,
        zoom: params.iconZoom,
        preRenderedCanvas: params.useAiIcon ? null : (reusedCanvases.get(params.iconCellIndex) ?? null),
      });
      const iconBlob = await encodePngWithinBudget(iconCanvas, spec.icon.maxBytes);
      iconCanvas.width = 0;
      iconCanvas.height = 0;
      const iconName =
        params.platform === "wechat"
          ? "04_聊天页图标_50x50.png"
          : params.platform === "line"
            ? "tab_96x74.png"
            : params.platform === "whatsapp"
              ? "tray_icon_96x96.png"
              : "pack_icon_100x100.png";
      addBlob(iconName, iconBlob, spec.icon.maxBytes);
    }

    if (spec.banner) {
      const bannerCanvas =
        params.useAiBanner && params.aiBannerUrl
          ? await renderAiBannerCanvas({
              aiBannerUrl: params.aiBannerUrl,
              width: spec.banner.width,
              height: spec.banner.height,
            })
          : await renderTemplateBannerCanvas({
              masterImageUrl: params.masterImageUrl,
              sliceOptions: params.sliceOptions,
              cellIndices: params.bannerCells,
              templateId: params.bannerTemplateId,
              width: spec.banner.width,
              height: spec.banner.height,
              preRenderedCanvases: reusedCanvases,
            });
      const bannerBlob =
        spec.banner.format === "png"
          ? await encodePngWithinBudget(bannerCanvas, spec.banner.maxBytes)
          : await encodeJpegWithinBudget(bannerCanvas, spec.banner.maxBytes);
      bannerCanvas.width = 0;
      bannerCanvas.height = 0;
      addBlob("05_详情页横幅_750x400.jpg", bannerBlob, spec.banner.maxBytes);
    }

    if (includeAppreciation && spec.rewardGuide) {
      const guideCanvas =
        params.useAiRewardGuide && params.aiRewardGuideUrl
          ? await renderAiRewardGuideCanvas({
              aiRewardGuideUrl: params.aiRewardGuideUrl,
              width: spec.rewardGuide.width,
              height: spec.rewardGuide.height,
            })
          : await renderTemplateRewardGuideCanvas({
              masterImageUrl: params.masterImageUrl,
              sliceOptions: params.sliceOptions,
              cellIndices: rewardGuideCells,
              templateId: rewardTemplateId,
              width: spec.rewardGuide.width,
              height: spec.rewardGuide.height,
              preRenderedCanvases: reusedCanvases,
            });
      const guideBlob =
        spec.rewardGuide.format === "png"
          ? await encodePngWithinBudget(guideCanvas, spec.rewardGuide.maxBytes)
          : await encodeJpegWithinBudget(guideCanvas, spec.rewardGuide.maxBytes);
      guideCanvas.width = 0;
      guideCanvas.height = 0;
      const guideExt = spec.rewardGuide.format === "png" ? "png" : "jpg";
      addBlob(
        `06_赞赏引导图_${spec.rewardGuide.width}x${spec.rewardGuide.height}.${guideExt}`,
        guideBlob,
        spec.rewardGuide.maxBytes
      );
    }

    if (includeAppreciation && spec.rewardThanks) {
      const thanksCanvas =
        params.useAiRewardThanks && params.aiRewardThanksUrl
          ? await renderAiRewardThanksCanvas({
              aiRewardThanksUrl: params.aiRewardThanksUrl,
              width: spec.rewardThanks.width,
              height: spec.rewardThanks.height,
            })
          : await renderTemplateRewardThanksCanvas({
              masterImageUrl: params.masterImageUrl,
              sliceOptions: params.sliceOptions,
              cellIndex: rewardThanksCellIndex,
              templateId: rewardTemplateId,
              width: spec.rewardThanks.width,
              height: spec.rewardThanks.height,
              preRenderedCanvases: reusedCanvases,
            });
      const thanksBlob =
        spec.rewardThanks.format === "png"
          ? await encodePngWithinBudget(thanksCanvas, spec.rewardThanks.maxBytes)
          : await encodeJpegWithinBudget(thanksCanvas, spec.rewardThanks.maxBytes);
      thanksCanvas.width = 0;
      thanksCanvas.height = 0;
      const thanksExt = spec.rewardThanks.format === "png" ? "png" : "jpg";
      addBlob(
        `07_赞赏致谢图_${spec.rewardThanks.width}x${spec.rewardThanks.height}.${thanksExt}`,
        thanksBlob,
        spec.rewardThanks.maxBytes
      );
    }
  } finally {
    for (const canvas of reusedCanvases.values()) {
      canvas.width = 0;
      canvas.height = 0;
    }
    reusedCanvases.clear();
  }

  const readmeName = params.platform === "wechat" ? "投稿指南_README.txt" : "README.txt";
  zip.file(readmeName, buildReadme(params.platform, count, discordMode, includeAppreciation));

  const blob = await zip.generateAsync({ type: "blob" });
  const suffix =
    params.platform === "discord" ? `discord_${discordMode}` : params.platform;
  const variant = allWithinLimits ? "store" : "store_draft";
  return {
    blob,
    filename: `stickerjam_${suffix}_${variant}_${params.packId.slice(0, 6)}.zip`,
    fileCount,
    maxFileBytes,
    allWithinLimits,
    oversizedFiles,
  };
}
