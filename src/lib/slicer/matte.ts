export type MatteMode = 'classic' | 'coverage';
type Color = [number, number, number];

function channelMedian(samples: Color[]): Color {
  return [0, 1, 2].map((channel) =>
    samples.map((color) => color[channel]).sort((a, b) => a - b)[Math.floor(samples.length / 2)]
  ) as Color;
}

function colorsWithin(a: Color, b: Color, limit: number): boolean {
  return (
    Math.abs(a[0] - b[0]) <= limit &&
    Math.abs(a[1] - b[1]) <= limit &&
    Math.abs(a[2] - b[2]) <= limit
  );
}

/**
 * Returns true when the image perimeter already carries native transparency
 * (e.g. a native-alpha PNG/WebP/SVG), rather than a solid opaque background
 * with an isolated stray alpha<255 pixel.
 */
export function hasTransparentBackgroundBorder({ data, width, height }: ImageData): boolean {
  if (width <= 0 || height <= 0) return false;
  let totalBorder = 0;
  let translucentBorder = 0;
  const check = (col: number, row: number) => {
    totalBorder++;
    if (data[(row * width + col) * 4 + 3] < 245) translucentBorder++;
  };
  for (let col = 0; col < width; col++) {
    check(col, 0);
    if (height > 1) check(col, height - 1);
  }
  for (let row = 1; row < height - 1; row++) {
    check(0, row);
    if (width > 1) check(width - 1, row);
  }

  let transparentCorners = 0;
  const cornerCoords: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  for (const [cx, cy] of cornerCoords) {
    if (data[(cy * width + cx) * 4 + 3] < 128) transparentCorners++;
  }
  return transparentCorners >= 2 || (totalBorder > 0 && translucentBorder >= totalBorder * 0.1);
}

function sampleBorderPoints({ data, width, height }: ImageData, minAlpha = 255) {
  const samples: Color[] = [];
  const corners: Color[] = [];
  function sample(col: number, row: number) {
    const offset = (row * width + col) * 4;
    if (data[offset + 3] >= minAlpha) samples.push([data[offset], data[offset + 1], data[offset + 2]]);
  }
  for (let step = 0; step < 32; step++) {
    const col = Math.round((width - 1) * step / 31), row = Math.round((height - 1) * step / 31);
    sample(col, 0); sample(col, height - 1); sample(0, row); sample(width - 1, row);
  }
  for (const [cx, cy] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]] as const) {
    const offset = (cy * width + cx) * 4;
    if (data[offset + 3] >= minAlpha) corners.push([data[offset], data[offset + 1], data[offset + 2]]);
  }
  return { samples, corners };
}

function borderConsensus(image: ImageData) {
  const { samples } = sampleBorderPoints(image, 255);
  if (!samples.length) return null;
  const median = channelMedian(samples);
  const agree = samples.filter((color) => colorsWithin(color, median, 12));
  return agree.length >= samples.length * 0.7 ? { color: median, samples: agree } : null;
}

function resolveBorderBackground(
  image: ImageData,
  tolerance: number,
  shared?: Color | null
): { bg: Color; samples: Color[]; strict: boolean } | null {
  const strict = borderConsensus(image);
  if (strict) {
    const local = strict.color;
    const bg = shared?.every((value, channel) => Math.abs(value - local[channel]) <= 4)
      ? shared
      : local;
    return { bg, samples: strict.samples, strict: true };
  }

  const { samples, corners } = sampleBorderPoints(image, 245);
  if (!samples.length) return null;

  if (shared) {
    const matchRadius = Math.max(18, Math.min(48, Math.round(tolerance * 0.85)));
    const sharedAgree = samples.filter((color) => colorsWithin(color, shared, matchRadius));
    const sharedCorners = corners.filter((color) => colorsWithin(color, shared, matchRadius)).length;
    if (sharedAgree.length >= samples.length * 0.2 || sharedCorners >= 2) {
      const bg = sharedAgree.length >= 4 ? channelMedian(sharedAgree) : shared;
      return { bg, samples: sharedAgree.length ? sharedAgree : [shared], strict: false };
    }
  }

  const clusterRadius = Math.max(16, Math.min(40, Math.round(tolerance * 0.75)));
  const seeds: Color[] = [...corners];
  for (let i = 0; i < samples.length; i += 4) seeds.push(samples[i]);

  let bestAgree: Color[] = [];
  let bestCornerHits = -1;
  for (const seed of seeds) {
    const agree = samples.filter((color) => colorsWithin(color, seed, clusterRadius));
    const cornerHits = corners.filter((color) => colorsWithin(color, seed, clusterRadius)).length;
    if (
      agree.length > bestAgree.length ||
      (agree.length === bestAgree.length && cornerHits > bestCornerHits)
    ) {
      bestAgree = agree;
      bestCornerHits = cornerHits;
    }
  }

  if (!bestAgree.length) return null;
  const median = channelMedian(bestAgree);
  const refined = samples.filter((color) => colorsWithin(color, median, clusterRadius));
  const refinedCorners = corners.filter((color) => colorsWithin(color, median, clusterRadius)).length;
  if (
    refined.length >= samples.length * 0.3 ||
    (refined.length >= samples.length * 0.18 && refinedCorners >= 2)
  ) {
    return { bg: median, samples: refined, strict: false };
  }
  return null;
}

export function sampleBorder(image: ImageData): Color | null {
  return borderConsensus(image)?.color ?? resolveBorderBackground(image, 32)?.bg ?? null;
}

export function sampleNeutralPaper(image: ImageData) {
  const border = borderConsensus(image);
  if (!border || Math.min(...border.color) < 235 || Math.max(...border.color) - Math.min(...border.color) > 8) return null;
  const residuals = border.samples.map(sample => Math.sqrt(sample.reduce((sum, value, channel) =>
    sum + (value - border.color[channel]) ** 2, 0) / 3)).sort((left, right) => left - right);
  return { color: border.color, noise: residuals[Math.floor((residuals.length - 1) * 0.95)] };
}

const rayDirs: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, 1.4142], [-1, 1, 1.4142], [1, -1, 1.4142], [-1, -1, 1.4142],
];
const diagDirs: ReadonlyArray<readonly [number, number]> = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
const knightOffsets: ReadonlyArray<readonly [number, number, number]> = [
  [2, 1, 2.2361], [1, 2, 2.2361], [-2, 1, 2.2361], [-1, 2, 2.2361],
  [2, -1, 2.2361], [1, -2, 2.2361], [-2, -1, 2.2361], [-1, -2, 2.2361],
  [3, 1, 3.1623], [1, 3, 3.1623], [-3, 1, 3.1623], [-1, 3, 3.1623],
  [3, -1, 3.1623], [1, -3, 3.1623], [-3, -1, 3.1623], [-1, -3, 3.1623],
];

