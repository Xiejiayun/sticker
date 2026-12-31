import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as matte from "../src/lib/slicer/matte.ts";
import * as order from "../src/lib/slicer/order.ts";
import * as direction from "../src/lib/slicer/text-direction.ts";
import * as grid from "../src/lib/slicer/grid.ts";
import * as platformSpecs from "../src/lib/slicer/platform-specs.ts";
import * as pngEncoder from "../src/lib/slicer/png-encoder.ts";
import { createCopy } from "../src/i18n/copy.ts";
import { errorCopy, localizeApiError } from "../src/i18n/errors.ts";
import { supportedLocales } from "../src/i18n/locales.ts";
import {
  clearPendingGeneration,
  computeGenerationPayloadFingerprint,
  readPendingGeneration,
  savePendingGeneration,
} from "../src/lib/studio-draft.ts";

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

function createSlicerTestEnv(options = {}) {
  const counters = {
    recoverCoverageCalls: 0,
    toBlob: 0,
    createObjectURL: 0,
    revokeObjectURL: 0,
    activeObjectUrls: new Set(),
  };

  const wrappedMatte = {
    ...matte,
    recoverCoverage(...args) {
      counters.recoverCoverageCalls++;
      return matte.recoverCoverage(...args);
    },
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
      this._width = 0;
      this._height = 0;
      this._pixels = new Uint8ClampedArray(0);
      this._ctx = new FakeContext(this);
    }
    get width() {
      return this._width;
    }
    set width(v) {
      this._width = Math.max(0, Math.floor(Number(v) || 0));
      this._pixels = new Uint8ClampedArray(this._width * this._height * 4);
    }
    get height() {
      return this._height;
    }
    set height(v) {
      this._height = Math.max(0, Math.floor(Number(v) || 0));
      this._pixels = new Uint8ClampedArray(this._width * this._height * 4);
    }
    getContext() {
      return this._ctx;
    }
    toBlob(cb, mime = "image/png", quality) {
      counters.toBlob++;
      const outMime = options.forceMime ?? mime;
      const size = options.blobSizeFor
        ? options.blobSizeFor(this, outMime, quality)
        : Math.max(16, Math.round((this._width * this._height) / 16));
      cb(new Blob([new Uint8Array(size)], { type: outMime }));
    }
    toDataURL(mime = "image/png") {
      return `data:${mime};base64,AA==`;
    }
  }

  class FakeContext {
    constructor(canvas) {
      this.canvas = canvas;
      this.fillStyle = "#ffffff";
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
    quadraticCurveTo() {}
    bezierCurveTo() {}
    arc() {}
    ellipse() {}
    fill() {}
    createLinearGradient() {
      return { addColorStop() {} };
    }
    fillRect(x, y, w, h) {
      const cw = this.canvas._width;
      const ch = this.canvas._height;
      const data = this.canvas._pixels;
      for (let py = Math.max(0, Math.floor(y)); py < Math.min(ch, Math.ceil(y + h)); py++) {
        for (let px = Math.max(0, Math.floor(x)); px < Math.min(cw, Math.ceil(x + w)); px++) {
          const o = (py * cw + px) * 4;
          data[o] = 255;
          data[o + 1] = 255;
          data[o + 2] = 255;
          data[o + 3] = 255;
        }
      }
    }
    drawImage(src, ...args) {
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

  const imageRegistry = new Map();
  class FakeImage {
    constructor() {
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this._pixels = null;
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
          this.onerror?.(new Error(`Missing image: ${val}`));
          return;
        }
        this.naturalWidth = spec.width;
        this.naturalHeight = spec.height;
        this._pixels = spec.pixels;
        this.onload?.();
      });
    }
  }

  let blobId = 1;
  const FakeURL = {
    createObjectURL() {
      counters.createObjectURL++;
      const url = `blob:test/${blobId++}`;
      counters.activeObjectUrls.add(url);
      return url;
    },
    revokeObjectURL(url) {
      counters.revokeObjectURL++;
      counters.activeObjectUrls.delete(url);
    },
  };

  function registerSheet(url, side, dims) {
    const pixels = new Uint8ClampedArray(side * side * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 255;
      pixels[i + 1] = 255;
      pixels[i + 2] = 255;
      pixels[i + 3] = 255;
    }
    const cellW = Math.floor(side / dims);
    const cellH = Math.floor(side / dims);
    const margin = Math.max(6, Math.floor(cellW * 0.22));
    for (let r = 0; r < dims; r++) {
      for (let c = 0; c < dims; c++) {
        for (let y = r * cellH + margin; y < (r + 1) * cellH - margin; y++) {
          for (let x = c * cellW + margin; x < (c + 1) * cellW - margin; x++) {
            const o = (y * side + x) * 4;
            pixels[o] = 200;
            pixels[o + 1] = 60;
            pixels[o + 2] = 90;
            pixels[o + 3] = 255;
          }
        }
      }
    }
    imageRegistry.set(url, { width: side, height: side, pixels });
  }

  const globals = {
    document: { createElement: (tag) => (tag === "canvas" ? new FakeCanvas() : null) },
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
      "./matte": wrappedMatte,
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

  return { counters, processor, storeAssets, registerSheet, imageRegistry, FakeCanvas };
}

