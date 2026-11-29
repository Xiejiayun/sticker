import type { AnimationLoopMode, SpriteAlignMode } from "@/config/animations";

export interface AlphaBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FrameAlphaMetrics {
  bounds: AlphaBounds | null;
  visibleBounds?: AlphaBounds | null;
  centroidX: number;
  centroidY: number;
  mass: number;
  width: number;
  height: number;
  /** Low-res silhouette/luma map (side x side) for NCC registration */
  thumbSide: number;
  thumbAlpha: Float32Array;
  thumbLuma: Float32Array;
}

export interface FrameStabilizationTransform {
  dx: number;
  dy: number;
}

export interface ClipStabilizationPlan {
  transforms: FrameStabilizationTransform[];
  unionBounds: AlphaBounds;
  anchorX: number;
  anchorY: number;
}

const THUMB_SIDE = 48;

export function computeFrameAlphaMetrics(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold = 40
): FrameAlphaMetrics {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  let mass = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const a = rgba[(rowOff + x) * 4 + 3];
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        const w = a / 255;
        sumX += x * w;
        sumY += y * w;
        mass += w;
      }
    }
  }

  const bounds = maxX >= minX && maxY >= minY ? { minX, minY, maxX, maxY } : null;
  const centroidX = mass > 0 ? sumX / mass : width / 2;
  const centroidY = mass > 0 ? sumY / mass : height / 2;

  const thumbSide = THUMB_SIDE;
  const thumbAlpha = new Float32Array(thumbSide * thumbSide);
  const thumbLuma = new Float32Array(thumbSide * thumbSide);

  for (let ty = 0; ty < thumbSide; ty++) {
    const sy = Math.min(height - 1, Math.floor(((ty + 0.5) * height) / thumbSide));
    for (let tx = 0; tx < thumbSide; tx++) {
      const sx = Math.min(width - 1, Math.floor(((tx + 0.5) * width) / thumbSide));
      const o = (sy * width + sx) * 4;
      const a = rgba[o + 3] / 255;
      const idx = ty * thumbSide + tx;
      thumbAlpha[idx] = a;
      thumbLuma[idx] = a * (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
    }
  }

  return {
    bounds,
    centroidX,
    centroidY,
    mass,
    width,
    height,
    thumbSide,
    thumbAlpha,
    thumbLuma,
  };
}

/**
 * Estimates the integer shift (dx, dy) in full-resolution pixels needed to align
 * `cur` onto `ref` using weighted silhouette + luminance correlation on a 48x48 grid.
 */
export function estimateNccShift(
  ref: FrameAlphaMetrics,
  cur: FrameAlphaMetrics,
  maxShiftRatio = 0.16
): FrameStabilizationTransform {
  const side = ref.thumbSide;
  const maxShift = Math.max(2, Math.round(side * maxShiftRatio));

  // Initial guess from centroid alignment in thumb coordinates
  const scaleX = side / Math.max(1, ref.width);
  const scaleY = side / Math.max(1, ref.height);
  const guessTx = Math.round((ref.centroidX - cur.centroidX) * scaleX);
  const guessTy = Math.round((ref.centroidY - cur.centroidY) * scaleY);

  let bestScore = -Infinity;
  let bestTx = 0;
  let bestTy = 0;

  const minTx = Math.max(-maxShift, guessTx - Math.ceil(maxShift * 0.75));
  const maxTx = Math.min(maxShift, guessTx + Math.ceil(maxShift * 0.75));
  const minTy = Math.max(-maxShift, guessTy - Math.ceil(maxShift * 0.75));
  const maxTy = Math.min(maxShift, guessTy + Math.ceil(maxShift * 0.75));

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      let overlap = 0;
      let penalty = 0;
      for (let y = 0; y < side; y++) {
        const cy = y - ty;
        const rowRef = y * side;
        if (cy < 0 || cy >= side) {
          for (let x = 0; x < side; x++) {
            penalty += ref.thumbAlpha[rowRef + x] * 0.6;
          }
          continue;
        }
        const rowCur = cy * side;
        for (let x = 0; x < side; x++) {
          const cx = x - tx;
          const ra = ref.thumbAlpha[rowRef + x];
          if (cx < 0 || cx >= side) {
            penalty += ra * 0.6;
            continue;
          }
          const ca = cur.thumbAlpha[rowCur + cx];
          // Give slightly higher weight to the torso/center-bottom core to avoid arm-wave pull
          const coreWeight = y >= side * 0.25 && y <= side * 0.85 ? 1.25 : 0.85;
          const lumaSim = 1 - Math.abs(ref.thumbLuma[rowRef + x] - cur.thumbLuma[rowCur + cx]);
          overlap += ra * ca * (0.65 + 0.35 * lumaSim) * coreWeight;
          penalty += Math.abs(ra - ca) * 0.45 * coreWeight;
        }
      }

      // Mild regularizer toward zero shift to avoid noisy ties
      const reg = (tx * tx + ty * ty) * 0.015;
      const score = overlap - penalty - reg;
      if (score > bestScore) {
        bestScore = score;
        bestTx = tx;
        bestTy = ty;
      }
    }
  }

  return {
    dx: Math.round(bestTx / scaleX),
    dy: Math.round(bestTy / scaleY),
  };
}

