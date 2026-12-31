import { GIFEncoder, applyPalette, quantize } from "gifenc";
import { STORY_LENGTH, type StoryMode } from "../stories";
import { renderSingleStickerCanvas, type SliceOptions } from "./sticker-processor";

const SIZE = 240;
const AREA = SIZE * SIZE;
const CENTER = (SIZE - 1) / 2;
const ACCENTS = [[0, 0, 0], [33, 28, 47], [255, 244, 204], [255, 199, 69], [255, 255, 255]];
const CLEAR = 0, INK = 1, PAPER = 2, GOLD = 3, WHITE = 4;

function indexPoses(poses: Uint8ClampedArray[]) {
  const samples = new Uint32Array(poses.length * AREA);
  let count = 0;
  for (const rgba of poses) {
    const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, AREA);
    const start = count;
    for (let index = 0; index < AREA; index++) {
      if (rgba[index * 4 + 3] >= 128) samples[count++] = pixels[index];
    }
    if (count === start) throw new Error("Empty sticker in story");
  }
  const colors = quantize(new Uint8Array(samples.slice(0, count).buffer), 256 - ACCENTS.length, { format: "rgb444" });
  const indexed = poses.map((rgba) => {
    const pixels = applyPalette(rgba, colors, "rgb444");
    for (let index = 0; index < AREA; index++) {
      pixels[index] = rgba[index * 4 + 3] < 128 ? CLEAR : pixels[index] + ACCENTS.length;
    }
    return pixels;
  });
  return { indexed, palette: [...ACCENTS, ...colors] };
}

function peel(front: Uint8Array, back: Uint8Array, progress: number) {
  const frame = front.slice();
  const edge = 2 * SIZE * (1 - progress);
  const curl = 10 + 23 * Math.sin(Math.PI * progress);
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      const index = row * SIZE + col;
      const bend = (row - col) ** 2 / (6 * SIZE);
      const distance = edge - (row + col + bend);
      if (distance < 0) {
        frame[index] = back[index];
      } else if (distance < curl && front[index] !== CLEAR) {
        if (distance < 2.5 || distance > curl - 2) frame[index] = INK;
        else if (distance < curl * 0.25) frame[index] = GOLD;
        else if (distance < curl * 0.77) frame[index] = PAPER;
        else frame[index] = WHITE;
      }
    }
  }
  return frame;
}

function turnPanel(first: Uint8Array, second: Uint8Array, progress: number) {
  const frame = new Uint8Array(AREA);
  const edge = (SIZE + 60) * (1 - progress) - 30;
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      const index = row * SIZE + col;
      const distance = col + (row - CENTER) * 0.32 - edge;
      frame[index] = distance < 0 ? first[index] : second[index];
      if (Math.abs(distance) < 6 && (first[index] || second[index])) {
        frame[index] = Math.abs(distance) < 3 ? WHITE : INK;
      }
    }
  }
  return frame;
}

function impact(pose: Uint8Array, scale: number, burst: number) {
  const corners = [pose[0], pose[SIZE - 1], pose[AREA - SIZE], pose[AREA - 1]];
  const backdrop = corners.every((color) => color === corners[0]) ? corners[0] : CLEAR;
  const frame = new Uint8Array(AREA).fill(backdrop);
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      const index = row * SIZE + col;
      const horizontal = col - CENTER, vertical = row - CENTER;
      const sourceCol = Math.round(CENTER + horizontal / scale);
      const sourceRow = Math.round(CENTER + vertical / scale);
      if (sourceCol >= 0 && sourceCol < SIZE && sourceRow >= 0 && sourceRow < SIZE) {
        frame[index] = pose[sourceRow * SIZE + sourceCol];
      }
      if (frame[index] !== CLEAR && frame[index] !== backdrop) continue;
      const radius = Math.hypot(horizontal, vertical);
      const angle = Math.atan2(vertical, horizontal);
      const start = 109 - burst * (36 + 13 * Math.cos(angle * 7));
      if (radius < start || radius > 116) continue;
      const width = (radius - start) / (116 - start);
      const offset = Math.abs(Math.sin(angle * 13));
      if (offset < 0.6 * width) frame[index] = offset < 0.38 * width ? INK : WHITE;
    }
  }
  return frame;
}

function* storyFrames(mode: StoryMode, [first, second, third]: Uint8Array[]) {
  yield { pixels: first, delay: 750 };
  if (mode === "flip") {
    for (const progress of [0.1, 0.18, 0.27, 0.39, 0.52, 0.65, 0.76, 0.85, 0.92]) {
      yield { pixels: peel(first, second, progress), delay: 50 };
    }
    yield { pixels: second, delay: 1130 };
    for (const progress of [0.86, 0.72, 0.54, 0.35, 0.2, 0.1]) {
      yield { pixels: peel(first, second, progress), delay: 50 };
    }
  } else {
    for (const progress of [0.16, 0.32, 0.52, 0.74, 0.9]) {
      yield { pixels: turnPanel(first, second, progress), delay: 50 };
    }
    yield { pixels: second, delay: 700 };
    for (const [scale, burst] of [[0.68, 0.4], [0.86, 0.75], [1, 1], [0.95, 0.65], [1, 0.35]]) {
      yield { pixels: impact(third, scale, burst), delay: 60 };
    }
    yield { pixels: third, delay: 1150 };
  }
}

export async function renderStoryGif(
  masterImageUrl: string,
  options: SliceOptions,
  mode: StoryMode,
  cellIndices: readonly number[],
  signal: AbortSignal
): Promise<{ blob: Blob; poster: Blob }> {
  if (cellIndices.length !== STORY_LENGTH[mode]) throw new Error("Incomplete story");
  const poses: Uint8ClampedArray[] = [];
  for (const cellIndex of cellIndices) {
    signal.throwIfAborted();
    const canvas = await renderSingleStickerCanvas(masterImageUrl, cellIndex, options, SIZE);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    poses.push(context.getImageData(0, 0, SIZE, SIZE).data);
    canvas.width = canvas.height = 0;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  signal.throwIfAborted();
  const { indexed, palette } = indexPoses(poses);
  const encoder = GIFEncoder();
  let frameIndex = 0;
  let poster: Blob | undefined;
  for (const { pixels, delay } of storyFrames(mode, indexed)) {
    signal.throwIfAborted();
    encoder.writeFrame(pixels, SIZE, SIZE, {
      palette: frameIndex === 0 ? palette : undefined,
      transparent: true, transparentIndex: CLEAR, dispose: 2, repeat: 0, delay,
    });
    if (frameIndex === 0) {
      // bytes() snapshots the complete first frame. Append the GIF trailer to
      // that copy only, preserving its exact palette, transparency and framing.
      poster = new Blob([encoder.bytes(), new Uint8Array([0x3b])], { type: "image/gif" });
    }
    if (++frameIndex % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  encoder.finish();
  if (!poster) throw new Error("Missing story frame");
  return { blob: new Blob([encoder.bytes()], { type: "image/gif" }), poster };
}
