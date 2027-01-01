"use client";

import { memo, useMemo, type CSSProperties } from "react";
import { useCopy } from "@/i18n/useCopy";
import type { CaptionFontPreset } from "@/config/fonts";
import type { StylePreset } from "@/config/styles";
import {
  buildStickerTextOutlineShadow,
  classifySlotVisual,
  getStyleVisualTreatment,
  type SlotMoodMotif,
  type StyleSurfaceKind,
} from "@/lib/studio-slot-preview";

interface StickerSlotPreviewProps {
  slotIndex: number;
  pose: string;
  poseZh?: string;
  previewEmoji?: string;
  caption: string;
  showCaption: boolean;
  isEmpty: boolean;
  style: StylePreset;
  resolvedFont: CaptionFontPreset;
  primaryReferenceUrl?: string;
  lockedAnchorUrl?: string;
  darkBg: boolean;
}

function MotifDecor({
  motif,
  color,
  darkBg,
}: {
  motif: SlotMoodMotif;
  color: string;
  darkBg: boolean;
}) {
  const stroke = darkBg ? "rgba(255,255,255,0.28)" : color;
  switch (motif) {
    case "burst":
    case "shock":
    case "sunburst":
      return (
        <svg
          viewBox="0 0 120 96"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-55"
        >
          <g stroke={stroke} strokeWidth="2.2" strokeLinecap="round">
            <line x1="14" y1="16" x2="24" y2="26" />
            <line x1="106" y1="16" x2="96" y2="26" />
            <line x1="8" y1="48" x2="20" y2="48" />
            <line x1="112" y1="48" x2="100" y2="48" />
            <line x1="18" y1="78" x2="28" y2="70" />
            <line x1="102" y1="78" x2="92" y2="70" />
          </g>
        </svg>
      );
    case "hearts":
    case "blush":
      return (
        <svg
          viewBox="0 0 120 96"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-65"
        >
          <circle cx="18" cy="24" r="4" fill={color} opacity="0.45" />
          <circle cx="102" cy="28" r="3" fill={color} opacity="0.5" />
          <circle cx="24" cy="70" r="2.8" fill={color} opacity="0.4" />
          <circle cx="96" cy="68" r="4" fill={color} opacity="0.35" />
        </svg>
      );
    case "zzz":
    case "tears":
    case "sweat":
      return (
        <svg
          viewBox="0 0 120 96"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-55"
        >
          <path
            d="M14 28 Q20 22 26 28 T38 28"
            fill="none"
            stroke={stroke}
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M84 68 Q90 62 96 68 T108 68"
            fill="none"
            stroke={stroke}
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "confetti":
    case "coins":
    case "stars":
    case "sparkles":
    default:
      return (
        <svg
          viewBox="0 0 120 96"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-60"
        >
          <path
            d="M18 18 L20 23 L25 25 L20 27 L18 32 L16 27 L11 25 L16 23 Z"
            fill={color}
            opacity="0.7"
          />
          <path
            d="M101 20 L102.5 24 L106.5 25.5 L102.5 27 L101 31 L99.5 27 L95.5 25.5 L99.5 24 Z"
            fill={color}
            opacity="0.6"
          />
          <circle cx="20" cy="72" r="2.5" fill={color} opacity="0.55" />
          <circle cx="100" cy="70" r="2.5" fill={color} opacity="0.55" />
        </svg>
      );
  }
}

function surfacePatternStyle(kind: StyleSurfaceKind, darkBg: boolean, accent: string): CSSProperties {
  if (kind === "pixel") {
    const grid = darkBg ? "rgba(255,255,255,0.06)" : "rgba(30,27,46,0.06)";
    return {
      backgroundImage: `linear-gradient(${grid} 1px, transparent 1px), linear-gradient(90deg, ${grid} 1px, transparent 1px)`,
      backgroundSize: "10px 10px",
    };
  }
  if (kind === "manga" || kind === "comic") {
    const dot = darkBg ? "rgba(255,255,255,0.09)" : "rgba(30,27,46,0.09)";
    return {
      backgroundImage: `radial-gradient(${dot} 1.25px, transparent 1.25px)`,
      backgroundSize: "9px 9px",
    };
  }
  if (kind === "watercolor" || kind === "jelly" || kind === "clay3d") {
    return {
      backgroundImage: `radial-gradient(circle at 50% 42%, ${accent}${darkBg ? "33" : "38"} 0%, transparent 66%)`,
    };
  }
  return {};
}

export const StickerSlotPreview = memo(function StickerSlotPreview({
  slotIndex,
  pose,
  poseZh,
  previewEmoji,
  caption,
  showCaption,
  isEmpty,
  style,
  resolvedFont,
  primaryReferenceUrl,
  lockedAnchorUrl,
  darkBg,
}: StickerSlotPreviewProps) {
  const copy = useCopy();
  const treatment = useMemo(() => getStyleVisualTreatment(style.id), [style.id]);
  const mood = useMemo(
    () => classifySlotVisual(pose, caption, slotIndex, poseZh),
    [pose, caption, slotIndex, poseZh]
  );
  const trimmedCaption = caption.trim();
  const hasVisibleCaption = showCaption && trimmedCaption.length > 0;
  const textShadow = useMemo(
    () => buildStickerTextOutlineShadow(treatment.captionStroke),
    [treatment.captionStroke]
  );

  const stageBg = darkBg ? treatment.tintDarkBg : treatment.tintLightBg;
  const captionLength = Array.from(trimmedCaption).length;
  const hasJoinedScript = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(trimmedCaption);
  const captionSizeClass =
    captionLength <= 4
      ? "text-sm sm:text-[15px]"
      : captionLength <= 8
        ? "text-xs sm:text-[13px]"
        : "text-[11px]";

  return (
    <div
      data-testid={`slot-preview-${slotIndex}`}
      className={`relative flex min-h-32 w-full flex-col items-center justify-center gap-[10px] overflow-hidden rounded-xl border px-[6px] pt-[18px] pb-[8px] transition-colors ${
        darkBg ? "border-white/15" : "border-[#1E1B2E]/15"
      }`}
      style={{
        backgroundColor: stageBg,
        ...surfacePatternStyle(treatment.surfaceKind, darkBg, treatment.accentColor),
      }}
    >
      {isEmpty ? (
        <div
          className={`flex flex-col items-center justify-center gap-1 px-3 text-center ${
            darkBg ? "text-white/55" : "text-[#645E78]"
          }`}
        >
          <span className="text-lg opacity-70">{style.badgeEmoji}</span>
          <span className="text-[10px] font-bold leading-tight">
            {copy("Add a pose or caption to preview")}
          </span>
        </div>
      ) : (
        <>
          <MotifDecor motif={mood.motif} color={mood.accentColor} darkBg={darkBg} />

          {/* Main rough figure preview */}
          <div
            className="relative flex items-center justify-center transition-transform duration-200"
            style={{
              transform: `rotate(${mood.tiltDeg}deg)`,
            }}
          >
            <div
              className="relative h-[74px] w-[74px] overflow-hidden border-2 bg-white shadow-sm"
              style={{
                borderRadius: treatment.frameRadius,
                borderStyle: treatment.frameBorderStyle,
                borderColor: darkBg ? "rgba(255,255,255,0.65)" : "#1E1B2E",
                boxShadow:
                  treatment.surfaceKind === "pixel"
                    ? `2px 2px 0px ${treatment.accentColor}`
                    : `0 4px 10px ${treatment.accentColor}38`,
              }}
            >
              <img
                src={lockedAnchorUrl || primaryReferenceUrl || style.previewImage}
                alt={lockedAnchorUrl ? copy("Locked character look") : copy("Style preview")}
                width={74}
                height={74}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
                style={{
                  filter: lockedAnchorUrl ? undefined : treatment.imageFilter,
                  imageRendering:
                    !lockedAnchorUrl && treatment.surfaceKind === "pixel"
                      ? "pixelated"
                      : undefined,
                }}
              />
              {!lockedAnchorUrl && treatment.surfaceKind === "jelly" && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-transparent via-white/10 to-white/45"
                />
              )}
            </div>

            {/* When a real character look is locked, show a verified badge; otherwise show style corner swatch on raw photo */}
            {lockedAnchorUrl ? (
              <span
                className="absolute -bottom-1 -start-2 flex h-5 w-5 items-center justify-center rounded-full border border-[#1E1B2E] bg-[#0F766E] text-[10px] font-black text-white shadow-xs"
                title={copy("Locked character look")}
              >
                ✓
              </span>
            ) : primaryReferenceUrl ? (
              <div
                className="absolute -bottom-1 -start-2 h-6 w-6 overflow-hidden rounded-md border border-[#1E1B2E] bg-white shadow-xs"
                title={copy(style.nameEn)}
              >
                <img
                  src={style.previewImage}
                  alt={copy(style.nameEn)}
                  width={24}
                  height={24}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
              </div>
            ) : null}

            {/* Slot mood / action cue badge */}
            <span
              aria-hidden="true"
              className="absolute -end-2.5 -top-2 flex h-6 min-w-6 items-center justify-center rounded-full border border-[#1E1B2E] bg-white px-1 text-xs leading-none shadow-[1.5px_1.5px_0px_#1E1B2E]"
            >
              {previewEmoji ?? mood.badgeEmoji}
            </span>
          </div>

          {/* Live sticker caption preview in selected font */}
          {hasVisibleCaption && (
            <div
              className="pointer-events-none relative flex w-full justify-center"
              data-testid={`slot-preview-caption-${slotIndex}`}
            >
              <span
                dir="auto"
                className={`max-w-full px-1.5 text-center leading-tight [overflow-wrap:anywhere] ${captionSizeClass}`}
                style={{
                  fontFamily: resolvedFont.cssFontFamily,
                  fontWeight: resolvedFont.fontWeight,
                  fontStyle: resolvedFont.italic ? "italic" : "normal",
                  letterSpacing: hasJoinedScript ? "normal" : resolvedFont.letterSpacing,
                  color: treatment.captionFill,
                  textShadow,
                  transform: resolvedFont.previewRotateDeg
                    ? `rotate(${resolvedFont.previewRotateDeg}deg)`
                    : undefined,
                }}
              >
                {trimmedCaption}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
});