/**
 * Computes cross-frame alignment offsets and the joint union bounding box across all active frames.
 * Using the joint union bounding box ensures every frame shares a single global scale factor
 * (zero "size pumping" when limbs or particles extend in some frames).
 */
function estimateBodyShift(ref: FrameAlphaMetrics, cur: FrameAlphaMetrics): FrameStabilizationTransform | null {
  if (!ref.bounds || !cur.bounds) return null;
  const box = ref.bounds, other = cur.bounds;
  const limit = Math.min(ref.width, ref.height) * 0.12;
  const dx = box.minX - other.minX, dy = box.maxY - other.maxY;
  if (Math.abs(dx) <= limit && Math.abs(dy) <= limit && Math.abs(ref.mass-cur.mass) < 1 &&
      dx === box.maxX-other.maxX && dy === box.minY-other.minY &&
      Math.abs(ref.centroidX-cur.centroidX-dx) < 0.5 && Math.abs(ref.centroidY-cur.centroidY-dy) < 0.5) return { dx, dy };

  const side = ref.thumbSide, sx = side/ref.width, sy = side/ref.height;
  const width = box.maxX-box.minX+1, height = box.maxY-box.minY+1;
  const left = Math.max(0, Math.floor((box.minX + width*0.12)*sx)-1), right = Math.min(side-1, Math.ceil((box.maxX-width*0.12)*sx)+1);
  const top = Math.max(0, Math.floor((box.minY+height*0.48)*sy)), bottom = Math.min(side-1, Math.ceil(box.maxY*sy)+2);
  const range = Math.max(1, Math.round(side*0.12));
  let best = Infinity, bestX = 0, bestY = 0;
  for (let ty = -range; ty <= range; ty++) for (let tx = -range; tx <= range; tx++) {
    let error = 0, mass = 0;
    for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) {
      const pos = row*side+col, x = col-tx, y = row-ty;
      const candidate = x>=0 && x<side && y>=0 && y<side ? y*side+x : -1;
      const coverage = cur.thumbAlpha[candidate] ?? 0;
      mass += ref.thumbAlpha[pos];
      error += Math.abs(ref.thumbAlpha[pos]-coverage) + 0.5*Math.abs(ref.thumbLuma[pos]-(cur.thumbLuma[candidate] ?? 0));
    }
    if (mass < 6) continue;
    const score = error / mass + 0.0004*(tx*tx+ty*ty);
    if (score < best) { best = score; bestX = tx; bestY = ty; }
  }
  return best < 0.3 ? { dx: Math.round(bestX/sx), dy: Math.round(bestY/sy) } : null;
}