function decodePngRgba(pngBytes) {
  // Verify PNG signature
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) assert.equal(pngBytes[i], sig[i], "PNG signature mismatch");

  let pos = 8;
  let width = 0;
  let height = 0;
  const idatParts = [];
  while (pos < pngBytes.length) {
    const len =
      ((pngBytes[pos] << 24) | (pngBytes[pos + 1] << 16) | (pngBytes[pos + 2] << 8) | pngBytes[pos + 3]) >>> 0;
    const type = String.fromCharCode(
      pngBytes[pos + 4],
      pngBytes[pos + 5],
      pngBytes[pos + 6],
      pngBytes[pos + 7]
    );
    const data = pngBytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
      height = ((data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7]) >>> 0;
      assert.equal(data[8], 8);
      assert.equal(data[9], 6);
    } else if (type === "IDAT") {
      idatParts.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const rowBytes = width * 4;
  const out = new Uint8ClampedArray(width * height * 4);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (rowBytes + 1)];
    const srcOff = y * (rowBytes + 1) + 1;
    const dstOff = y * rowBytes;
    const prevOff = (y - 1) * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const f = raw[srcOff + i];
      const a = i >= 4 ? out[dstOff + i - 4] : 0;
      const b = y > 0 ? out[prevOff + i] : 0;
      const c = y > 0 && i >= 4 ? out[prevOff + i - 4] : 0;
      let val = f;
      if (filter === 1) val = (f + a) & 0xff;
      else if (filter === 2) val = (f + b) & 0xff;
      else if (filter === 3) val = (f + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (f + paeth(a, b, c)) & 0xff;
      out[dstOff + i] = val;
    }
  }
  return { width, height, data: out };
}

test("smoothDist cache hits across whiteBorderPx slider drags and recoverCoverage does NOT re-run on zoom/offset drags", async () => {
  const { counters, processor, registerSheet } = createSlicerTestEnv();
  const sheetUrl = "https://mock.local/slider-perf.png";
  registerSheet(sheetUrl, 192, 3); // 3x3 of 64x64 cells
  processor.resetCutoutCache();

  const baseOpts = {
    gridSize: "3x3",
    removeBackground: true,
    matteMode: "coverage",
    tolerance: 32,
    whiteBorderPx: 4,
    smartSeam: false,
    autoCenter: true,
  };

  // First render with whiteBorderPx = 4 computes recoverCoverage once + smoothDist once
  await processor.renderSingleStickerCanvas(sheetUrl, 0, baseOpts, 240);
  assert.equal(counters.recoverCoverageCalls, 1, "Initial coverage render should invoke recoverCoverage once");
  let distStats = processor.getSmoothDistCacheStats();
  assert.equal(distStats.computations, 1, "Initial whiteBorder render should compute smoothDist once");

  // Dragging whiteBorderPx across multiple radii reuses cached smoothDist (0 extra EDT computations!)
  for (const whiteBorderPx of [6, 10, 14, 18, 22]) {
    await processor.renderSingleStickerCanvas(sheetUrl, 0, { ...baseOpts, whiteBorderPx }, 240);
  }
  distStats = processor.getSmoothDistCacheStats();
  assert.equal(distStats.computations, 1, "Changing whiteBorderPx must reuse cached smoothDist instead of recomputing EDT");
  assert.ok(distStats.hits >= 5, `Expected >=5 smoothDist cache hits, got ${distStats.hits}`);
  assert.equal(counters.recoverCoverageCalls, 1, "whiteBorderPx drag must not re-run recoverCoverage");

  // Dragging zoom / offsetX / offsetY in coverage mode must NOT re-run recoverCoverage!
  for (const adj of [
    { zoom: 1.1, offsetX: 0.04, offsetY: -0.03 },
    { zoom: 1.25, offsetX: -0.05, offsetY: 0.02 },
    { zoom: 0.9, offsetX: 0.08, offsetY: 0.05 },
  ]) {
    await processor.renderSingleStickerCanvas(
      sheetUrl,
      0,
      { ...baseOpts, cellAdjustments: { 0: adj } },
      240
    );
  }
  assert.equal(
    counters.recoverCoverageCalls,
    1,
    "Dragging zoom/offsetX/offsetY in coverage mode must reuse cached base cutout without re-running recoverCoverage"
  );
});

