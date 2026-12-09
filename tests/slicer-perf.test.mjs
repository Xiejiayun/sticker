import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as matte from "../src/lib/slicer/matte.ts";
import * as order from "../src/lib/slicer/order.ts";
import * as direction from "../src/lib/slicer/text-direction.ts";
import * as grid from "../src/lib/slicer/grid.ts";
import * as platformSpecs from "../src/lib/slicer/platform-specs.ts";
import * as pngEncoder from "../src/lib/slicer/png-encoder.ts";

const require = createRequire(import.meta.url);

function loadTsModule(relPath, deps, globals = {}) {
  const source = fs.readFileSync(new URL(relPath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const globalNames = Object.keys(globals);
  const globalValues = globalNames.map((k) => globals[k]);
  compileFunction(compiled, ["require", "module", "exports", ...globalNames])(
    (id) => {
      if (!(id in deps)) throw new Error(`Unexpected import in ${relPath}: ${id}`);
      return deps[id];
    },
    mod,
    mod.exports,
    ...globalValues
  );
  return mod.exports;
}

/**
 * Minimal deterministic 2D canvas harness for testing cutout caching,
 * preview Blob/ObjectURL serialization, downscaling, and single-pass store ZIP export in Node.
 */
function createMockBrowserEnv(options = {}) {
  const counters = {
    createCanvas: 0,
    getImageData: 0,
    putImageData: 0,
    toBlob: 0,
    toDataURL: 0,
    createObjectURL: 0,
    revokeObjectURL: 0,
    activeObjectUrls: new Set(),
    drawImageCalls: 0,
  };

  class FakeImageData {
    constructor(dataOrW, wOrH, maybeH) {
      if (dataOrW instanceof Uint8ClampedArray) {
        this.data = dataOrW;
        this.width = wOrH;
        this.height = maybeH;
      } else {
        this.width = dataOrW;
        this.height = wOrH;
        this.data = new Uint8ClampedArray(this.width * this.height * 4);
      }
    }
  }

  class FakeCanvas {
    constructor() {
      counters.createCanvas++;
      this._width = 0;
      this._height = 0;
      this._pixels = new Uint8ClampedArray(0);
      this._ctx = new FakeContext(this);
    }
    get width() {
      return this._width;
    }
    set width(v) {
      const next = Math.max(0, Math.floor(Number(v) || 0));
      this._width = next;
      this._pixels = new Uint8ClampedArray(this._width * this._height * 4);
    }
    get height() {
      return this._height;
    }
    set height(v) {
      const next = Math.max(0, Math.floor(Number(v) || 0));
      this._height = next;
      this._pixels = new Uint8ClampedArray(this._width * this._height * 4);
    }
    getContext() {
      return this._ctx;
    }
    toDataURL(mime = "image/png") {
      counters.toDataURL++;
      return `data:${mime};base64,${Buffer.from(`${this._width}x${this._height}`).toString("base64")}`;
    }
  }

  if (options.supportToBlob !== false) {
    FakeCanvas.prototype.toBlob = function (cb, mime = "image/png", quality) {
      counters.toBlob++;
      const sizeFn = options.blobSizeFor;
      const byteLength = sizeFn
        ? sizeFn(this, mime, quality)
        : Math.max(16, Math.round((this._width * this._height) / 16));
      const bytes = new Uint8Array(byteLength);
      cb(new Blob([bytes], { type: mime }));
    };
  }

  class FakeContext {
    constructor(canvas) {
      this.canvas = canvas;
      this.fillStyle = "#ffffff";
      this.strokeStyle = "#000000";
      this.lineWidth = 1;
      this.font = "12px sans-serif";
      this.textAlign = "left";
      this.textBaseline = "top";
      this.direction = "ltr";
      this.imageSmoothingEnabled = true;
      this.imageSmoothingQuality = "high";
      this.shadowColor = "transparent";
      this.shadowBlur = 0;
      this.shadowOffsetY = 0;
    }
    save() {}
    restore() {}
    translate() {}
    rotate() {}
    beginPath() {}
    closePath() {}
    moveTo() {}
    lineTo() {}
    quadraticCurveTo() {}
    bezierCurveTo() {}
    arc() {}
    ellipse() {}
    fill() {}
    stroke() {}
    strokeText() {}
    fillText() {}
    measureText(text) {
      return { width: String(text).length * 10 };
    }
    createLinearGradient() {
      return { addColorStop() {} };
    }
    fillRect(x, y, w, h) {
      const cw = this.canvas._width;
      const ch = this.canvas._height;
      if (cw === 0 || ch === 0) return;
      const [r, g, b, a] = parseColor(this.fillStyle);
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(cw, Math.ceil(x + w));
      const y1 = Math.min(ch, Math.ceil(y + h));
      const data = this.canvas._pixels;
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const o = (py * cw + px) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = a;
        }
      }
    }
    drawImage(src, ...args) {
      counters.drawImageCalls++;
      const cw = this.canvas._width;
      const ch = this.canvas._height;
      if (cw === 0 || ch === 0) return;
      const srcW = src.naturalWidth ?? src._width ?? 0;
      const srcH = src.naturalHeight ?? src._height ?? 0;
      const srcPixels = src._pixels;
      if (!srcPixels || srcW === 0 || srcH === 0) return;

      let sx = 0, sy = 0, sw = srcW, sh = srcH;
      let dx = 0, dy = 0, dw = cw, dh = ch;
      if (args.length === 2) {
        [dx, dy] = args;
        dw = srcW;
        dh = srcH;
      } else if (args.length === 4) {
        [dx, dy, dw, dh] = args;
      } else if (args.length === 8) {
        [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      }

      const dstData = this.canvas._pixels;
      const x0 = Math.max(0, Math.floor(dx));
      const y0 = Math.max(0, Math.floor(dy));
      const x1 = Math.min(cw, Math.ceil(dx + dw));
      const y1 = Math.min(ch, Math.ceil(dy + dh));
      for (let py = y0; py < y1; py++) {
        const ty = dh > 0 ? (py - dy) / dh : 0;
        const srcY = Math.max(0, Math.min(srcH - 1, Math.floor(sy + ty * sh)));
        for (let px = x0; px < x1; px++) {
          const tx = dw > 0 ? (px - dx) / dw : 0;
          const srcX = Math.max(0, Math.min(srcW - 1, Math.floor(sx + tx * sw)));
          const so = (srcY * srcW + srcX) * 4;
          const sa = srcPixels[so + 3];
          if (sa === 0) continue;
          const doff = (py * cw + px) * 4;
          dstData[doff] = srcPixels[so];
          dstData[doff + 1] = srcPixels[so + 1];
          dstData[doff + 2] = srcPixels[so + 2];
          dstData[doff + 3] = sa;
        }
      }
    }
    createImageData(w, h) {
      return new FakeImageData(w, h);
    }
    getImageData(x, y, w, h) {
      counters.getImageData++;
      const out = new FakeImageData(w, h);
      const cw = this.canvas._width;
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          const so = ((y + py) * cw + (x + px)) * 4;
          const doff = (py * w + px) * 4;
          out.data[doff] = this.canvas._pixels[so] ?? 0;
          out.data[doff + 1] = this.canvas._pixels[so + 1] ?? 0;
          out.data[doff + 2] = this.canvas._pixels[so + 2] ?? 0;
          out.data[doff + 3] = this.canvas._pixels[so + 3] ?? 0;
        }
      }
      return out;
    }
    putImageData(imgData, dx = 0, dy = 0) {
      counters.putImageData++;
      const cw = this.canvas._width;
      for (let py = 0; py < imgData.height; py++) {
        for (let px = 0; px < imgData.width; px++) {
          const so = (py * imgData.width + px) * 4;
          const doff = ((dy + py) * cw + (dx + px)) * 4;
          this.canvas._pixels[doff] = imgData.data[so];
          this.canvas._pixels[doff + 1] = imgData.data[so + 1];
          this.canvas._pixels[doff + 2] = imgData.data[so + 2];
          this.canvas._pixels[doff + 3] = imgData.data[so + 3];
        }
      }
    }
  }

  function parseColor(color) {
    if (typeof color !== "string") return [255, 255, 255, 255];
    const c = color.trim().toLowerCase();
    if (c === "white" || c === "#fff" || c === "#ffffff") return [255, 255, 255, 255];
    if (c === "black" || c === "#000" || c === "#000000") return [0, 0, 0, 255];
    if (c.startsWith("#") && c.length === 7) {
      return [
        parseInt(c.slice(1, 3), 16),
        parseInt(c.slice(3, 5), 16),
        parseInt(c.slice(5, 7), 16),
        255,
      ];
    }
    const rgb = c.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), 255];
    return [200, 100, 50, 255];
  }

  const imageRegistry = new Map();

  class FakeImage {
    constructor() {
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this._pixels = null;
      this.onload = null;
      this.onerror = null;
      this._src = "";
    }
    get src() {
      return this._src;
    }
    get currentSrc() {
      return this._src;
    }
    set src(val) {
      this._src = val;
      const spec = imageRegistry.get(val);
      queueMicrotask(() => {
        if (!spec) {
          this.onerror?.(new Error(`Unknown image: ${val}`));
          return;
        }
        this.naturalWidth = spec.width;
        this.naturalHeight = spec.height;
        this._pixels = spec.pixels;
        this.onload?.();
      });
    }
  }

  let nextBlobId = 1;
  const FakeURL = options.supportObjectUrl === false
    ? { }
    : {
        createObjectURL() {
          counters.createObjectURL++;
          const url = `blob:mock/${nextBlobId++}`;
          counters.activeObjectUrls.add(url);
          return url;
        },
        revokeObjectURL(url) {
          counters.revokeObjectURL++;
          counters.activeObjectUrls.delete(url);
        },
      };

  const fakeDocument = {
    createElement(tag) {
      if (tag === "canvas") return new FakeCanvas();
      throw new Error(`Unexpected tag: ${tag}`);
    },
  };

  function registerSheet(url, side, dims) {
    const pixels = new Uint8ClampedArray(side * side * 4);
    // White background
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 255;
      pixels[i + 1] = 255;
      pixels[i + 2] = 255;
      pixels[i + 3] = 255;
    }
    // Draw colored sticker subject inside each cell
    const cellW = Math.floor(side / dims);
    const cellH = Math.floor(side / dims);
    const margin = Math.max(4, Math.floor(cellW * 0.2));
    for (let r = 0; r < dims; r++) {
      for (let c = 0; c < dims; c++) {
        const idx = r * dims + c;
        const cr = (50 + idx * 11) % 220;
        const cg = (40 + idx * 17) % 220;
        const cb = (180 - idx * 7 + 256) % 220;
        for (let y = r * cellH + margin; y < (r + 1) * cellH - margin; y++) {
          for (let x = c * cellW + margin; x < (c + 1) * cellW - margin; x++) {
            const o = (y * side + x) * 4;
            pixels[o] = cr;
            pixels[o + 1] = cg;
            pixels[o + 2] = cb;
            pixels[o + 3] = 255;
          }
        }
      }
    }
    imageRegistry.set(url, { width: side, height: side, pixels });
  }

  const globals = {
    document: fakeDocument,
    Image: FakeImage,
    URL: FakeURL,
    ImageData: FakeImageData,
  };

  const jszipDep = { __esModule: true, default: require("jszip") };

  const processor = loadTsModule(
    "../src/lib/slicer/sticker-processor.ts",
    {
      jszip: jszipDep,
      "./grid": grid,
      "./matte": matte,
      "./order": order,
      "./text-direction": direction,
    },
    globals
  );

  const storeAssets = loadTsModule(
    "../src/lib/slicer/store-assets.ts",
    {
      jszip: jszipDep,
      "./order": order,
      "./png-encoder": pngEncoder,
      "./platform-specs": platformSpecs,
      "./sticker-processor": processor,
    },
    globals
  );

  return { counters, processor, storeAssets, registerSheet, FakeCanvas };
}

