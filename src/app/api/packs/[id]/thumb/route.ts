import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getServerSession } from "@/lib/auth";
import { getDb, stickerPacks } from "@/db";
import { isR2Configured, uploadPackThumb } from "@/lib/r2";
import { MAX_THUMB_BYTES, PackMasterUnavailableError, detectImageMimeType } from "@/lib/storage/media";
import { UUID_RE } from "@/lib/pack-request-id";

function checkThumbOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (origin === null) {
    const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      return NextResponse.json(
        { error: "Cross-origin request not allowed", code: "ORIGIN_MISMATCH" },
        { status: 403 }
      );
    }
    return null;
  }
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    // Ignore malformed request URL.
  }
  for (const candidate of [process.env.BETTER_AUTH_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (!candidate) continue;
    try {
      allowed.add(new URL(candidate).origin);
    } catch {
      // Ignore invalid configured URL.
    }
  }
  if (!allowed.has(origin)) {
    return NextResponse.json(
      { error: "Cross-origin request not allowed", code: "ORIGIN_MISMATCH" },
      { status: 403 }
    );
  }
  return null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const originFailure = checkThumbOrigin(request);
  if (originFailure) return originFailure;

  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "image/webp") {
    return NextResponse.json({ error: "Expected image/webp" }, { status: 415 });
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }

  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (!Number.isFinite(parsedLength) || parsedLength <= 0) {
      return NextResponse.json({ error: "Empty or invalid thumbnail payload" }, { status: 400 });
    }
    if (parsedLength > MAX_THUMB_BYTES) {
      return NextResponse.json(
        { error: `Thumbnail exceeds ${MAX_THUMB_BYTES} bytes limit` },
        { status: 413 }
      );
    }
  }

  const db = getDb();
  const rows = await db
    .select({
      id: stickerPacks.id,
      status: stickerPacks.status,
      masterImageUrl: stickerPacks.masterImageUrl,
    })
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const pack = rows[0];
  if (pack.status !== "COMPLETED" || !pack.masterImageUrl) {
    return NextResponse.json(
      { error: "Pack must be completed before uploading a thumbnail" },
      { status: 409 }
    );
  }

  let bytes: Uint8Array;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_THUMB_BYTES) {
          await reader.cancel().catch(() => {});
          return NextResponse.json(
            { error: `Thumbnail exceeds ${MAX_THUMB_BYTES} bytes limit` },
            { status: 413 }
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await request.arrayBuffer());
  }
  if (bytes.byteLength === 0) {
    return NextResponse.json({ error: "Empty thumbnail payload" }, { status: 400 });
  }
  if (bytes.byteLength > MAX_THUMB_BYTES) {
    return NextResponse.json(
      { error: `Thumbnail exceeds ${MAX_THUMB_BYTES} bytes limit` },
      { status: 413 }
    );
  }
  if (detectImageMimeType(bytes) !== "image/webp") {
    return NextResponse.json({ error: "Invalid WebP image data" }, { status: 400 });
  }

  const headers = { "Cache-Control": "no-store" };
  try {
    const { created } = await uploadPackThumb({
      userId: session.user.id,
      packId: pack.id,
      masterImageUrl: pack.masterImageUrl,
      body: bytes,
    });
    return NextResponse.json({ ok: true, created }, { status: created ? 201 : 200, headers });
  } catch (err) {
    if (err instanceof PackMasterUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 409, headers });
    }
    console.error("[thumb] Thumbnail upload failed:", err);
    return NextResponse.json({ error: "Thumbnail storage unavailable" }, { status: 503, headers });
  }
}