test("a late image failure cannot evict a newer load of the same URL", async () => {
  const { processor, registerSheet } = createSlicerTestEnv();
  const url = "https://mock.local/recovered.png";
  const pending = processor.loadStickerImage(url);
  assert.equal(processor.loadStickerImage(url), pending);
  processor.clearImageCache();

  // The first load has already queued its error. A fresh load now has valid data.
  registerSheet(url, 90, 3);
  const fresh = processor.loadStickerImage(url);
  assert.notEqual(fresh, pending);
  await assert.rejects(pending, /Failed to load image/);
  assert.equal((await fresh).naturalWidth, 90);
  assert.equal(processor.loadStickerImage(url), fresh);
  processor.clearImageCache();
});

test("late preview batches cannot repopulate an evicted sheet or disturb its replacement", async () => {
  const { counters, processor, registerSheet, FakeCanvas } = createSlicerTestEnv();
  const url = "https://mock.local/replaced-sheet.png";
  registerSheet(url, 90, 3);
  const opts = { gridSize: "3x3", removeBackground: true, tolerance: 32, whiteBorderPx: 0 };
  const held = Promise.withResolvers();
  const encode = FakeCanvas.prototype.toBlob;
  FakeCanvas.prototype.toBlob = function (done, ...args) {
    FakeCanvas.prototype.toBlob = encode;
    held.resolve(() => encode.call(this, done, ...args));
  };

  const pending = processor.sliceStickerPreviewCells(url, opts, [0, 1]);
  const resume = await held.promise;
  for (let i = 0; i < 5; i++) {
    const other = `https://mock.local/evict-${i}.png`;
    registerSheet(other, 90, 3);
    await processor.loadStickerImage(other);
  }
  const fresh = await processor.sliceStickerPreviewCells(url, opts, [0]);
  resume();
  const stale = await pending;
  const again = await processor.sliceStickerPreviewCells(url, opts, [0]);
  assert.equal(again[0].dataUrl, fresh[0].dataUrl);
  assert.notEqual(stale[0].dataUrl, fresh[0].dataUrl);
  assert.ok(stale.every(cell => counters.activeObjectUrls.has(cell.dataUrl)));

  processor.revokeStickerPreviews(stale);
  assert.deepEqual([...counters.activeObjectUrls], [fresh[0].dataUrl]);
  assert.equal(processor.getCutoutCacheStats().size, 1);
  processor.revokeStickerPreviews(fresh);
  processor.revokeStickerPreviews(again);
  processor.clearImageCache();
  await Promise.resolve();
  assert.equal(processor.getCutoutCacheStats().size, 0);
  assert.equal(counters.activeObjectUrls.size, 0);
  assert.equal(counters.createObjectURL, counters.revokeObjectURL);
});

