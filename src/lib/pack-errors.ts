export const PACK_SAVE_UNCONFIRMED = "Could not confirm whether the sticker pack was saved.";

export function deletedPackResponse(packId: string) {
  return Response.json(
    { error: "Sticker pack deleted", code: "PACK_DELETED", packId: packId.toLowerCase() },
    { status: 410, headers: { "Cache-Control": "private, no-store" } }
  );
}

/** Older writes could store a Drizzle error including query parameters. Leave the row untouched. */
export function packErrorMessage(message: string | null): string | null {
  return message && /^\s*Failed query:/i.test(message) ? PACK_SAVE_UNCONFIRMED : message;
}