// Reusable scratch TypedArrays pooled by capacity to avoid allocating 110–450MB of transient
// buffers across a 4x4 sheet. Uses an acquire/release depth guard so nested/re-entrant calls
// stay 100% isolated and every reused buffer is explicitly initialized before use.
interface MatteScratchPool {
  capacity: number;
  queue: Int32Array;
  layer: Uint8Array;
  fgComp: Int32Array;
  holeTag: Int32Array;
  outerMark: Uint8Array;
  bandIndex: Int32Array;
  darkSeamMask: Uint8Array;
  extInk: Uint8Array;
  workQ: Int32Array;
  fillRegion: Int32Array;
}

let sharedScratchPool: MatteScratchPool | null = null;
let scratchPoolInUse = false;

function allocateScratchPool(capacity: number): MatteScratchPool {
  return {
    capacity,
    queue: new Int32Array(capacity),
    layer: new Uint8Array(capacity),
    fgComp: new Int32Array(capacity),
    holeTag: new Int32Array(capacity),
    outerMark: new Uint8Array(capacity),
    bandIndex: new Int32Array(capacity),
    darkSeamMask: new Uint8Array(capacity),
    extInk: new Uint8Array(capacity),
    workQ: new Int32Array(capacity),
    fillRegion: new Int32Array(capacity),
  };
}

function acquireScratchPool(count: number): { pool: MatteScratchPool; pooled: boolean } {
  if (scratchPoolInUse) {
    return { pool: allocateScratchPool(count), pooled: false };
  }
  scratchPoolInUse = true;
  if (!sharedScratchPool || sharedScratchPool.capacity < count) {
    sharedScratchPool = allocateScratchPool(count);
  }
  return { pool: sharedScratchPool, pooled: true };
}

function releaseScratchPool(pooled: boolean): void {
  if (pooled) {
    scratchPoolInUse = false;
  }
}

/**
 * Clears enclosed background counter-holes inside detached caption glyphs, dark-ink-outlined
 * overlapped caption glyphs (e.g. 宵/口/目/起/O/A), and limb-to-body negative-space pockets
 * (e.g. raised arm against head/sleeve or hand on hip) while strictly protecting eyes, side-eyes,
 * teeth, white clothing/collars/sleeves, white clouds, and interior highlights.
 */