test("imageCache eviction properly revokes cached Blob URLs with zero refCount leaks", async () => {
  const { counters, processor, registerSheet } = createSlicerTestEnv();
  const opts = {
    gridSize: "3x3",
    removeBackground: false,
    tolerance: 32,
    whiteBorderPx: 0,
  };

  // Load and slice 6 distinct sheets (MAX_IMAGE_CACHE = 5 -> sheet 0 is evicted when sheet 5 loads).
  const callerPreviews = [];
  for (let i = 0; i < 6; i++) {
    const url = `https://mock.local/sheet-evict-${i}.png`;
    registerSheet(url, 90, 3);
    const cells = await processor.sliceStickerPreviewCells(url, opts, [0, 1]);
    callerPreviews.push(cells);
  }

  // Release all caller-held refs for sheet 0 (already evicted from imageCache)
  processor.revokeStickerPreviews(callerPreviews[0]);
  // Flush microtasks so evictCachedImage's .then() callback completes
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Verify sheet 0's 2 blob URLs are completely revoked from activeObjectUrls
  for (const item of callerPreviews[0]) {
    assert.equal(
      counters.activeObjectUrls.has(item.dataUrl),
      false,
      `Evicted image's Blob URL ${item.dataUrl} must be revoked once caller releases its ref`
    );
  }

  // Release remaining caller refs & clear caches -> 0 active Object URLs remain
  for (let i = 1; i < callerPreviews.length; i++) {
    processor.revokeStickerPreviews(callerPreviews[i]);
  }
  processor.clearImageCache();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(counters.activeObjectUrls.size, 0, "Clearing imageCache must leave zero leaked Blob URLs");
});

test("WebP export rejects PNG fallback bytes instead of silently emitting PNG as .webp", async () => {
  const { processor, storeAssets, FakeCanvas } = createSlicerTestEnv({
    forceMime: "image/png", // Simulates Safari/browser falling back from image/webp to image/png
  });
  const canvas = new FakeCanvas();
  canvas.width = 512;
  canvas.height = 512;

  await assert.rejects(
    () => storeAssets.encodeWebpWithinBudget(canvas, 100 * 1024),
    /WebP export is not supported/
  );
  await assert.rejects(
    () => processor.encodeCanvasToWhatsappWebp(canvas),
    /WebP export is not supported/
  );
});

test("png-encoder adaptive row filter selection round-trips bit-for-bit losslessly", async () => {
  const width = 48;
  const height = 48;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      // Mix of flat regions, vertical gradients, horizontal gradients, and alpha transitions
      if (y < 16) {
        rgba[o] = 250;
        rgba[o + 1] = 200;
        rgba[o + 2] = 120;
        rgba[o + 3] = 255;
      } else if (y < 32) {
        rgba[o] = (x * 5) & 0xff;
        rgba[o + 1] = (y * 7) & 0xff;
        rgba[o + 2] = ((x + y) * 3) & 0xff;
        rgba[o + 3] = x < 8 || x > 40 ? 0 : 220;
      } else {
        rgba[o] = (x * 13 + y * 9) & 0xff;
        rgba[o + 1] = (255 - x * 4) & 0xff;
        rgba[o + 2] = (y * 11) & 0xff;
        rgba[o + 3] = (x * 5 + y * 3) & 0xff;
      }
    }
  }

  const blob = await pngEncoder.encodeLosslessPng({ width, height, data: rgba });
  assert.equal(blob.type, "image/png");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const decoded = decodePngRgba(bytes);

  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.data.length, rgba.length);
  for (let i = 0; i < rgba.length; i++) {
    assert.equal(decoded.data[i], rgba[i], `Pixel byte mismatch at offset ${i}`);
  }
});

