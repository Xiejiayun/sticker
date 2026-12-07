import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as matte from '../src/lib/slicer/matte.ts';
import * as order from '../src/lib/slicer/order.ts';
import * as direction from '../src/lib/slicer/text-direction.ts';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../src/lib/slicer/sticker-processor.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const mod = { exports: {} };
compileFunction(compiled, ["require", "module", "exports"])(
  (id) => {
    if (id === "jszip") return require("jszip");
    if (id === "./grid") return {};
    if (id === './matte') return matte;
    if (id === './order') return order;
    if (id === './text-direction') return direction;
    throw new Error(`Unexpected import: ${id}`);
  },
  mod,
  mod.exports
);

const { computeDirtyPreviewCells, getExportPresetDimensions } = mod.exports;

test("export preset dimensions and extensions match IM platform specs", () => {
  assert.deepEqual(getExportPresetDimensions("original"), { width: null, height: null, ext: "png" });
  assert.deepEqual(getExportPresetDimensions("wechat"), { width: 240, height: 240, ext: "png" });
  assert.deepEqual(getExportPresetDimensions("telegram"), { width: 512, height: 512, ext: "png" });
  assert.deepEqual(getExportPresetDimensions("whatsapp"), { width: 512, height: 512, ext: "webp" });
  assert.deepEqual(getExportPresetDimensions("line"), { width: 370, height: 320, ext: "png" });
  assert.deepEqual(getExportPresetDimensions("kakaotalk"), { width: 360, height: 360, ext: "png" });
  assert.deepEqual(getExportPresetDimensions("imessage"), { width: 408, height: 408, ext: "png" });
  assert.deepEqual(getExportPresetDimensions("discord"), { width: 128, height: 128, ext: "png" });
});

test("computeDirtyPreviewCells isolates single-cell edits and triggers full re-slice on global changes", () => {
  const base = {
    gridSize: "4x4",
    matteMode: "classic",
    protectPaleColors: false,
    pixelEdges: false,
    removeBackground: true,
    tolerance: 32,
    whiteBorderPx: 4,
    smartSeam: false,
    autoCenter: false,
    cellAdjustments: {},
    captionOverlay: {
      enabled: true,
      style: "bold-pop",
      position: "bottom",
      captions: Array.from({ length: 16 }, (_, i) => `c${i}`),
    },
  };

  assert.equal(computeDirtyPreviewCells(null, base), "all");
  assert.deepEqual(computeDirtyPreviewCells(base, { ...base }), []);

  // Editing one cell's adjustment re-renders ONLY that cell.
  const cell5Edited = {
    ...base,
    cellAdjustments: { 5: { tolerance: 48, whiteBorderPx: 8 } },
  };
  assert.deepEqual(computeDirtyPreviewCells(base, cell5Edited), [5]);

  // Editing one cell's overlay caption re-renders ONLY that cell.
  const nextCaptions = [...base.captionOverlay.captions];
  nextCaptions[11] = "updated";
  const captionEdited = {
    ...base,
    captionOverlay: { ...base.captionOverlay, captions: nextCaptions },
  };
  assert.deepEqual(computeDirtyPreviewCells(base, captionEdited), [11]);

  // Global setting changes re-render all cells.
  assert.equal(computeDirtyPreviewCells(base, { ...base, tolerance: 40 }), "all");
  assert.equal(computeDirtyPreviewCells(base, { ...base, whiteBorderPx: 10 }), "all");
  assert.equal(computeDirtyPreviewCells(base, { ...base, removeBackground: false }), "all");
  assert.equal(computeDirtyPreviewCells(base, { ...base, matteMode: "coverage" }), "all");
  assert.equal(
    computeDirtyPreviewCells(base, {
      ...base,
      captionOverlay: { ...base.captionOverlay, position: "top" },
    }),
    "all"
  );
});