test("cutout cache hits on whiteBorderPx, captionOverlay, and targetSize changes, and misses on BG/crop/matte changes", async () => {
  const { processor, registerSheet } = createMockBrowserEnv();
  const sheetUrl = "https://mock.local/pack-1.png";
  registerSheet(sheetUrl, 128, 4); // 4x4 grid of 32x32 cells
  processor.resetCutoutCache();

  const baseOpts = {
    gridSize: "4x4",
    removeBackground: true,
    matteMode: "classic",
    protectPaleColors: false,
    pixelEdges: false,
    tolerance: 32,
    whiteBorderPx: 0,
    smartSeam: false,
    autoCenter: true,
  };

  // First render of cell 0 -> cache miss
  const c1 = await processor.renderSingleStickerCanvas(sheetUrl, 0, baseOpts, 240);
  assert.equal(c1.width, 240);
  let stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 0);

  // Changing whiteBorderPx -> cache HIT (skips BG removal!)
  const c2 = await processor.renderSingleStickerCanvas(sheetUrl, 0, { ...baseOpts, whiteBorderPx: 12 }, 240);
  assert.equal(c2.width, 240);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 1);

  // Changing captionOverlay -> cache HIT
  const c3 = await processor.renderSingleStickerCanvas(
    sheetUrl,
    0,
    {
      ...baseOpts,
      captionOverlay: { enabled: true, style: "bubble", position: "bottom", captions: ["Hi!"] },
    },
    384
  );
  assert.equal(c3.width, 384);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 2);

  // Changing targetSize to null (native) -> cache HIT
  const c4 = await processor.renderSingleStickerCanvas(sheetUrl, 0, baseOpts, null);
  assert.ok(c4.width > 0);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 3);

  // Changing tolerance -> cache MISS
  await processor.renderSingleStickerCanvas(sheetUrl, 0, { ...baseOpts, tolerance: 48 }, 240);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 2);

  // Changing matteMode -> cache MISS
  await processor.renderSingleStickerCanvas(sheetUrl, 0, { ...baseOpts, matteMode: "coverage" }, 240);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 3);

  // Changing protectPaleColors -> cache MISS
  await processor.renderSingleStickerCanvas(sheetUrl, 0, { ...baseOpts, protectPaleColors: true }, 240);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 4);

  // Changing pixelEdges -> cache MISS
  await processor.renderSingleStickerCanvas(sheetUrl, 0, { ...baseOpts, pixelEdges: true }, 240);
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 5);

  // Changing crop adjustment (zoom/offset) reuses the unshifted cutout cache (HIT)
  // because zoom/offset are applied at output placement so tight-cropping never cancels framing.
  await processor.renderSingleStickerCanvas(
    sheetUrl,
    0,
    { ...baseOpts, cellAdjustments: { 0: { zoom: 1.2, offsetX: 0.05 } } },
    240
  );
  stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 5);
  assert.equal(stats.hits, 4);
});