test("studio-draft pendingGeneration invalidates stale clientRequestId when inputs change while preserving backward compatibility", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const baseInput = {
    userPrompt: "orange tabby cat",
    styleId: "chibi-handdrawn",
    themeId: "daily-essentials",
    gridSize: "3x3",
    captionMode: "en",
    captionFontId: "auto",
    poseVariant: 0,
    references: [{ url: "https://sticker.example/media/refs/u1/abc.webp", role: "character" }],
    lockedAnchorUrl: null,
  };
  const fp1 = computeGenerationPayloadFingerprint(baseInput);
  const fpChangedPrompt = computeGenerationPayloadFingerprint({ ...baseInput, userPrompt: "blue shiba" });
  const fpChangedGrid = computeGenerationPayloadFingerprint({ ...baseInput, gridSize: "4x4" });
  const fpChangedAnchor = computeGenerationPayloadFingerprint({
    ...baseInput,
    lockedAnchorUrl: "https://sticker.example/media/refs/u1/anchor.webp",
  });
  assert.notEqual(fp1, fpChangedPrompt);
  assert.notEqual(fp1, fpChangedGrid);
  assert.notEqual(fp1, fpChangedAnchor);

  savePendingGeneration(
    {
      userId: "u1",
      clientRequestId: "req-1",
      packId: "pack-1",
      gridSize: "3x3",
      createdAt: 1000,
      payloadFingerprint: fp1,
    },
    storage
  );

  // Exact same fingerprint reuses pending record
  assert.equal(readPendingGeneration("u1", fp1, storage, 2000)?.clientRequestId, "req-1");
  // Reload recovery without expectedFingerprint still returns pending record
  assert.equal(readPendingGeneration("u1", undefined, storage, 2000)?.packId, "pack-1");
  // Changed input invalidates reuse (returns null so caller generates a fresh clientRequestId)
  assert.equal(readPendingGeneration("u1", fpChangedPrompt, storage, 2000), null);
  assert.equal(readPendingGeneration("u1", fpChangedGrid, storage, 2000), null);

  // Backward compatibility: legacy stored record without payloadFingerprint still loads
  savePendingGeneration(
    {
      userId: "u1",
      clientRequestId: "req-legacy",
      packId: "pack-legacy",
      gridSize: "3x3",
      createdAt: 1000,
    },
    storage
  );
  assert.equal(readPendingGeneration("u1", fp1, storage, 2000)?.clientRequestId, "req-legacy");

  clearPendingGeneration("u1", "pack-legacy", storage);
  assert.equal(readPendingGeneration("u1", fp1, storage, 2000), null);
});

