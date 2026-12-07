/**
 * Pure helper utilities for reordering sliced stickers on the export workbench.
 * Keeps `cellIndex` (0..count-1 in the master sheet) cleanly separated from
 * `displayPosition` (0..count-1 in the user's arranged export sequence).
 */

export function defaultStickerOrder(count: number): number[] {
  const safeCount = Math.max(0, Math.floor(count));
  return Array.from({ length: safeCount }, (_, i) => i);
}

/**
 * Validates and normalizes an optional custom order into a strict permutation
 * of `0..count-1`. Falls back to the natural order if missing or malformed.
 */
export function normalizeStickerOrder(
  order: readonly number[] | null | undefined,
  count: number
): number[] {
  const safeCount = Math.max(0, Math.floor(count));
  if (!order || order.length !== safeCount) {
    return defaultStickerOrder(safeCount);
  }
  const seen = new Uint8Array(safeCount);
  const result = new Array<number>(safeCount);
  for (let i = 0; i < safeCount; i++) {
    const idx = order[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= safeCount || seen[idx]) {
      return defaultStickerOrder(safeCount);
    }
    seen[idx] = 1;
    result[i] = idx;
  }
  return result;
}

/**
 * Moves the item at `fromPosition` to `toPosition` (insertion shift semantics,
 * matching standard drag-and-drop list/grid reordering).
 */
export function moveStickerInOrder(
  order: readonly number[],
  fromPosition: number,
  toPosition: number
): number[] {
  const len = order.length;
  if (
    !Number.isInteger(fromPosition) ||
    !Number.isInteger(toPosition) ||
    fromPosition < 0 ||
    fromPosition >= len ||
    toPosition < 0 ||
    toPosition >= len ||
    fromPosition === toPosition
  ) {
    return [...order];
  }
  const next = [...order];
  const [moved] = next.splice(fromPosition, 1);
  next.splice(toPosition, 0, moved);
  return next;
}

export function isDefaultStickerOrder(order: readonly number[]): boolean {
  for (let i = 0; i < order.length; i++) {
    if (order[i] !== i) return false;
  }
  return true;
}

/**
 * Returns the 0-based display position of a given master `cellIndex` within `order`,
 * falling back to `cellIndex` if not found.
 */
export function displayPositionOfCell(
  order: readonly number[],
  cellIndex: number
): number {
  const pos = order.indexOf(cellIndex);
  return pos >= 0 ? pos : cellIndex;
}
