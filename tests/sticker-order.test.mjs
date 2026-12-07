import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultStickerOrder,
  displayPositionOfCell,
  isDefaultStickerOrder,
  moveStickerInOrder,
  normalizeStickerOrder,
} from "../src/lib/slicer/order.ts";

test("defaultStickerOrder and isDefaultStickerOrder handle 3x3 and 4x4 grids", () => {
  const order9 = defaultStickerOrder(9);
  assert.deepEqual(order9, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(isDefaultStickerOrder(order9), true);

  const order16 = defaultStickerOrder(16);
  assert.equal(order16.length, 16);
  assert.equal(order16[15], 15);
  assert.equal(isDefaultStickerOrder(order16), true);

  assert.equal(isDefaultStickerOrder([1, 0, 2, 3, 4, 5, 6, 7, 8]), false);
});

test("moveStickerInOrder shifts items cleanly for both forward and backward moves", () => {
  const base = [0, 1, 2, 3, 4, 5, 6, 7, 8];

  // Move last item (#9 -> cell 8) to first position (#1)
  const movedFirst = moveStickerInOrder(base, 8, 0);
  assert.deepEqual(movedFirst, [8, 0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(base, [0, 1, 2, 3, 4, 5, 6, 7, 8], "Must not mutate input array");

  // Move first item to position 3
  const movedForward = moveStickerInOrder(base, 0, 3);
  assert.deepEqual(movedForward, [1, 2, 3, 0, 4, 5, 6, 7, 8]);

  // Move item 5 back to position 1
  const movedBackward = moveStickerInOrder(base, 5, 1);
  assert.deepEqual(movedBackward, [0, 5, 1, 2, 3, 4, 6, 7, 8]);

  // Out-of-bounds or no-op moves return a clean copy without throwing
  assert.deepEqual(moveStickerInOrder(base, 2, 2), base);
  assert.deepEqual(moveStickerInOrder(base, -1, 2), base);
  assert.deepEqual(moveStickerInOrder(base, 2, 99), base);
});

test("normalizeStickerOrder preserves valid permutations and falls back safely on malformed input", () => {
  const valid = [8, 7, 6, 5, 4, 3, 2, 1, 0];
  assert.deepEqual(normalizeStickerOrder(valid, 9), valid);

  // Missing / wrong length / duplicates / out of range -> safe default
  assert.deepEqual(normalizeStickerOrder(undefined, 9), defaultStickerOrder(9));
  assert.deepEqual(normalizeStickerOrder([0, 1, 2], 9), defaultStickerOrder(9));
  assert.deepEqual(normalizeStickerOrder([0, 0, 2, 3, 4, 5, 6, 7, 8], 9), defaultStickerOrder(9));
  assert.deepEqual(normalizeStickerOrder([0, 1, 2, 3, 4, 5, 6, 7, 9], 9), defaultStickerOrder(9));
  assert.deepEqual(normalizeStickerOrder([0, 1, 2, 3, 4, 5, 6, 7, -1], 9), defaultStickerOrder(9));
});

test("displayPositionOfCell maps master cell index to current display position", () => {
  const order = [4, 0, 2, 1, 3];
  assert.equal(displayPositionOfCell(order, 4), 0);
  assert.equal(displayPositionOfCell(order, 0), 1);
  assert.equal(displayPositionOfCell(order, 3), 4);
  assert.equal(displayPositionOfCell(order, 99), 99);
});