export function computeClipStabilization(
  metrics: FrameAlphaMetrics[],
  alignMode: SpriteAlignMode,
  enabledMask?: boolean[]
): ClipStabilizationPlan {
  if (metrics.length === 0) {
    return {
      transforms: [],
      unionBounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
      anchorX: 0.5,
      anchorY: 0.5,
    };
  }

  const activeIndices = metrics
    .map((_, idx) => idx)
    .filter((idx) => (enabledMask ? enabledMask[idx] !== false : true));
  const refIdx = activeIndices.find((idx) => metrics[idx].bounds !== null) ?? 0;
  const ref = metrics[refIdx];
  const refBounds = ref.bounds ?? { minX: 0, minY: 0, maxX: ref.width - 1, maxY: ref.height - 1 };

  let previous = refIdx, correction = { dx: 0, dy: 0 };
  const transforms: FrameStabilizationTransform[] = metrics.map((m, idx) => {
    if (alignMode === "none" || !m.bounds || idx === refIdx) {
      return { dx: 0, dy: 0 };
    }

    if (alignMode === "bottom-center") {
      const refCenterX = (refBounds.minX + refBounds.maxX) / 2;
      const curCenterX = (m.bounds.minX + m.bounds.maxX) / 2;
      return {
        dx: Math.round(refCenterX - curCenterX),
        dy: Math.round(refBounds.maxY - m.bounds.maxY),
      };
    }

    if (alignMode === 'torso' || alignMode === 'horizontal') {
      if (enabledMask?.[idx] === false) return { dx: 0, dy: 0 };
      const absolute = estimateBodyShift(ref, m);
      const relative = previous === refIdx ? absolute : estimateBodyShift(metrics[previous], m);
      const bounded = (axis: 'dx' | 'dy') => {
        if (axis === 'dy' && alignMode === 'horizontal') return 0;
        const anchor = absolute?.[axis], adjacent = relative && correction[axis]+relative[axis];
        if (anchor === undefined || adjacent === null) return anchor ?? 0;
        const limit = Math.min(ref.width,ref.height)*0.12;
        return Math.abs(anchor-adjacent) <= 3 ? Math.round((2*anchor+adjacent)/3) : Math.abs(anchor) <= limit ? anchor : 0;
      };
      correction = { dx: bounded('dx'), dy: bounded('dy') };
      previous = idx;
      return correction;
    }

    if (alignMode === "centroid") {
      return {
        dx: Math.round(ref.centroidX - m.centroidX),
        dy: Math.round(ref.centroidY - m.centroidY),
      };
    }

    // "ncc" — automatic template/silhouette cross-correlation registration
    return estimateNccShift(ref, m);
  });

  // Compute joint union bounds across all active frames after alignment
  let uMinX = Infinity;
  let uMinY = Infinity;
  let uMaxX = -Infinity;
  let uMaxY = -Infinity;

  const indicesForUnion = activeIndices.length > 0 ? activeIndices : metrics.map((_, i) => i);
  for (const idx of indicesForUnion) {
    const b = metrics[idx].visibleBounds ?? metrics[idx].bounds;
    if (!b) continue;
    const t = transforms[idx];
    uMinX = Math.min(uMinX, b.minX + t.dx);
    uMinY = Math.min(uMinY, b.minY + t.dy);
    uMaxX = Math.max(uMaxX, b.maxX + t.dx);
    uMaxY = Math.max(uMaxY, b.maxY + t.dy);
  }

  if (!Number.isFinite(uMinX) || uMaxX < uMinX || uMaxY < uMinY) {
    uMinX = 0;
    uMinY = 0;
    uMaxX = Math.max(1, ref.width - 1);
    uMaxY = Math.max(1, ref.height - 1);
  }

  return {
    transforms,
    unionBounds: {
      minX: uMinX,
      minY: uMinY,
      maxX: uMaxX,
      maxY: uMaxY,
    },
    anchorX: (uMinX + uMaxX) / 2,
    anchorY: (uMinY + uMaxY) / 2,
  };
}

/**
 * Computes the single uniform scale and destination offset so the joint union bounding box
 * fits cleanly inside (outW x outH) with consistent padding.
 */
export function computeUniformPlacement(
  unionBounds: AlphaBounds,
  outW: number,
  outH: number,
  paddingPx: number
): { scale: number; offsetX: number; offsetY: number } {
  const bw = Math.max(1, unionBounds.maxX - unionBounds.minX + 1);
  const bh = Math.max(1, unionBounds.maxY - unionBounds.minY + 1);
  const availW = Math.max(1, outW - paddingPx * 2);
  const availH = Math.max(1, outH - paddingPx * 2);
  const scale = Math.min(availW / bw, availH / bh);

  const scaledW = bw * scale;
  const scaledH = bh * scale;
  const offsetX = (outW - scaledW) / 2 - unionBounds.minX * scale;
  const offsetY = (outH - scaledH) / 2 - unionBounds.minY * scale;

  return { scale, offsetX, offsetY };
}

/**
 * Computes per-frame dwell durations in milliseconds with optional natural animation rhythm
 * (gentle settle on frame 0 and 1.6x climax hold on the peak frame) while honoring explicit overrides.
 */
export function computeRhythmFrameDelays(
  frameCount: number,
  fps: number,
  holdClimax = false,
  explicitDelaysMs?: Record<number, number | undefined>,
  markedPeak?: number
): number[] {
  const safeFps = Math.max(2, Math.min(14, fps));
  const baseMs = Math.max(50, Math.round(1000 / safeFps));
  const peakIdx = markedPeak ?? (frameCount >= 4 ? Math.floor(frameCount * 0.5) : Math.max(0, frameCount - 1));

  return Array.from({ length: frameCount }, (_, idx) => {
    const custom = explicitDelaysMs?.[idx];
    if (typeof custom === "number" && custom >= 40) {
      return Math.round(custom);
    }
    if (!holdClimax || frameCount < 3) {
      return baseMs;
    }
    if (idx === peakIdx) {
      return Math.min(600, Math.round(baseMs * 1.6));
    }
    if (idx === 0) {
      return Math.min(500, Math.round(baseMs * 1.25));
    }
    return baseMs;
  });
}

