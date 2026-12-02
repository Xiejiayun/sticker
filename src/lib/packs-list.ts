import { STYLE_PRESETS } from "@/config/styles";
import { CUSTOM_THEME_ID, THEME_PACKS } from "@/config/themes";
import { UUID_RE } from "@/lib/pack-request-id";

const CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;

export type PackStatusFilter = "ALL" | "COMPLETED" | "OTHER";

export interface DecodedPackCursor {
  createdAtMicro: string;
  id: string;
}

export function encodePackCursor(createdAtMicro: string, id: string): string {
  const json = JSON.stringify({ c: createdAtMicro, i: id });
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodePackCursor(cursor: string): DecodedPackCursor | null {
  try {
    const padded =
      cursor.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (cursor.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      c?: unknown;
      i?: unknown;
    };
    if (
      typeof parsed.c !== "string" ||
      typeof parsed.i !== "string" ||
      !CURSOR_TS_RE.test(parsed.c) ||
      !UUID_RE.test(parsed.i)
    ) {
      return null;
    }
    return { createdAtMicro: parsed.c, id: parsed.i };
  } catch {
    return null;
  }
}

export function normalizePackStatusFilter(value: string | null): PackStatusFilter {
  if (value === "COMPLETED" || value === "OTHER") return value;
  return "ALL";
}

export function normalizePackPageLimit(value: string | null, fallback = 24): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(50, parsed);
}

export function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function findMatchingPresetIds(query: string, localize: (message: string) => string = (message) => message): {
  styleIds: string[];
  themeIds: string[];
} {
  const q = query.trim().toLowerCase();
  if (!q) return { styleIds: [], themeIds: [] };

  const styleIds = STYLE_PRESETS.filter(
    (s) =>
      s.id.toLowerCase().includes(q) ||
      s.nameZh.toLowerCase().includes(q) ||
      s.nameEn.toLowerCase().includes(q) ||
      localize(s.nameEn).toLowerCase().includes(q)
  ).map((s) => s.id);

  const themeIds = THEME_PACKS.filter(
    (t) =>
      t.id.toLowerCase().includes(q) ||
      t.nameZh.toLowerCase().includes(q) ||
      t.nameEn.toLowerCase().includes(q) ||
      localize(t.nameEn).toLowerCase().includes(q)
  ).map((t) => t.id);

  if ("自定义主题".includes(q) || "custom theme".includes(q) || CUSTOM_THEME_ID.includes(q) || localize("Custom").toLowerCase().includes(q)) {
    themeIds.push(CUSTOM_THEME_ID);
  }

  return { styleIds, themeIds };
}