function clearEnclosedStrokeHoles(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bg: Color,
  borderNoise: number,
  bgLimit: number,
  paper: ReturnType<typeof sampleNeutralPaper>,
  layer: Uint8Array,
  queue: Int32Array,
  scratch: MatteScratchPool
) {
  const count = width * height;
  const bg0 = bg[0], bg1 = bg[1], bg2 = bg[2];

  // Label 4-connected foreground components (layer === 0) so detached glyphs and main-body holes are handled separately.
  const fgComp = scratch.fgComp;
  fgComp.fill(-1, 0, count);
  const compArea: number[] = [];
  let maxCompArea = 0;
  let maxCompId = -1;

  for (let p = 0; p < count; p++) {
    if (layer[p] !== 0 || fgComp[p] >= 0) continue;
    const id = compArea.length;
    let head = 0, tail = 0;
    fgComp[p] = id;
    queue[tail++] = p;
    while (head < tail) {
      const cur = queue[head++], col = cur % width;
      if (col && layer[cur - 1] === 0 && fgComp[cur - 1] < 0) { fgComp[cur - 1] = id; queue[tail++] = cur - 1; }
      if (col < width - 1 && layer[cur + 1] === 0 && fgComp[cur + 1] < 0) { fgComp[cur + 1] = id; queue[tail++] = cur + 1; }
      if (cur >= width && layer[cur - width] === 0 && fgComp[cur - width] < 0) { fgComp[cur - width] = id; queue[tail++] = cur - width; }
      if (cur < count - width && layer[cur + width] === 0 && fgComp[cur + width] < 0) { fgComp[cur + width] = id; queue[tail++] = cur + width; }
    }
    compArea.push(tail);
    if (tail > maxCompArea) {
      maxCompArea = tail;
      maxCompId = id;
    }
  }

  if (compArea.length === 0) return;

  const minDim = Math.min(width, height);
  const holeBgLimit = paper
    ? Math.min(bgLimit, Math.max(8, borderNoise + 6))
    : Math.min(bgLimit, Math.max(18, bgLimit * 0.9));
  const holeBgSq = 3 * holeBgLimit * holeBgLimit;
  const strictCoreLimit = paper
    ? Math.min(holeBgLimit, Math.max(6, borderNoise + 5))
    : Math.min(holeBgLimit, Math.max(18, borderNoise + 14));
  const strictCoreSq = 3 * strictCoreLimit * strictCoreLimit;
  const maxHolePixels = Math.max(4, Math.floor(count * 0.015));
  const maxMainHolePixels = Math.max(12, Math.floor(count * 0.008));
  const minLimbHolePixels = Math.max(12, Math.floor(count * 0.0001));
  const maxLimbHolePixels = Math.max(24, Math.floor(count * 0.035));
  const maxDetachedCompArea = Math.floor(Math.min(maxCompArea * 0.45, count * 0.18));
  const maxWall = Math.max(6, Math.round(minDim * 0.065));
  const outlineMax = Math.max(8, Math.round(minDim * 0.035));
  const maxLimbWall = Math.max(14, Math.round(minDim * 0.165));
  const minOppositeWallFloor = Math.round(minDim * 0.22);
  const minFillRegionArea = Math.max(16, Math.floor(count * 0.00015));
  const rimContrastSq = 3 * 65 * 65;
  const strongWallSq = 3 * 75 * 75;
  // Legible text strokes on white stay <= 175 luma; bright pastel/yellow specular highlights (>190 luma) are excluded.
  const maxStrokeLuma = 175;
  const maxDarkInkLuma = 85;

  const colorDistSq = (offset: number) => {
    const dr = data[offset] - bg0, dg = data[offset + 1] - bg1, db = data[offset + 2] - bg2;
    return dr * dr + dg * dg + db * db;
  };
  const lumaAt = (offset: number) => 0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2];
  const castWall = (sx: number, sy: number, dx: number, dy: number) => {
    let peakSq = 0;
    let minLuma = 255;
    for (let step = 1; step <= maxWall; step++) {
      const x = sx + dx * step, y = sy + dy * step;
      if (x < 0 || y < 0 || x >= width || y >= height) return { dist: step, peakSq, minLuma };
      const idx = y * width + x;
      if (layer[idx] === 1) return { dist: step, peakSq, minLuma };
      const o = idx * 4;
      const d2 = colorDistSq(o);
      if (d2 > peakSq) peakSq = d2;
      const luma = lumaAt(o);
      if (luma < minLuma) minLuma = luma;
    }
    return { dist: maxWall + 1, peakSq, minLuma };
  };

  // Lazy line-art topology context: built at most once only when a main-body dark-rimmed white pocket needs analysis.
  let limbCtx: {
    darkSeamMask: Uint8Array;
    extInk: Uint8Array;
    fillRegion: Int32Array;
    regionArea: number[];
  } | null = null;

  const ensureLimbContext = () => {
    if (limbCtx) return limbCtx;
    const darkSeamMask = scratch.darkSeamMask;
    const extInk = scratch.extInk;
    const workQ = scratch.workQ;
    darkSeamMask.fill(0, 0, count);
    extInk.fill(0, 0, count);
    let wHead = 0, wTail = 0;

    for (let row = 0, p = 0; row < height; row++) {
      for (let col = 0; col < width; col++, p++) {
        if (layer[p] !== 0) continue;
        const o = p * 4;
        const r = data[o], g = data[o + 1], b = data[o + 2];
        const dr = r - bg0, dg = g - bg1, db = b - bg2;
        if (dr * dr + dg * dg + db * db < strongWallSq) continue;
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const isSeam =
          luma <= 72 ||
          (luma <= 105 && Math.max(r, g, b) - Math.min(r, g, b) <= 42);
        if (!isSeam) continue;
        darkSeamMask[p] = 1;

        let touchesExt = false;
        for (let dy = -2; dy <= 2 && !touchesExt; dy++) {
          const ny = row + dy;
          if (ny < 0 || ny >= height) { touchesExt = true; break; }
          const rowOff = ny * width;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = col + dx;
            if (nx < 0 || nx >= width || layer[rowOff + nx] === 1) {
              touchesExt = true;
              break;
            }
          }
        }
        if (touchesExt) {
          extInk[p] = 1;
          workQ[wTail++] = p;
        }
      }
    }

    while (wHead < wTail) {
      const cur = workQ[wHead++], col = cur % width, row = (cur - col) / width;
      for (let d = 0; d < 8; d++) {
        const nx = col + rayDirs[d][0], ny = row + rayDirs[d][1];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (darkSeamMask[np] && !extInk[np]) {
          extInk[np] = 1;
          workQ[wTail++] = np;
        }
      }
    }

    // Partition non-dark, non-background foreground pixels into 4-connected coloring-book regions.
    const fillRegion = scratch.fillRegion;
    fillRegion.fill(-1, 0, count);
    const regionArea: number[] = [];
    for (let p = 0; p < count; p++) {
      if (layer[p] !== 0 || darkSeamMask[p] || fillRegion[p] >= 0) continue;
      if (colorDistSq(p * 4) <= holeBgSq) continue;
      const id = regionArea.length;
      let head = 0, tail = 0;
      fillRegion[p] = id;
      workQ[tail++] = p;
      while (head < tail) {
        const cur = workQ[head++], col = cur % width;
        if (col) {
          const np = cur - 1;
          if (layer[np] === 0 && !darkSeamMask[np] && fillRegion[np] < 0 && colorDistSq(np * 4) > holeBgSq) {
            fillRegion[np] = id;
            workQ[tail++] = np;
          }
        }
        if (col < width - 1) {
          const np = cur + 1;
          if (layer[np] === 0 && !darkSeamMask[np] && fillRegion[np] < 0 && colorDistSq(np * 4) > holeBgSq) {
            fillRegion[np] = id;
            workQ[tail++] = np;
          }
        }
        if (cur >= width) {
          const np = cur - width;
          if (layer[np] === 0 && !darkSeamMask[np] && fillRegion[np] < 0 && colorDistSq(np * 4) > holeBgSq) {
            fillRegion[np] = id;
            workQ[tail++] = np;
          }
        }
        if (cur < count - width) {
          const np = cur + width;
          if (layer[np] === 0 && !darkSeamMask[np] && fillRegion[np] < 0 && colorDistSq(np * 4) > holeBgSq) {
            fillRegion[np] = id;
            workQ[tail++] = np;
          }
        }
      }
      regionArea.push(tail);
    }

    limbCtx = { darkSeamMask, extInk, fillRegion, regionArea };
    return limbCtx;
  };

  const holeTag = scratch.holeTag;
  holeTag.fill(0, 0, count);
  let nextHoleTag = 0;
  const clearedPixels: number[] = [];

  const isLimbLoopHole = (curTag: number, tail: number, sumX: number, sumY: number) => {
    const { darkSeamMask, extInk, fillRegion, regionArea } = ensureLimbContext();

    // 1. Inspect rim edges: reject outer-contour white parts (side-eyes, white sleeves/hats/clouds),
    //    reject floating interior details (front eyes, teeth, belly), and require >= 2 distinct neighboring regions.
    let rimEdges = 0;
    let rimDarkEdges = 0;
    let directOuterCount = 0;
    let rimExtInkCount = 0;
    let totalRegionHits = 0;
    const regionVotes = new Map<number, number>();
    const cardDirs: ReadonlyArray<readonly [number, number]> = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    const darkRimReach = Math.min(outlineMax, 6);

    for (let i = 0; i < tail; i++) {
      const cur = queue[i], col = cur % width, row = (cur - col) / width;
      for (let d = 0; d < 4; d++) {
        const dx = cardDirs[d][0], dy = cardDirs[d][1];
        const nx = col + dx, ny = row + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (holeTag[np] === curTag || layer[np] !== 0) continue;

        rimEdges++;
        let seenDark = false;
        let seenDarkNear = false;
        let touchedExtInk = false;
        let hitDirectOuter = false;
        let hitRegion = -1;

        for (let step = 1; step <= outlineMax; step++) {
          const sx = col + dx * step, sy = row + dy * step;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) {
            if (seenDark) hitDirectOuter = true;
            break;
          }
          const idx = sy * width + sx;
          if (layer[idx] === 1) {
            if (seenDark) hitDirectOuter = true;
            break;
          }
          if (darkSeamMask[idx]) {
            seenDark = true;
            if (step <= darkRimReach) {
              seenDarkNear = true;
              if (extInk[idx]) touchedExtInk = true;
            }
            continue;
          }
          if (seenDark) {
            const reg = fillRegion[idx];
            if (reg >= 0 && regionArea[reg] >= minFillRegionArea) {
              hitRegion = reg;
              break;
            }
          }
        }

        if (seenDarkNear) rimDarkEdges++;
        if (hitDirectOuter) directOuterCount++;
        if (touchedExtInk) rimExtInkCount++;
        if (hitRegion !== -1) {
          totalRegionHits++;
          regionVotes.set(hitRegion, (regionVotes.get(hitRegion) ?? 0) + 1);
        }
      }
    }

    if (rimEdges === 0) return false;
    if (rimDarkEdges / rimEdges < 0.75) return false;
    if (directOuterCount / rimEdges >= 0.15) return false;
    if (rimExtInkCount / rimEdges < 0.5) return false;
    if (totalRegionHits < rimEdges * 0.45) return false;

    let significantRegions = 0;
    let maxRegionVotes = 0;
    const minSigVotes = Math.max(3, totalRegionHits * 0.12);
    for (const votes of regionVotes.values()) {
      if (votes >= minSigVotes) significantRegions++;
      if (votes > maxRegionVotes) maxRegionVotes = votes;
    }
    if (significantRegions < 2 || maxRegionVotes / totalRegionHits > 0.7) return false;

    // 2. Find an interior anchor closest to the pocket centroid and cast 8 rays to exterior background.
    const meanX = sumX / tail, meanY = sumY / tail;
    let anchor = queue[0], bestDistSq = Infinity;
    for (let i = 0; i < tail; i++) {
      const idx = queue[i], x = idx % width, y = (idx - x) / width;
      const d2 = (x - meanX) * (x - meanX) + (y - meanY) * (y - meanY);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        anchor = idx;
      }
    }
    const ax = anchor % width, ay = (anchor - ax) / width;

    const rays: Array<{ wallDist: number; firstRegion: number; fillSteps: number }> = [];
    for (let d = 0; d < 8; d++) {
      const dx = rayDirs[d][0], dy = rayDirs[d][1], stepLen = rayDirs[d][2];
      let wallSteps = 0;
      let seenDark = false;
      let firstRegion = -1;
      let fillSteps = 0;
      let x = ax, y = ay;

      while (true) {
        x += dx;
        y += dy;
        if (x < 0 || y < 0 || x >= width || y >= height) break;
        const idx = y * width + x;
        if (layer[idx] === 1) break;
        if (holeTag[idx] === curTag) {
          wallSteps = 0;
          seenDark = false;
          firstRegion = -1;
          fillSteps = 0;
          continue;
        }
        wallSteps++;
        if (darkSeamMask[idx]) {
          seenDark = true;
        } else {
          const reg = fillRegion[idx];
          if (reg >= 0 && regionArea[reg] >= minFillRegionArea) {
            fillSteps++;
            if (firstRegion === -1 && seenDark) firstRegion = reg;
          }
        }
      }

      rays.push({ wallDist: wallSteps * stepLen, firstRegion, fillSteps });
    }

    // 3. Confirm asymmetric limb-vs-body wall along an opposing axis with distinct coloring-book regions,
    //    and reject pockets wrapped on 3 sides by the thick body region (e.g. an eye grazing hair bangs).
    const axisSpecs: ReadonlyArray<readonly [number, number, number, number]> = [
      [0, 1, 2, 3],
      [2, 3, 0, 1],
      [4, 7, 5, 6],
      [5, 6, 4, 7],
    ];
    for (let i = 0; i < axisSpecs.length; i++) {
      const [a, b, perpA, perpB] = axisSpecs[i];
      for (const [thinIdx, thickIdx] of [[a, b], [b, a]]) {
        const thin = rays[thinIdx], thick = rays[thickIdx];
        if (thin.wallDist <= 0 || thin.wallDist > maxLimbWall) continue;
        if (thin.fillSteps < 3) continue;
        if (thick.wallDist < Math.max(thin.wallDist * 2.0, minOppositeWallFloor)) continue;
        if (thin.firstRegion === -1 || thick.firstRegion === -1 || thin.firstRegion === thick.firstRegion) continue;
        if (rays[perpA].firstRegion === thick.firstRegion && rays[perpB].firstRegion === thick.firstRegion) continue;
        return true;
      }
    }

    return false;
  };

  for (let p = 0; p < count; p++) {
    if (layer[p] !== 0 || holeTag[p]) continue;
    if (colorDistSq(p * 4) > holeBgSq) continue;
    const ownerComp = fgComp[p];
    const isDetached = ownerComp !== maxCompId && compArea[ownerComp] <= maxDetachedCompArea;
    const curTag = ++nextHoleTag;

    let curHead = 0, curTail = 0;
    holeTag[p] = curTag;
    queue[curTail++] = p;
    let hasStrictCore = false;
    let minX = width, maxX = -1, minY = height, maxY = -1;
    let sumX = 0, sumY = 0;
    let rimCount = 0, rimContrastCount = 0, rimDarkInkCount = 0;

    const inspectNeighbor = (np: number, baseX: number, baseY: number, dx: number, dy: number) => {
      if (layer[np] !== 0 || holeTag[np]) return;
      const no = np * 4;
      const nd2 = colorDistSq(no);
      if (nd2 <= holeBgSq) {
        holeTag[np] = curTag;
        queue[curTail++] = np;
      } else {
        // Step up to 2px outward from the rim (up to 3px total) so 2px anti-aliased inner fringes do not mask solid dark/colored strokes.
        let peakRimSq = nd2;
        let minRimLuma = lumaAt(no);
        for (let step = 1; step <= 2; step++) {
          const nx = baseX + dx * step, ny = baseY + dy * step;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) break;
          const np2 = ny * width + nx;
          if (layer[np2] !== 0) break;
          const no2 = np2 * 4;
          const nd2_2 = colorDistSq(no2);
          const luma2 = lumaAt(no2);
          if (nd2_2 > peakRimSq) peakRimSq = nd2_2;
          if (luma2 < minRimLuma) minRimLuma = luma2;
        }
        rimCount++;
        if (peakRimSq >= rimContrastSq && minRimLuma <= maxStrokeLuma) rimContrastCount++;
        if (peakRimSq >= strongWallSq && minRimLuma <= maxDarkInkLuma) rimDarkInkCount++;
      }
    };

    while (curHead < curTail) {
      const cur = queue[curHead++], col = cur % width, row = (cur - col) / width;
      if (col < minX) minX = col;
      if (col > maxX) maxX = col;
      if (row < minY) minY = row;
      if (row > maxY) maxY = row;
      sumX += col;
      sumY += row;

      const co = cur * 4;
      const dr = data[co] - bg0, dg = data[co + 1] - bg1, db = data[co + 2] - bg2;
      const d2 = dr * dr + dg * dg + db * db;
      if (d2 <= strictCoreSq && Math.max(dr, dg, db) - Math.min(dr, dg, db) <= 14) {
        hasStrictCore = true;
      }

      if (col) inspectNeighbor(cur - 1, col - 1, row, -1, 0);
      if (col < width - 1) inspectNeighbor(cur + 1, col + 1, row, 1, 0);
      if (cur >= width) inspectNeighbor(cur - width, col, row - 1, 0, -1);
      if (cur < count - width) inspectNeighbor(cur + width, col, row + 1, 0, 1);
    }
    const tail = curTail;

    if (!hasStrictCore || rimCount === 0) continue;

    const cx = Math.round((minX + maxX) / 2);
    const cy = Math.round((minY + maxY) / 2);
    const wL = castWall(minX, cy, -1, 0);
    const wR = castWall(maxX, cy, 1, 0);
    const wU = castWall(cx, minY, 0, -1);
    const wD = castWall(cx, maxY, 0, 1);

    let shouldClear = false;
    if (isDetached) {
      if (tail <= maxHolePixels && tail / compArea[ownerComp] <= 0.55 && rimContrastCount / rimCount >= 0.7) {
        const hOk =
          wL.dist <= maxWall &&
          wR.dist <= maxWall &&
          wL.peakSq >= strongWallSq &&
          wR.peakSq >= strongWallSq &&
          wL.minLuma <= maxStrokeLuma &&
          wR.minLuma <= maxStrokeLuma;
        const vOk =
          wU.dist <= maxWall &&
          wD.dist <= maxWall &&
          wU.peakSq >= strongWallSq &&
          wD.peakSq >= strongWallSq &&
          wU.minLuma <= maxStrokeLuma &&
          wD.minLuma <= maxStrokeLuma;
        shouldClear = hOk || vOk;
      }
    } else {
      if (tail >= 12 && tail <= maxMainHolePixels && (maxX - minX) >= 2 && (maxY - minY) >= 2 && rimDarkInkCount / rimCount >= 0.75) {
        const hOk =
          wL.dist <= maxWall &&
          wR.dist <= maxWall &&
          wL.peakSq >= strongWallSq &&
          wR.peakSq >= strongWallSq &&
          wL.minLuma <= maxDarkInkLuma &&
          wR.minLuma <= maxDarkInkLuma;
        const vOk =
          wU.dist <= maxWall &&
          wD.dist <= maxWall &&
          wU.peakSq >= strongWallSq &&
          wD.peakSq >= strongWallSq &&
          wU.minLuma <= maxDarkInkLuma &&
          wD.minLuma <= maxDarkInkLuma;
        shouldClear = hOk || vOk;
      }

      if (
        !shouldClear &&
        tail >= minLimbHolePixels &&
        tail <= maxLimbHolePixels &&
        (maxX - minX) >= 3 &&
        (maxY - minY) >= 3 &&
        rimDarkInkCount / rimCount >= 0.55
      ) {
        shouldClear = isLimbLoopHole(curTag, tail, sumX, sumY);
      }
    }

    if (shouldClear) {
      for (let i = 0; i < tail; i++) {
        clearedPixels.push(queue[i]);
      }
    }
  }

  for (let i = 0; i < clearedPixels.length; i++) {
    layer[clearedPixels[i]] = 1;
  }
}

