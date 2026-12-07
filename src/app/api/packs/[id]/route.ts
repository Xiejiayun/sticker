import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { getServerSession } from "@/lib/auth";
import { getDb, stickerPacks } from "@/db";
import {
  deletePackStoreAssets,
  deletePackThumb,
  deleteR2Object,
  getObjectReadUrl,
  isOwnedReferenceUrl,
  isR2Configured,
} from "@/lib/r2";
import { UUID_RE } from "@/lib/pack-request-id";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }
  const db = getDb();
  const rows = await db
    .select()
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const pack = rows[0];
  const [masterImageUrl, referenceImages] = await Promise.all([
    pack.masterImageUrl ? getObjectReadUrl(pack.masterImageUrl) : Promise.resolve(null),
    Promise.all(
      (pack.referenceImages ?? []).map(async (ref) => ({
        ...ref,
        previewUrl: await getObjectReadUrl(ref.url),
      }))
    ),
  ]);

  return NextResponse.json({
    pack: {
      ...pack,
      masterImageUrl,
      referenceImages,
    },
  });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const db = getDb();
  const rows = await db
    .select({
      id: stickerPacks.id,
      status: stickerPacks.status,
      masterImageUrl: stickerPacks.masterImageUrl,
      referenceImages: stickerPacks.referenceImages,
    })
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const pack = rows[0];
  if (pack.status === "PENDING" || pack.status === "PROCESSING") {
    return NextResponse.json(
      { error: "Cannot delete a pack while generation is in progress" },
      { status: 409 }
    );
  }

  // Protect reference images shared with any other pack owned by this user;
  // only remove references that are exclusive to the deleted pack.
  const ownRefUrls = Array.from(
    new Set(
      (pack.referenceImages ?? [])
        .map((ref) => ref?.url)
        .filter(
          (url): url is string =>
            typeof url === "string" && isR2Configured() && isOwnedReferenceUrl(url, session.user.id)
        )
    )
  );

  let unreferencedRefUrls: string[] = [];
  let retainedSharedReferences = 0;
  if (ownRefUrls.length > 0) {
    const otherPacks = await db
      .select({ referenceImages: stickerPacks.referenceImages })
      .from(stickerPacks)
      .where(and(eq(stickerPacks.userId, session.user.id), ne(stickerPacks.id, id)));

    const sharedUrls = new Set<string>();
    for (const other of otherPacks) {
      for (const ref of other.referenceImages ?? []) {
        if (typeof ref?.url === "string") sharedUrls.add(ref.url);
      }
    }

    unreferencedRefUrls = ownRefUrls.filter((url) => !sharedUrls.has(url));
    retainedSharedReferences = ownRefUrls.length - unreferencedRefUrls.length;
  }

  // Delete cloud storage objects BEFORE removing the database record so any
  // storage failure keeps the pack record intact for safe, idempotent retry.
  if (pack.masterImageUrl || unreferencedRefUrls.length > 0 || isR2Configured()) {
    try {
      const r2Ready = isR2Configured();
      await Promise.all([
        pack.masterImageUrl ? deleteR2Object(pack.masterImageUrl) : Promise.resolve(),
        r2Ready ? deletePackStoreAssets(session.user.id, id) : Promise.resolve(),
        r2Ready && typeof deletePackThumb === "function"
          ? deletePackThumb(session.user.id, id)
          : Promise.resolve(),
        ...unreferencedRefUrls.map((refUrl) => deleteR2Object(refUrl)),
      ]);
    } catch (err) {
      console.error(`[pack:${id}] Failed to delete R2 objects; preserving DB record for retry:`, err);
      return NextResponse.json(
        {
          error: "Failed to clean up stored cloud images. The pack was kept so you can retry deletion.",
          retryable: true,
        },
        { status: 502 }
      );
    }
  }

  await db
    .delete(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .returning({ id: stickerPacks.id });

  return NextResponse.json({
    ok: true,
    storageCleaned: true,
    retainedSharedReferences,
  });
}
