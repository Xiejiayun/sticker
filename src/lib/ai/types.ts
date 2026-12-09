export type StoreAssetKind = "cover" | "banner" | "icon";
export type ImageBackgroundMode = "transparent" | "opaque";
export type ImageQualityMode = "low" | "medium" | "high" | "auto";
export type LookExploreMode = "style_grid_2x2" | "variant_grid_2x2" | "single_refine";

export interface ReferenceImageInput {
  // Loaded from private storage for this request; only stable URLs are persisted.
  image: Blob;
  role: "character_anchor" | "character" | "pet" | "outfit" | "prop";
}

export interface GenerateGridRequest {
  signal?: AbortSignal;
  prompt: string;
  aspectRatio: "1:1";
  resolution: "1K" | "2K" | "4K";
  gridSize: "3x3" | "4x4";
  referenceImages: ReferenceImageInput[];
  slotsPreview?: Array<{ index: number; caption: string }>;
  background?: ImageBackgroundMode;
  quality?: ImageQualityMode;
  opaqueFallbackPrompt?: string;
}

export interface GenerateAssetRequest {
  signal?: AbortSignal;
  kind: StoreAssetKind;
  prompt: string;
  aspectRatio: "1:1" | "16:9";
  resolution: "1K" | "2K";
  referenceImages: ReferenceImageInput[];
  background?: ImageBackgroundMode;
  quality?: ImageQualityMode;
  opaqueFallbackPrompt?: string;
}

export interface GenerateLookRequest {
  signal?: AbortSignal;
  mode: LookExploreMode;
  prompt: string;
  aspectRatio: "1:1";
  resolution: "1K";
  referenceImages: ReferenceImageInput[];
  candidateLabels?: string[];
  background?: ImageBackgroundMode;
  quality?: ImageQualityMode;
  opaqueFallbackPrompt?: string;
}

export interface GenerateGridResult {
  imageBytes: Uint8Array;
  mimeType: "image/png" | "image/webp" | "image/jpeg" | "image/svg+xml";
  providerJobId?: string;
  rawMeta?: Record<string, unknown>;
}

export interface ImageProvider {
  readonly name: string;
  readonly nativeTransparentBackground?: boolean;
  generateGrid(req: GenerateGridRequest): Promise<GenerateGridResult>;
  generateAsset(req: GenerateAssetRequest): Promise<GenerateGridResult>;
  generateLook(req: GenerateLookRequest): Promise<GenerateGridResult>;
}