test("localizeApiError / errorCopy maps all structured API error codes across all 12 locales", () => {
  const codes = [
    "UPSTREAM_TIMEOUT",
    "UPSTREAM_RATE_LIMITED",
    "UPSTREAM_CONTENT_POLICY",
    "UPSTREAM_UNAVAILABLE",
    "UPSTREAM_INVALID_IMAGE",
    "REFERENCE_MISSING",
    "ORIGIN_MISMATCH",
    "DUPLICATE_REQUEST",
    "INSUFFICIENT_CREDITS",
  ];
  const enMessages = JSON.parse(
    fs.readFileSync(new URL("../src/messages/en.json", import.meta.url), "utf8")
  );
  const enCopy = createCopy(enMessages);

  for (const locale of supportedLocales) {
    const catalog = JSON.parse(
      fs.readFileSync(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")
    );
    const copy = createCopy(catalog);
    for (const code of codes) {
      const fromArg = localizeApiError(copy, "Internal raw trace", "Fallback error", code);
      const fromObj = errorCopy(copy, { code, error: "Internal raw trace" }, "Fallback error");
      assert.equal(fromArg, fromObj, `${locale}/${code}: object code and explicit code must match`);
      assert.notEqual(fromArg, "Fallback error", `${locale}/${code}: must not fall back to generic error`);
      assert.ok(!fromArg.includes("Internal raw trace"), `${locale}/${code}: must not leak diagnostics`);
      if (locale !== "en") {
        assert.notEqual(
          fromArg,
          localizeApiError(enCopy, "Internal raw trace", "Fallback error", code),
          `${locale}/${code}: expected translated message rather than raw English`
        );
      }
    }
  }
});

test("errorCopy maps persisted DB FAILED errorMessage strings from AIProviderError & route abort without needing errorCode", () => {
  const persistedMessages = [
    [
      "Image generation timed out while waiting for the AI service. Please try again.",
      "UPSTREAM_TIMEOUT",
    ],
    [
      "Generation timed out or the connection was closed. Please try again.",
      "UPSTREAM_TIMEOUT",
    ],
    [
      "Generation timed out and credits were refunded",
      "UPSTREAM_TIMEOUT",
    ],
    [
      "The AI image service is temporarily rate-limited. Please wait a moment and try again.",
      "UPSTREAM_RATE_LIMITED",
    ],
    [
      "The request was blocked by the AI safety filter. Please adjust your prompt or reference image and try again.",
      "UPSTREAM_CONTENT_POLICY",
    ],
    [
      "The AI service returned an invalid or unreadable image response. Please try again.",
      "UPSTREAM_INVALID_IMAGE",
    ],
    [
      "The AI service rejected the generation parameters. Please try again or adjust your settings.",
      "UPSTREAM_BAD_REQUEST",
    ],
    [
      "The AI image service is temporarily unavailable. Please try again shortly.",
      "UPSTREAM_UNAVAILABLE",
    ],
  ];

  for (const locale of ["en", "zh", "ja", "ar"]) {
    const catalog = JSON.parse(
      fs.readFileSync(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")
    );
    const copy = createCopy(catalog);
    const genericFallback = "Generation Failed (Credits Auto-Refunded)";
    for (const [dbMessage, expectedCode] of persistedMessages) {
      const fromDbMessage = errorCopy(copy, dbMessage, genericFallback);
      const fromCode = errorCopy(copy, "", genericFallback, expectedCode);
      assert.equal(
        fromDbMessage,
        fromCode,
        `${locale}: persisted errorMessage ${JSON.stringify(dbMessage)} must map to same localized copy as ${expectedCode}`
      );
      assert.notEqual(
        fromDbMessage,
        copy(genericFallback),
        `${locale}: persisted errorMessage must not collapse into generic fallback heading`
      );
    }
  }
});

test("computeSmartGridSeams adapts per-row seams and isolates interlocking neighbor spillover between cell 14 and cell 15", async () => {
  const { processor, imageRegistry } = createSlicerTestEnv();
  const side = 512; // 4x4 grid -> 128px per cell, nominal col 2/3 seam at x = 384
  const fillRect = (pixels, x0, y0, w, h, r, g, b, a = 255) => {
    for (let y = Math.max(0, y0); y < Math.min(side, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(side, x0 + w); x++) {
        const o = (y * side + x) * 4;
        pixels[o] = r;
        pixels[o + 1] = g;
        pixels[o + 2] = b;
        pixels[o + 3] = a;
      }
    }
  };

  // Case 1: Native-alpha sheet where rows 0..2 align tightly around x=384,
  // while row 3 has cell 15's white-and-blue shoe spilling left across x=384 to x=364.
  const url1 = "https://mock.local/row-spillover-native-alpha.png";
  const px1 = new Uint8ClampedArray(side * side * 4); // transparent background
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      fillRect(px1, c * 128 + 10, r * 128 + 12, 106, 100, 70, 110, 240, 255);
    }
  }
  fillRect(px1, 10, 396, 100, 100, 70, 110, 240, 255);
  fillRect(px1, 138, 396, 100, 100, 70, 110, 240, 255);
  // Cell 14 (green): x=[270..346], y=[396..500]
  fillRect(px1, 270, 396, 76, 104, 30, 150, 60, 255);
  // Cell 15 (red body + white shoe sticking left across nominal seam x=384 to x=364)
  fillRect(px1, 390, 400, 108, 96, 220, 40, 40, 255);
  fillRect(px1, 364, 456, 30, 36, 255, 255, 255, 255);
  imageRegistry.set(url1, { width: side, height: side, pixels: px1 });

  const img1 = await processor.loadStickerImage(url1);
  const seams1 = processor.computeSmartGridSeams(img1, "4x4");
  assert.ok(
    seams1.rowXBounds[3][3] > 346 && seams1.rowXBounds[3][3] < 364,
    `Row 3 col 2/3 seam should adapt into clean gap (346..364), got ${seams1.rowXBounds[3][3]}`
  );
  // Global seam stays near nominal x=384 for rows 0..2
  assert.ok(
    Math.abs(seams1.rowXBounds[0][3] - 384) <= 6,
    `Row 0 seam should stay near nominal 384, got ${seams1.rowXBounds[0][3]}`
  );

  const opts = {
    gridSize: "4x4",
    removeBackground: false,
    tolerance: 32,
    whiteBorderPx: 0,
    smartSeam: true,
    autoCenter: true,
    matteMode: "coverage",
  };
  const c14 = await processor.renderSingleStickerCanvas(url1, 14, opts, 240);
  const c15 = await processor.renderSingleStickerCanvas(url1, 15, opts, 240);
  const d14 = c14.getContext("2d").getImageData(0, 0, 240, 240).data;
  const d15 = c15.getContext("2d").getImageData(0, 0, 240, 240).data;
  let whiteIn14 = 0, whiteIn15 = 0;
  for (let o = 0; o < d14.length; o += 4) {
    if (d14[o + 3] > 128 && d14[o] > 240 && d14[o + 1] > 240 && d14[o + 2] > 240) whiteIn14++;
    if (d15[o + 3] > 128 && d15[o] > 240 && d15[o + 1] > 240 && d15[o + 2] > 240) whiteIn15++;
  }
  assert.equal(whiteIn14, 0, "Cell 14 must contain zero white shoe bleed from cell 15");
  assert.ok(whiteIn15 > 200, `Cell 15 must retain its protruding white shoe (${whiteIn15} px)`);

  // Case 2: Interlocking row 3 on opaque white background where no straight vertical cut exists
  // (cell 14 upper-right arm reaches x=378 at y=398..418; cell 15 lower-left blue shoe reaches x=360 at y=462..496).
  const url2 = "https://mock.local/interlocking-white-bg.png";
  const px2 = new Uint8ClampedArray(side * side * 4);
  px2.fill(255);
  for (let i = 0; i < 14; i++) {
    const c = i % 4, r = Math.floor(i / 4);
    fillRect(px2, c * 128 + 14, r * 128 + 14, 100, 100, 70, 110, 240, 255);
  }
  // Cell 14 (green) + protruding upper-right arm to x=378
  fillRect(px2, 270, 398, 80, 100, 30, 150, 60, 255);
  fillRect(px2, 345, 398, 33, 20, 30, 150, 60, 255);
  // Cell 15 (red) + protruding lower-left blue shoe to x=360
  fillRect(px2, 392, 400, 106, 98, 220, 40, 40, 255);
  fillRect(px2, 360, 462, 34, 34, 25, 110, 200, 255);
  imageRegistry.set(url2, { width: side, height: side, pixels: px2 });

  const opts2 = { ...opts, removeBackground: true };
  const ic14 = await processor.renderSingleStickerCanvas(url2, 14, opts2, 240);
  const ic15 = await processor.renderSingleStickerCanvas(url2, 15, opts2, 240);
  const id14 = ic14.getContext("2d").getImageData(0, 0, 240, 240).data;
  const id15 = ic15.getContext("2d").getImageData(0, 0, 240, 240).data;
  let blueIn14 = 0, greenIn14 = 0, blueIn15 = 0, greenIn15 = 0;
  for (let o = 0; o < id14.length; o += 4) {
    if (id14[o + 3] > 128) {
      if (id14[o + 2] > 160 && id14[o] < 60) blueIn14++;
      if (id14[o + 1] > 120 && id14[o] < 60) greenIn14++;
    }
    if (id15[o + 3] > 128) {
      if (id15[o + 2] > 160 && id15[o] < 60) blueIn15++;
      if (id15[o + 1] > 120 && id15[o] < 60) greenIn15++;
    }
  }
  assert.ok(greenIn14 > 5000, `Interlocking cell 14 must preserve green body (${greenIn14})`);
  assert.equal(blueIn14, 0, `Interlocking cell 14 must have zero blue shoe bleed (got ${blueIn14})`);
  assert.ok(blueIn15 > 400, `Interlocking cell 15 must retain protruding blue shoe (${blueIn15})`);
  assert.equal(greenIn15, 0, `Interlocking cell 15 must have zero green arm bleed (got ${greenIn15})`);
});