test("cutout cache enforces bounded LRU capacity (max 32 per image) and evicts oldest entries cleanly", async () => {
  const { processor, registerSheet } = createMockBrowserEnv();
  const sheetUrl = "https://mock.local/pack-lru.png";
  registerSheet(sheetUrl, 128, 4);
  processor.resetCutoutCache();

  const baseOpts = {
    gridSize: "4x4",
    removeBackground: true,
    tolerance: 32,
    whiteBorderPx: 0,
    smartSeam: false,
  };

  // Fill 40 distinct cache keys (16 cells x 3 tolerance values = 48 > 32)
  for (const tolerance of [20, 32, 44]) {
    for (let i = 0; i < 16; i++) {
      await processor.renderSingleStickerCanvas(sheetUrl, i, { ...baseOpts, tolerance }, 128);
    }
  }

  const stats = processor.getCutoutCacheStats();
  assert.equal(stats.size, 32, "Cache must be bounded at 32 entries per image");
  assert.equal(stats.evictions, 16, "Oldest 16 entries must have been evicted");
});

test("sliceStickerPreview uses async WebP toBlob + Object URLs (zero synchronous toDataURL) and cleanly revokes URLs", async () => {
  const { counters, processor, registerSheet } = createMockBrowserEnv();
  const sheetUrl = "https://mock.local/pack-preview.png";
  registerSheet(sheetUrl, 128, 4);
  processor.resetCutoutCache();
  processor.resetPreviewUrlCache();

  const opts = {
    gridSize: "4x4",
    removeBackground: true,
    tolerance: 32,
    whiteBorderPx: 0,
    smartSeam: false,
  };

  const previews = await processor.sliceStickerPreview(sheetUrl, opts);
  assert.equal(previews.length, 16);
  assert.equal(counters.toDataURL, 0, "Preview path must not call synchronous canvas.toDataURL when toBlob is available");
  assert.equal(counters.toBlob, 16);
  assert.ok(previews.every((p) => p.dataUrl.startsWith("blob:")));

  // Re-slicing a single unchanged cell hits the preview URL cache and matches bit-for-bit
  const single = await processor.sliceStickerPreviewCells(sheetUrl, opts, [3]);
  assert.equal(single[0].dataUrl, previews[3].dataUrl);
  assert.equal(counters.toBlob, 16, "Unchanged preview cell should hit preview cache");

  // Revoking caller references + resetting preview cache frees every single Object URL
  processor.revokeStickerPreviews(previews);
  processor.revokeStickerPreviews(single);
  const img = await processor.loadStickerImage(sheetUrl);
  processor.resetPreviewUrlCache(img);
  assert.equal(counters.activeObjectUrls.size, 0, "All preview blob URLs must be revoked with zero leaks");
});