/**
 * Recovers continuous anti-aliased edge coverage and decontaminates foreground RGB
 * along solid-background sticker contours without eroding interior highlights.
 */
export function recoverCoverage(
  image: ImageData,
  tolerance: number,
  shared?: Color | null,
  protectPaleColors = false
) {
  const { data, width, height } = image;
  if (hasTransparentBackgroundBorder(image)) return 'native-alpha';
  const resolved = resolveBorderBackground(image, tolerance, shared);
  if (!resolved) return 'uncertain-background';
  const { bg, samples, strict } = resolved;
  const bg0 = bg[0], bg1 = bg[1], bg2 = bg[2];
  const residuals = samples.map(sample =>
    Math.sqrt(sample.reduce((sum, value, channel) => sum + (value - bg[channel]) ** 2, 0) / 3)
  ).sort((left, right) => left - right);
  const borderNoise = residuals[Math.floor((residuals.length - 1) * 0.95)] ?? 0;
  const paper = protectPaleColors && strict ? sampleNeutralPaper(image) : null;
  // Clear real AI/WebP/JPEG background noise (typically 6-18 RMS) without eating pale foregrounds.
  // When protectPaleColors is active on neutral paper, preserve the paper-noise-bounded brightness & hue guard.
  const rawBgLimit = Math.max(borderNoise + 3, Math.min(tolerance, Math.max(10, tolerance * 0.72)));
  const bgLimit = paper
    ? Math.min(tolerance, Math.max(tolerance / 4, paper.noise + 2))
    : tolerance === 0
      ? 0
      : strict
        ? rawBgLimit
        : Math.min(Math.max(tolerance, 14), rawBgLimit);
  const toleranceSq = paper ? tolerance * tolerance * 3 : 3 * bgLimit * bgLimit;
  const brightnessWeight = paper && bgLimit > 0 ? (tolerance / bgLimit) ** 2 : 1;
  const diagPureBgSq = tolerance === 0 ? 0 : 3 * Math.min(bgLimit, borderNoise + 6) ** 2;
  const diagBridgeSq = 3 * 55 * 55;

  const count = width * height;
  const { pool: scratch, pooled } = acquireScratchPool(count);
  try {
    const queue = scratch.queue;
    const layer = scratch.layer;
    layer.fill(0, 0, count);
    let head = 0, tail = 0;
    function colorDistSq(offset: number) {
      const dr = data[offset] - bg0, dg = data[offset + 1] - bg1, db = data[offset + 2] - bg2;
      return dr * dr + dg * dg + db * db;
    }
    function isBg(offset: number) {
      if (data[offset + 3] < 20) return true;
      const dr = data[offset] - bg0, dg = data[offset + 1] - bg1, db = data[offset + 2] - bg2;
      const distSq = dr * dr + dg * dg + db * db;
      if (!paper) return distSq <= toleranceSq;
      const tint = 3 * (Math.max(dr, dg, db) - Math.min(dr, dg, db));
      return Math.max(distSq * brightnessWeight, 3 * tint * tint) <= toleranceSq;
    }
    function visit(pixel: number) {
      if (layer[pixel] || !isBg(pixel * 4)) return;
      layer[pixel] = 1;
      queue[tail++] = pixel;
    }
    for (let col = 0; col < width; col++) { visit(col); visit(count - width + col); }
    for (let row = 0; row < height; row++) { visit(row * width); visit(row * width + width - 1); }
    while (head < tail) {
      const pixel = queue[head++];
      const col = pixel % width;
      if (col) visit(pixel - 1);
      if (col < width - 1) visit(pixel + 1);
      if (pixel >= width) visit(pixel - width);
      if (pixel < count - width) visit(pixel + width);
      // Allow diagonal step into pure-bg crevices only when both orthogonal bridges are light AA,
      // clearing pinched V-notches without ever crossing solid outlines into enclosed white highlights.
      if (!paper && diagPureBgSq > 0) {
        const row = (pixel - col) / width;
        for (let d = 0; d < 4; d++) {
          const nx = col + diagDirs[d][0], ny = row + diagDirs[d][1];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const diag = ny * width + nx;
          if (layer[diag] || colorDistSq(diag * 4) > diagPureBgSq) continue;
          if (colorDistSq((row * width + nx) * 4) <= diagBridgeSq && colorDistSq((ny * width + col) * 4) <= diagBridgeSq) {
            layer[diag] = 1;
            queue[tail++] = diag;
          }
        }
      }
    }

    if (tolerance > 0) {
      clearEnclosedStrokeHoles(data, width, height, bg, borderNoise, bgLimit, paper, layer, queue, scratch);
    }

    const radius = Math.max(2, Math.min(5, Math.ceil(Math.min(width, height) / 220)));
    head = 0; tail = 0;
    for (let row = 0, pixel = 0; row < height; row++) {
      for (let col = 0; col < width; col++, pixel++) {
        if (layer[pixel]) continue;
        if (!(
          (col && layer[pixel - 1] === 1) ||
          (col < width - 1 && layer[pixel + 1] === 1) ||
          (row && layer[pixel - width] === 1) ||
          (row < height - 1 && layer[pixel + width] === 1)
        )) continue;
        layer[pixel] = 2;
        queue[tail++] = pixel;
      }
    }
    const layer2End = tail;
    while (head < tail) {
      const pixel = queue[head++], depth = layer[pixel];
      if (depth <= radius) {
        const nextDepth = depth + 1;
        const col = pixel % width;
        if (col && !layer[pixel - 1]) { layer[pixel - 1] = nextDepth; queue[tail++] = pixel - 1; }
        if (col < width - 1 && !layer[pixel + 1]) { layer[pixel + 1] = nextDepth; queue[tail++] = pixel + 1; }
        if (pixel >= width && !layer[pixel - width]) { layer[pixel - width] = nextDepth; queue[tail++] = pixel - width; }
        if (pixel < count - width && !layer[pixel + width]) { layer[pixel + width] = nextDepth; queue[tail++] = pixel + width; }
      }
    }

    // Collect 1px outer-shell AA candidates (flood-filled edge pixels above background noise) before zeroing layer=1.
    const outerNoiseSq = tolerance === 0 ? Infinity : 3 * (borderNoise + 3.5) ** 2;
    const outerShell: number[] = [];
    if (tolerance > 0) {
      const outerMark = scratch.outerMark;
      outerMark.fill(0, 0, count);
      for (let i = 0; i < layer2End; i++) {
        const pixel = queue[i];
        const col = pixel % width, row = (pixel - col) / width;
        for (let d = 0; d < 8; d++) {
          const nx = col + rayDirs[d][0], ny = row + rayDirs[d][1];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const np = ny * width + nx;
          if (layer[np] !== 1 || outerMark[np]) continue;
          outerMark[np] = 1;
          if (colorDistSq(np * 4) > outerNoiseSq) outerShell.push(np);
        }
      }
    }

    // Snapshot original RGB for the band and outer shell so clearing & decontamination do not distort references.
    const origR = new Uint8Array(tail), origG = new Uint8Array(tail), origB = new Uint8Array(tail);
    const bandIndex = scratch.bandIndex;
    bandIndex.fill(-1, 0, count);
    for (let i = 0; i < tail; i++) {
      const pixel = queue[i], offset = pixel * 4;
      bandIndex[pixel] = i;
      origR[i] = data[offset];
      origG[i] = data[offset + 1];
      origB[i] = data[offset + 2];
    }
    const outerOrigR = new Uint8Array(outerShell.length);
    const outerOrigG = new Uint8Array(outerShell.length);
    const outerOrigB = new Uint8Array(outerShell.length);
    for (let i = 0; i < outerShell.length; i++) {
      const offset = outerShell[i] * 4;
      outerOrigR[i] = data[offset];
      outerOrigG[i] = data[offset + 1];
      outerOrigB[i] = data[offset + 2];
    }

    // Clear RGB as well as alpha on transparent background pixels so no white ghost RGB survives.
    for (let pixel = 0; pixel < count; pixel++) {
      if (layer[pixel] === 1) {
        const offset = pixel * 4;
        data[offset] = 0;
        data[offset + 1] = 0;
        data[offset + 2] = 0;
        data[offset + 3] = 0;
      }
    }

    // At tolerance === 0, only exact background pixels (layer=1) are cleared; skip aggressive
    // edge decontamination so strict 0-tolerance cutouts do not erode adjacent anti-aliased edges.
    if (tolerance === 0) {
      return 'recovered';
    }

    const maxFitErrorSq = 3 * Math.max(paper ? 9 : 12, tolerance * (paper ? 0.34 : 0.55)) ** 2;
    const bgNoiseSq = tolerance === 0 ? 0 : 3 * (borderNoise + 2) ** 2;
    const solvedAlpha = new Float32Array(tail).fill(1);
    const unsolvedLayer2: number[] = [];

    function writeDecontaminated(
      offset: number,
      r: number,
      g: number,
      b: number,
      bestR: number,
      bestG: number,
      bestB: number,
      alpha: number,
      minWRef = 0
    ) {
      // Blend reference color with unmixed foreground estimate: stable at low alpha, color-faithful at high alpha.
      const wRef = Math.max(minWRef, Math.min(1, (0.85 - alpha) / 0.55));
      const denom = Math.max(0.25, alpha);
      const unmixR = Math.max(0, Math.min(255, (r - bg0 * (1 - alpha)) / denom));
      const unmixG = Math.max(0, Math.min(255, (g - bg1 * (1 - alpha)) / denom));
      const unmixB = Math.max(0, Math.min(255, (b - bg2 * (1 - alpha)) / denom));
      data[offset] = Math.round(bestR * wRef + unmixR * (1 - wRef));
      data[offset + 1] = Math.round(bestG * wRef + unmixG * (1 - wRef));
      data[offset + 2] = Math.round(bestB * wRef + unmixB * (1 - wRef));
      data[offset + 3] = Math.max(1, Math.min(254, Math.round(alpha * 255)));
    }

    function clearPixel(offset: number) {
      data[offset] = 0;
      data[offset + 1] = 0;
      data[offset + 2] = 0;
      data[offset + 3] = 0;
    }

    let outFound = false, outBestR = 0, outBestG = 0, outBestB = 0, outAlpha = 1;
    let spRed = 0, spGreen = 0, spBlue = 0, spPixelContrast = 0, spCurLayer = 0;
    let spIsOuter = false, spFitLimitSq = 0;
    let spBest = Infinity, spBestR = 0, spBestG = 0, spBestB = 0, spAlpha = 1, spFound = false;
    let spMeanR = 0, spMeanG = 0, spMeanB = 0, spMeanW = 0;

    function evalCandidate(other: number, distWeighted: number, allowSame: boolean): number {
      const otherLayer = layer[other];
      if (otherLayer === 1) return -1;
      if (!spIsOuter) {
        if (otherLayer && otherLayer < spCurLayer) return 0;
        if (otherLayer === spCurLayer && !allowSame) return 0;
      }
      const otherBand = bandIndex[other];
      if (otherBand >= 0 && solvedAlpha[otherBand] < 0.85) return 0;

      const ref = other * 4;
      const refR = otherBand >= 0 ? origR[otherBand] : data[ref];
      const refG = otherBand >= 0 ? origG[otherBand] : data[ref + 1];
      const refB = otherBand >= 0 ? origB[otherBand] : data[ref + 2];
      const fr = refR - bg0, fg = refG - bg1, fb = refB - bg2;
      const contrast = fr * fr + fg * fg + fb * fb;
      if (contrast < 225) return 0;
      if (!spIsOuter && otherLayer === spCurLayer && contrast <= spPixelContrast * 1.35) return 0;
      if (spIsOuter && contrast <= spPixelContrast * 1.5) return 0;

      if (!allowSame && distWeighted <= 3.2) {
        const w = 1 / distWeighted;
        spMeanR += refR * w;
        spMeanG += refG * w;
        spMeanB += refB * w;
        spMeanW += w;
      }

      const fit = (spRed * fr + spGreen * fg + spBlue * fb) / contrast;
      if (fit > 0 && fit <= 1.05) {
        const clampedFit = fit > 1 ? 1 : fit;
        const er = spRed - clampedFit * fr, eg = spGreen - clampedFit * fg, eb = spBlue - clampedFit * fb;
        const error = er * er + eg * eg + eb * eb;
        const score = error + distWeighted * 12;
        if (error <= spFitLimitSq && score < spBest) {
          spBest = score;
          spBestR = refR;
          spBestG = refG;
          spBestB = refB;
          spAlpha = clampedFit;
          spFound = true;
        }
      }
      return otherLayer === 0 ? 1 : 0;
    }

    function solvePixel(pixel: number, r: number, g: number, b: number, curLayer: number, isOuter: boolean) {
      spRed = r - bg0;
      spGreen = g - bg1;
      spBlue = b - bg2;
      spPixelContrast = spRed * spRed + spGreen * spGreen + spBlue * spBlue;
      spCurLayer = curLayer;
      spIsOuter = isOuter;
      const col = pixel % width, row = (pixel - col) / width;

      spBest = Infinity;
      spBestR = 0;
      spBestG = 0;
      spBestB = 0;
      spAlpha = 1;
      spFound = false;
      spMeanR = 0;
      spMeanG = 0;
      spMeanB = 0;
      spMeanW = 0;
      spFitLimitSq = isOuter ? Math.min(maxFitErrorSq * 0.55, spPixelContrast * 0.32) : maxFitErrorSq;
      const maxDist = isOuter ? radius + 1 : radius + 2;

      for (let pass = 0; pass < 2; pass++) {
        const allowSame = pass === 1;
        if (allowSame && (spFound || isOuter)) break;
        for (let d = 0; d < 8; d++) {
          const dx = rayDirs[d][0], dy = rayDirs[d][1], stepLen = rayDirs[d][2];
          for (let distance = 1; distance <= maxDist; distance++) {
            const x = col + dx * distance, y = row + dy * distance;
            if (x < 0 || y < 0 || x >= width || y >= height) break;
            const status = evalCandidate(y * width + x, distance * stepLen, allowSame);
            if (status === -1 && !isOuter) break;
            if (status === 1) break;
          }
        }
        // Check curved-normal knight offsets only when cardinal/diagonal rays lack a tight fit.
        if (!spFound || spBest > 140) {
          for (let k = 0; k < knightOffsets.length; k++) {
            const x = col + knightOffsets[k][0], y = row + knightOffsets[k][1];
            if (x < 0 || y < 0 || x >= width || y >= height) continue;
            evalCandidate(y * width + x, knightOffsets[k][2], allowSame);
          }
        }
      }

      // Fallback to local solid-neighbor average at multi-color outline/fill junctions.
      if (!spFound && spMeanW > 0) {
        const refR = spMeanR / spMeanW, refG = spMeanG / spMeanW, refB = spMeanB / spMeanW;
        const fr = refR - bg0, fg = refG - bg1, fb = refB - bg2;
        const contrast = fr * fr + fg * fg + fb * fb;
        if (contrast >= 400 && (!isOuter || contrast > spPixelContrast * 1.5)) {
          const fit = (spRed * fr + spGreen * fg + spBlue * fb) / contrast;
          if (fit > 0.02 && fit < 0.98) {
            const er = spRed - fit * fr, eg = spGreen - fit * fg, eb = spBlue - fit * fb;
            const error = er * er + eg * eg + eb * eb;
            const meanLimitSq = isOuter ? Math.min(maxFitErrorSq * 0.6, spPixelContrast * 0.35) : maxFitErrorSq * 1.6;
            if (error <= meanLimitSq) {
              spBestR = Math.round(refR);
              spBestG = Math.round(refG);
              spBestB = Math.round(refB);
              spAlpha = fit;
              spFound = true;
            }
          }
        }
      }

      outFound = spFound;
      outBestR = spBestR;
      outBestG = spBestG;
      outBestB = spBestB;
      outAlpha = spAlpha;
    }

    for (let index = tail - 1; index >= 0; index--) {
      const pixel = queue[index], offset = pixel * 4;
      const r = origR[index], g = origG[index], b = origB[index];
      const red = r - bg0, green = g - bg1, blue = b - bg2;
      const pixelContrast = red * red + green * green + blue * blue;

      if (!paper && pixelContrast <= bgNoiseSq) {
        clearPixel(offset);
        solvedAlpha[index] = 0;
        continue;
      }

      solvePixel(pixel, r, g, b, layer[pixel], false);

      if (outFound && outAlpha < 0.98) {
        if (outAlpha < 0.03 && layer[pixel] === 2) {
          clearPixel(offset);
          solvedAlpha[index] = 0;
        } else {
          writeDecontaminated(offset, r, g, b, outBestR, outBestG, outBestB, outAlpha);
          solvedAlpha[index] = outAlpha;
        }
      } else if (!outFound && layer[pixel] === 2) {
        unsolvedLayer2.push(index);
      }
    }

    // Thin-tip propagation pass for unsolved layer=2 pixels (e.g. 1-2px hair strands or whiskers).
    let remaining = unsolvedLayer2;
    for (let iter = 0; iter < 2 && remaining.length > 0; iter++) {
      const nextRemaining: number[] = [];
      for (let u = 0; u < remaining.length; u++) {
        const index = remaining[u], pixel = queue[index], offset = pixel * 4;
        const r = origR[index], g = origG[index], b = origB[index];
        const red = r - bg0, green = g - bg1, blue = b - bg2;
        const pixelContrast = red * red + green * green + blue * blue;
        const col = pixel % width, row = (pixel - col) / width;
        let best = Infinity, bestR = 0, bestG = 0, bestB = 0, alpha = 1, found = false;
        for (let d = 0; d < 8; d++) {
          const dx = rayDirs[d][0], dy = rayDirs[d][1], stepLen = rayDirs[d][2];
          for (let distance = 1; distance <= radius + 3; distance++) {
            const x = col + dx * distance, y = row + dy * distance;
            if (x < 0 || y < 0 || x >= width || y >= height) break;
            const other = y * width + x;
            if (layer[other] === 1) break;
            const ob = bandIndex[other];
            if (ob >= 0 && solvedAlpha[ob] < 0.35) continue;
            const ref = other * 4;
            const refR = data[ref], refG = data[ref + 1], refB = data[ref + 2];
            const fr = refR - bg0, fg = refG - bg1, fb = refB - bg2;
            const contrast = fr * fr + fg * fg + fb * fb;
            if (contrast <= pixelContrast * 1.35 || contrast < 225) continue;
            const fit = (red * fr + green * fg + blue * fb) / contrast;
            if (fit <= 0.02 || fit >= 0.98) continue;
            const er = red - fit * fr, eg = green - fit * fg, eb = blue - fit * fb;
            const error = er * er + eg * eg + eb * eb;
            const score = error + distance * stepLen * 12;
            if (error <= maxFitErrorSq && score < best) {
              best = score;
              bestR = refR;
              bestG = refG;
              bestB = refB;
              alpha = fit;
              found = true;
            }
          }
        }
        if (found) {
          if (alpha < 0.03) {
            clearPixel(offset);
            solvedAlpha[index] = 0;
          } else {
            writeDecontaminated(offset, r, g, b, bestR, bestG, bestB, alpha);
            solvedAlpha[index] = alpha;
          }
        } else {
          nextRemaining.push(index);
        }
      }
      remaining = nextRemaining;
    }

    // Fallback for isolated 1-2px tips or stray fringe pixels with no deep foreground neighbor:
    // smoothly feather pixels close to background color so no harsh opaque gray dot survives on dark backgrounds.
    if (!paper && remaining.length > 0) {
      const softLimitSq = 3 * (bgLimit + 18) ** 2;
      for (let u = 0; u < remaining.length; u++) {
        const index = remaining[u], pixel = queue[index], offset = pixel * 4;
        const r = origR[index], g = origG[index], b = origB[index];
        const red = r - bg0, green = g - bg1, blue = b - bg2;
        const pixelContrast = red * red + green * green + blue * blue;
        if (pixelContrast <= softLimitSq) {
          const ratio = Math.max(0, Math.min(1, (pixelContrast - toleranceSq) / Math.max(1, softLimitSq - toleranceSq)));
          if (ratio < 0.04) {
            clearPixel(offset);
            solvedAlpha[index] = 0;
          } else if (ratio < 0.98) {
            const denom = Math.max(0.28, ratio);
            data[offset] = Math.max(0, Math.min(255, Math.round((r - bg0 * (1 - ratio)) / denom)));
            data[offset + 1] = Math.max(0, Math.min(255, Math.round((g - bg1 * (1 - ratio)) / denom)));
            data[offset + 2] = Math.max(0, Math.min(255, Math.round((b - bg2 * (1 - ratio)) / denom)));
            data[offset + 3] = Math.max(1, Math.min(254, Math.round(ratio * 255)));
            solvedAlpha[index] = ratio;
          }
        }
      }
    }

    // Monotonicity guard: inner band pixels (layer >= 3) stay opaque if all adjacent outer-layer pixels are opaque.
    for (let index = layer2End; index < tail; index++) {
      if (solvedAlpha[index] >= 0.98) continue;
      const pixel = queue[index], curLayer = layer[pixel];
      const col = pixel % width, row = (pixel - col) / width;
      let minOuterAlpha = 1;
      for (let d = 0; d < 8; d++) {
        const nx = col + rayDirs[d][0], ny = row + rayDirs[d][1];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (layer[np] === curLayer - 1) {
          const nb = bandIndex[np];
          const na = nb >= 0 ? solvedAlpha[nb] : 1;
          if (na < minOuterAlpha) minOuterAlpha = na;
        }
      }
      if (minOuterAlpha >= 0.88) {
        const offset = pixel * 4;
        data[offset] = origR[index];
        data[offset + 1] = origG[index];
        data[offset + 2] = origB[index];
        data[offset + 3] = 255;
        solvedAlpha[index] = 1;
      }
    }

    // Outer-shell AA recovery: rescue genuine low-alpha anti-aliased fringe pixels that flood fill crossed.
    for (let i = 0; i < outerShell.length; i++) {
      const pixel = outerShell[i], offset = pixel * 4;
      const col = pixel % width, row = (pixel - col) / width;
      let hasLiveNeighbor = false;
      for (let d = 0; d < 8; d++) {
        const nx = col + rayDirs[d][0], ny = row + rayDirs[d][1];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (layer[np] === 2 && data[np * 4 + 3] >= 32) {
          hasLiveNeighbor = true;
          break;
        }
      }
      if (!hasLiveNeighbor) continue;
      const r = outerOrigR[i], g = outerOrigG[i], b = outerOrigB[i];
      solvePixel(pixel, r, g, b, 1, true);
      if (outFound && outAlpha >= 0.05 && outAlpha < 0.65) {
        writeDecontaminated(offset, r, g, b, outBestR, outBestG, outBestB, outAlpha, 0.5);
      }
    }

    return 'recovered';
  } finally {
    releaseScratchPool(pooled);
  }
}
