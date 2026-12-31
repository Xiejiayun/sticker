import { NextResponse } from "next/server";
import { and, eq, ne, sql } from "drizzle-orm";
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
import { isDeletedPack } from "@/lib/credits";
import { deletedPackResponse, packErrorMessage } from "@/lib/pack-errors";
import { UUID_RE } from "@/lib/pack-request-id";

const STALE_PACK_MS = 6 * 60 * 1000;
const STALE_PACK_ERROR_MESSAGE = "Generation timed out and credits were refunded";

async function safeRefundStalePack(params: {
  packId: string;
  userId: string;
  creditsCost: number;
}): Promise<{ refunded: boolean; balance: number } | null> {
  let failFn:
    | ((input: {
        packId: string;
        userId: string;
        creditsCost: number;
        errorMessage: string;
        refundNote: string;
      }) => Promise<{ refunded: boolean; balance: number }>)
    | null = null;
  let waitUntilRunner:
    | (<T>(task: () => Promise<T>, label: string, retries?: number) => Promise<T | null>)
    | null = null;

  try {
    const creditsMod = await import("@/lib/credits");
    if (typeof creditsMod.failPackAndRefundCredits === "function") {
      failFn = creditsMod.failPackAndRefundCredits;
    }
  } catch (err) {
    console.error(`[pack:${params.packId}] Failed to load credits module for stale refund:`, err);
    return null;
  }

  if (!failFn) return null;

  try {
    const reqMod = await import("@/lib/studio-request");
    if (typeof reqMod.runWithWaitUntil === "function") {
      waitUntilRunner = reqMod.runWithWaitUntil;
    }
  } catch {
    // Fallback to direct retry below.
  }

  const task = () =>
    failFn!({
      packId: params.packId,
      userId: params.userId,
      creditsCost: params.creditsCost,
      errorMessage: STALE_PACK_ERROR_MESSAGE,
      refundNote: `Auto refund for timed out pack ${params.packId}`,
    });

  if (waitUntilRunner) {
    return waitUntilRunner(task, `pack:${params.packId}:stale-refund`);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await task();
    } catch (err) {
      if (attempt === 0) continue;
      console.error(`[pack:${params.packId}] Stale pack refund failed:`, err);
      return null;
    }
  }
  return null;
}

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
    if (await isDeletedPack(session.user.id, id)) return deletedPackResponse(id);
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  let pack = rows[0];
  const createdAtMs =
    pack.createdAt instanceof Date
      ? pack.createdAt.getTime()
      : typeof pack.createdAt === "string"
        ? Date.parse(pack.createdAt)
        : NaN;
  if (
    (pack.status === "PENDING" || pack.status === "PROCESSING") &&
    Number.isFinite(createdAtMs) &&
    Date.now() - createdAtMs > STALE_PACK_MS
  ) {
    const healed = await safeRefundStalePack({
      packId: pack.id,
      userId: session.user.id,
      creditsCost: pack.creditsCost,
    });
    if (healed?.refunded) {
      pack = {
        ...pack,
        status: "FAILED",
        errorMessage: STALE_PACK_ERROR_MESSAGE,
        updatedAt: new Date(),
      };
    } else if (healed) {
      // Another worker or completion raced ahead — re-read latest state.
      const latest = await db
        .select()
        .from(stickerPacks)
        .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
        .limit(1)
        .catch(() => []);
      if (latest[0]) pack = latest[0];
    }
  }

  const [masterImageUrl, referenceImages] = await Promise.all([
    pack.masterImageUrl
      ? getObjectReadUrl(pack.masterImageUrl).catch(() => null)
      : Promise.resolve(null),
    Promise.all(
      (pack.referenceImages ?? []).map(async (ref) => ({
        ...ref,
        previewUrl: await getObjectReadUrl(ref.url).catch(() => null),
      }))
    ),
  ]);

  return NextResponse.json({
    pack: {
      ...pack,
      errorMessage: packErrorMessage(pack.errorMessage),
      masterImageUrl,
      referenceImages,
    },
  });
}

function checkDeleteOrigin(request: Request): Response | null {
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

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(request.headers, { disableCookieCache: true });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const originFailure = checkDeleteOrigin(request);
  if (originFailure) return originFailure;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  const db = getDb();
  const rows = await db
    .select({
      id: stickerPacks.id,
      status: stickerPacks.status,
      creditsCost: stickerPacks.creditsCost,
      createdAt: stickerPacks.createdAt,
      masterImageUrl: stickerPacks.masterImageUrl,
      referenceImages: stickerPacks.referenceImages,
    })
    .from(stickerPacks)
    .where(and(eq(stickerPacks.id, id), eq(stickerPacks.userId, session.user.id)))
    .limit(1);

  if (rows.length === 0) {
    return NextResponse.json({ error: "Pack not found" }, { status: 404 });
  }

  let pack = rows[0];
  if (pack.status === "PENDING" || pack.status === "PROCESSING") {
    const createdAtMs =
      pack.createdAt instanceof Date
        ? pack.createdAt.getTime()
        : typeof pack.createdAt === "string"
          ? Date.parse(pack.createdAt)
          : NaN;
    if (Number.isFinite(createdAtMs) && Date.now() - createdAtMs > STALE_PACK_MS) {
      const healed = await safeRefundStalePack({
        packId: pack.id,
        userId: session.user.id,
        creditsCost: pack.creditsCost ?? 0,
      });
      if (healed?.refunded) {
        pack = { ...pack, status: "FAILED" };
      }
    }
    if (pack.status === "PENDING" || pack.status === "PROCESSING") {
      return NextResponse.json(
        { error: "Cannot delete a pack while generation is in progress" },
        { status: 409 }
      );
    }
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
    let sharedUrls: Set<string>;
    if (typeof db.execute === "function" && typeof sql === "function") {
      // Filter matching URLs directly inside PostgreSQL instead of streaming
      // every pack's JSONB reference_keys array into the Worker isolate.
      const urlList = sql.join(
        ownRefUrls.map((url) => sql`${url}`),
        sql`, `
      );
      const sharedResult = await db.execute<{ url: string }>(sql`
        select distinct elem->>'url' as url
        from ${stickerPacks} sp,
             jsonb_array_elements(sp.reference_keys) as elem
        where sp.user_id = ${session.user.id}
          and sp.id <> ${id}::uuid
          and elem->>'url' in (${urlList})
      `);
      sharedUrls = new Set(
        sharedResult.rows
          .map((row) => row.url)
          .filter((url): url is string => typeof url === "string")
      );
    } else {
      const otherPacks = await db
        .select({ referenceImages: stickerPacks.referenceImages })
        .from(stickerPacks)
        .where(and(eq(stickerPacks.userId, session.user.id), ne(stickerPacks.id, id)));

      sharedUrls = new Set<string>();
      for (const other of otherPacks) {
        for (const ref of other.referenceImages ?? []) {
          if (typeof ref?.url === "string") sharedUrls.add(ref.url);
        }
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
      // Store uploads check the master after writing. Remove it before listing their keys.
      if (pack.masterImageUrl) await deleteR2Object(pack.masterImageUrl);
      // PostgreSQL returns the canonical UUID. R2 keys are case-sensitive.
      await Promise.all([
        r2Ready ? deletePackStoreAssets(session.user.id, pack.id) : Promise.resolve(),
        r2Ready && typeof deletePackThumb === "function"
          ? deletePackThumb(session.user.id, pack.id)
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