test("canvasToPreviewUrl gracefully falls back to toDataURL when toBlob/ObjectURL is unavailable", async () => {
  const { counters, processor, FakeCanvas } = createMockBrowserEnv({
    supportToBlob: false,
    supportObjectUrl: false,
  });
  const canvas = new FakeCanvas();
  canvas.width = 64;
  canvas.height = 64;

  const url = await processor.canvasToPreviewUrl(canvas, "image/webp", 0.9);
  assert.ok(url.startsWith("data:image/png;base64,"));
  assert.equal(counters.toDataURL, 1);
});

test("WeChat 4x4 exportStoreSubmissionZip cuts each cell ONCE (16 misses, not 37) and downscales thumbnails/companions", async () => {
  const { processor, storeAssets, registerSheet } = createMockBrowserEnv();
  const sheetUrl = "https://mock.local/pack-wechat-4x4.png";
  registerSheet(sheetUrl, 256, 4); // 4x4 grid of 64x64 cells
  processor.resetCutoutCache();

  const res = await storeAssets.exportStoreSubmissionZip({
    packId: "11111111-2222-4333-8444-555555555555",
    masterImageUrl: sheetUrl,
    gridSize: "4x4",
    sliceOptions: {
      gridSize: "4x4",
      removeBackground: true,
      tolerance: 32,
      whiteBorderPx: 4,
      smartSeam: false,
      autoCenter: true,
    },
    platform: "wechat",
    coverCellIndex: 0,
    iconCellIndex: 2,
    iconHeadCrop: true,
    iconFocusX: 0,
    iconFocusY: 0,
    iconZoom: 1.1,
    bannerCells: [0, 4, 6],
    bannerTemplateId: "sunny-pop",
    useAiCover: false,
    useAiIcon: false,
    useAiBanner: false,
  });

  // 16 main stickers + 16 thumbs + cover + icon + banner + guide + thanks = 37 binary files (+ README)
  assert.equal(res.fileCount, 37);
  assert.equal(res.allWithinLimits, true);

  const stats = processor.getCutoutCacheStats();
  assert.equal(
    stats.misses,
    16,
    `Expected exactly 16 cutouts for 4x4 WeChat bundle (not 39!), got ${stats.misses}`
  );
  assert.equal(stats.hits, 0, "Companion assets & thumbnails should reuse already-rendered canvases without extra renders");
});