/**
 * Expands enabled frame indices into the playback sequence according to loopMode.
 * - "loop": [0, 1, 2, 3]
 * - "pingpong": [0, 1, 2, 3, 2, 1] (turns 4 frames into 6 smooth frames, 9 frames into 16!)
 */
export function expandPlaybackSequence(
  frameCount: number,
  loopMode: AnimationLoopMode,
  enabledMask?: boolean[]
): number[] {
  const active: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    if (!enabledMask || enabledMask[i] !== false) {
      active.push(i);
    }
  }
  if (loopMode === "pingpong" && active.length >= 3) {
    const reversedMiddle = active.slice(1, -1).reverse();
    return [...active, ...reversedMiddle];
  }
  return active;
}

export interface PlaybackPlan {
  sequence: number[];
  delaysMs: number[];
  numPlays: number;
  reasons: string[];
}

export function samplePlaybackCycle(plan: PlaybackPlan, limit: number, landmarks: number[] = []): PlaybackPlan {
  const { sequence, delaysMs } = plan;
  if (sequence.length <= limit) return plan;
  const length = sequence.length;
  const mirrored = length % 2 === 0 && sequence.slice(1).every((id, pos) => id === sequence[length - 1 - pos]);
  const last = mirrored ? length / 2 : length - 1;
  const capacity = mirrored ? Math.floor(limit / 2) + 1 : limit;
  const retained = new Set([0, last]);
  for (const id of landmarks) {
    const index = sequence.indexOf(id);
    if (retained.size < capacity && index >= 0 && index <= last) retained.add(index);
  }
  while (retained.size < capacity) {
    const sorted = [...retained].sort((left, right) => left - right);
    let start = 0, gap = 0;
    sorted.slice(1).forEach((stop, pos) => {
      if (stop - sorted[pos] > gap) { gap = stop - sorted[pos]; start = sorted[pos]; }
    });
    retained.add(start + Math.round(gap / 2));
  }
  if (mirrored) for (const pos of [...retained]) if (pos > 0) retained.add(length - pos);
  const positions = [...retained].sort((left, right) => left - right);
  return { ...plan, sequence: positions.map(pos => sequence[pos]),
    delaysMs: positions.map((pos, index) => delaysMs.slice(pos, positions[index + 1] ?? length).reduce((sum, ms) => sum + ms, 0)),
    reasons: [...plan.reasons, 'cycle-sampled'] };
}

export function gifPlaybackTiming(plan: PlaybackPlan): PlaybackPlan {
  let exact = 0, encoded = 0;
  return { ...plan, delaysMs: plan.delaysMs.map(ms => {
    exact += ms;
    const next = Math.max(encoded + 20, Math.round(exact / 10) * 10);
    const delay = next - encoded;
    encoded = next;
    return delay;
  }) };
}

export function normalizeLineApngTiming(
  sequence: number[],
  frameDelaysMs: number[],
  landmarks: number[] = []
): PlaybackPlan & { totalDurationMs: number } {
  if (new Set(sequence).size < 2) throw new Error('动画至少需要两张启用帧 / Enable at least two frames');
  const plan = samplePlaybackCycle({ sequence: [...sequence], delaysMs: sequence.map(id => frameDelaysMs[id]), numPlays: 1, reasons: [] }, 20, landmarks);
  if (plan.sequence.length < 5) plan.reasons.push('split-holds');
  while (plan.sequence.length < 5) {
    const pos = plan.delaysMs.indexOf(Math.max(...plan.delaysMs));
    const duration = plan.delaysMs[pos];
    plan.sequence.splice(pos, 0, plan.sequence[pos]);
    plan.delaysMs.splice(pos, 1, Math.floor(duration / 2), Math.ceil(duration / 2));
  }
  const cycleMs = plan.delaysMs.reduce((sum, ms) => sum + ms, 0);
  if (cycleMs > 4000) {
    let elapsed = 0, written = 0;
    const available = 4000 - 10 * plan.delaysMs.length;
    plan.delaysMs = plan.delaysMs.map(ms => {
      elapsed += ms - 10;
      const next = Math.round(elapsed * available / (cycleMs - 10 * plan.delaysMs.length));
      const duration = 10 + next - written;
      written = next;
      return duration;
    });
    plan.reasons.push('duration-capped');
  }
  plan.numPlays = Math.min(4, Math.floor(4000 / Math.min(cycleMs, 4000)));
  return { ...plan, totalDurationMs: Math.min(cycleMs, 4000) * plan.numPlays };
}