test("WeChat store specs, checklist, and ZIP export include appreciation guide (750x560) and thanks (750x750) by default and omit when toggled off", async () => {
  const wechat = platformSpecs.STORE_PLATFORM_SPECS.wechat;
  assert.deepEqual(
    { width: wechat.rewardGuide?.width, height: wechat.rewardGuide?.height, maxBytes: wechat.rewardGuide?.maxBytes },
    { width: 750, height: 560, maxBytes: 500 * 1024 }
  );
  assert.deepEqual(
    { width: wechat.rewardThanks?.width, height: wechat.rewardThanks?.height, maxBytes: wechat.rewardThanks?.maxBytes },
    { width: 750, height: 750, maxBytes: 500 * 1024 }
  );

  const checklistWith = platformSpecs.evaluatePlatformChecklist({
    platform: "wechat",
    stickerCount: 16,
    removeBackground: true,
    includeAppreciation: true,
  });
  const checklistWithout = platformSpecs.evaluatePlatformChecklist({
    platform: "wechat",
    stickerCount: 16,
    removeBackground: true,
    includeAppreciation: false,
  });
  assert.match(checklistWith.find((i) => i.id === "companions")?.labelEn ?? "", /appreciation images/i);
  assert.doesNotMatch(checklistWithout.find((i) => i.id === "companions")?.labelEn ?? "", /appreciation images/i);

  const recordedCanvases = new Map();
  const { storeAssets, registerSheet } = createSlicerTestEnv({
    blobSizeFor(canvas, mime) {
      recordedCanvases.set(`${canvas.width}x${canvas.height}:${mime}`, {
        width: canvas.width,
        height: canvas.height,
        mime,
      });
      return Math.min(40 * 1024, Math.max(512, Math.round((canvas.width * canvas.height) / 32)));
    },
  });
  const sheetUrl = "https://mock.local/wechat-appreciation.png";
  registerSheet(sheetUrl, 192, 3);

  const baseParams = {
    packId: "pack-wechat-appreciation",
    masterImageUrl: sheetUrl,
    gridSize: "3x3",
    sliceOptions: {
      gridSize: "3x3",
      removeBackground: true,
      matteMode: "coverage",
      tolerance: 32,
      whiteBorderPx: 0,
      smartSeam: false,
      autoCenter: true,
    },
    platform: "wechat",
    coverCellIndex: 0,
    iconCellIndex: 0,
    iconHeadCrop: true,
    iconFocusX: 0,
    iconFocusY: 0,
    iconZoom: 1.1,
    bannerCells: [0, 1, 2],
    bannerTemplateId: "sunny-pop",
    useAiCover: false,
    useAiIcon: false,
    useAiBanner: false,
  };

  // Default export includes both appreciation images + README entries
  const JSZip = require("jszip");
  const withResult = await storeAssets.exportStoreSubmissionZip(baseParams);
  assert.equal(withResult.allWithinLimits, true);
  // 9 main + 9 thumbs + cover + icon + banner + guide + thanks = 23 files
  assert.equal(withResult.fileCount, 23);
  const zipWith = await JSZip.loadAsync(await withResult.blob.arrayBuffer());
  assert.ok(zipWith.file("06_赞赏引导图_750x560.jpg"), "WeChat ZIP must include 06_赞赏引导图_750x560.jpg");
  assert.ok(zipWith.file("07_赞赏致谢图_750x750.jpg"), "WeChat ZIP must include 07_赞赏致谢图_750x750.jpg");
  assert.ok(recordedCanvases.has("750x560:image/jpeg"), "Guide image must be rendered at 750x560 JPEG");
  assert.ok(recordedCanvases.has("750x750:image/jpeg"), "Thanks image must be rendered at 750x750 JPEG");
  const readmeWith = await zipWith.file("投稿指南_README.txt").async("string");
  assert.match(readmeWith, /06_赞赏引导图_750x560\.jpg/);
  assert.match(readmeWith, /07_赞赏致谢图_750x750\.jpg/);

  // Toggling includeAppreciation=false omits both appreciation files and updates README
  const withoutResult = await storeAssets.exportStoreSubmissionZip({
    ...baseParams,
    includeAppreciation: false,
  });
  assert.equal(withoutResult.allWithinLimits, true);
  assert.equal(withoutResult.fileCount, 21);
  const zipWithout = await JSZip.loadAsync(await withoutResult.blob.arrayBuffer());
  assert.equal(zipWithout.file("06_赞赏引导图_750x560.jpg"), null);
  assert.equal(zipWithout.file("07_赞赏致谢图_750x750.jpg"), null);
  const readmeWithout = await zipWithout.file("投稿指南_README.txt").async("string");
  assert.doesNotMatch(readmeWithout, /06_赞赏引导图_750x560\.jpg/);
  assert.doesNotMatch(readmeWithout, /07_赞赏致谢图_750x750\.jpg/);
});