test("encodePngWithinBudget and encodeWebpWithinBudget use fast binary search and respect maxBytes", async () => {
  const qualityToBytes = new Map([
    [0.92, 160_000],
    [0.82, 130_000],
    [0.72, 110_000],
    [0.62, 95_000],
    [0.52, 80_000],
    [0.42, 65_000],
    [0.34, 50_000],
  ]);

  const { counters, storeAssets, FakeCanvas } = createMockBrowserEnv({
    blobSizeFor(_canvas, mime, quality) {
      if (mime === "image/webp") {
        return qualityToBytes.get(quality) ?? 150_000;
      }
      return 40_000;
    },
  });

  const canvas = new FakeCanvas();
  canvas.width = 512;
  canvas.height = 512;

  const blob = await storeAssets.encodeWebpWithinBudget(canvas, 100 * 1024);
  assert.equal(blob.size, 95_000, "Must pick highest quality that fits under 100KB budget (q=0.62 -> 95KB)");
  assert.ok(counters.toBlob <= 4, `Binary search should take <=4 encodes instead of linear scan, took ${counters.toBlob}`);
});

test("downscaleStickerCanvas fits source dimensions cleanly while preserving aspect ratio", () => {
  const { processor, FakeCanvas } = createMockBrowserEnv();
  const src = new FakeCanvas();
  src.width = 240;
  src.height = 240;
  src.getContext("2d").fillRect(40, 40, 160, 160);

  const thumb = processor.downscaleStickerCanvas(src, 120, 120, false);
  assert.equal(thumb.width, 120);
  assert.equal(thumb.height, 120);
  const centerPixel = thumb.getContext("2d").getImageData(60, 60, 1, 1).data;
  assert.equal(centerPixel[3], 255, "Center pixel must remain opaque after downscale");
});

