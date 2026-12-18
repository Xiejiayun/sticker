declare module "gifenc" {
  export function quantize(data: Uint8Array, maxColors: number, options: { format: "rgb444" }): number[][];
  export function applyPalette(data: Uint8ClampedArray, palette: number[][], format: "rgb444"): Uint8Array;
  export function GIFEncoder(): {
    writeFrame(pixels: Uint8Array, width: number, height: number, options: {
      palette?: number[][];
      transparent: boolean;
      transparentIndex: number;
      dispose: number;
      repeat: number;
      delay: number;
    }): void;
    finish(): void;
    bytes(): Uint8Array<ArrayBuffer>;
  };
}