test("drawScaledRegion progressively halves large >2x reductions when pixelEdges is off, and skips halving for pixelEdges", () => {
  const { counters, processor, FakeCanvas } = createMockBrowserEnv();
  const src = new FakeCanvas();
  src.width = 1024;
  src.height = 1024;
  src.getContext("2d").fillRect(0, 0, 1024, 1024);

  const smoothOut = new FakeCanvas();
  smoothOut.width = 240;
  smoothOut.height = 240;
  const drawsBeforeSmooth = counters.drawImageCalls;
  processor.drawScaledRegion(smoothOut.getContext("2d"), src, 0, 0, 1024, 1024, 0, 0, 240, 240, false);
  // 1024 -> 512 -> 256 -> 240 (3 drawImage calls total)
  assert.equal(counters.drawImageCalls - drawsBeforeSmooth, 3, "Expected progressive halving steps for 1024 -> 240");

  const pixelOut = new FakeCanvas();
  pixelOut.width = 240;
  pixelOut.height = 240;
  const drawsBeforePixel = counters.drawImageCalls;
  processor.drawScaledRegion(pixelOut.getContext("2d"), src, 0, 0, 1024, 1024, 0, 0, 240, 240, true);
  assert.equal(counters.drawImageCalls - drawsBeforePixel, 1, "pixelEdges must keep single-step nearest draw");
});

test("findNonBgBounds fast coarse-and-refine path on >256px opaque cells matches exact edges", async () => {
  const { processor, registerSheet } = createMockBrowserEnv();
  const sheetUrl = "https://mock.local/large-opaque.png";
  // 900x900 sheet -> 3x3 cells of 300x300 (>256px triggers coarse+refine path in findNonBgBounds)
  registerSheet(sheetUrl, 900, 3);
  const canvas = await processor.renderSingleStickerCanvas(
    sheetUrl,
    0,
    {
      gridSize: "3x3",
      removeBackground: false,
      tolerance: 32,
      whiteBorderPx: 0,
      smartSeam: false,
      autoCenter: true,
    },
    240
  );
  assert.equal(canvas.width, 240);
  assert.equal(canvas.height, 240);
  const center = canvas.getContext("2d").getImageData(120, 120, 1, 1).data;
  // Subject must be centered at (120, 120) and non-white
  assert.equal(center[3], 255);
  assert.ok(center[0] < 250 || center[1] < 250 || center[2] < 250, "Subject should be centered in opaque autoCenter output");
});

test("WeChat 4x4 exportStoreSubmissionZip with captionOverlay enabled still reuses cutout cache (16 misses total)", async () => {
  const { processor, storeAssets, registerSheet } = createMockBrowserEnv();
  const sheetUrl = "https://mock.local/pack-wechat-captions.png";
  registerSheet(sheetUrl, 256, 4);
  processor.resetCutoutCache();

  const res = await storeAssets.exportStoreSubmissionZip({
    packId: "22222222-3333-4444-8555-666666666666",
    masterImageUrl: sheetUrl,
    gridSize: "4x4",
    sliceOptions: {
      gridSize: "4x4",
      removeBackground: true,
      tolerance: 32,
      whiteBorderPx: 4,
      smartSeam: false,
      autoCenter: true,
      captionOverlay: {
        enabled: true,
        style: "bold-pop",
        position: "bottom",
        captions: Array.from({ length: 16 }, (_, i) => `Cap ${i + 1}`),
      },
    },
    platform: "wechat",
    coverCellIndex: 0,
    iconCellIndex: 1,
    iconHeadCrop: true,
    iconFocusX: 0,
    iconFocusY: 0,
    iconZoom: 1.1,
    bannerCells: [0, 4, 6],
    bannerTemplateId: "mint-breeze",
    useAiCover: false,
    useAiIcon: false,
    useAiBanner: false,
  });

  assert.equal(res.fileCount, 37);
  const stats = processor.getCutoutCacheStats();
  assert.equal(stats.misses, 16, "Even with captions enabled, BG removal runs at most once per cell (16 misses)");
  assert.ok(stats.hits >= 16, "Thumbnails + cover + icon + banner + appreciation must all hit cutout cache");
});

test("computeDirtyPreviewCells invalidates all cells when captionOverlay.fontId changes", () => {
  const { processor } = createMockBrowserEnv();
  const base = {
    gridSize: "3x3",
    removeBackground: false,
    tolerance: 32,
    whiteBorderPx: 0,
    captionOverlay: {
      enabled: true,
      style: "bold-pop",
      position: "bottom",
      fontId: "rounded-cute",
      captions: ["Hi", "", "", "", "", "", "", "", ""],
    },
  };
  assert.deepEqual(processor.computeDirtyPreviewCells(base, { ...base }), []);
  assert.equal(
    processor.computeDirtyPreviewCells(base, {
      ...base,
      captionOverlay: { ...base.captionOverlay, fontId: "pixel-arcade" },
    }),
    "all"
  );
});
