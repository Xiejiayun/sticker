import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import { checkStudioMutation } from "@/lib/studio-request";
import {
  getObjectReadUrl,
  isOwnedLookSheetUrl,
  isOwnedReferenceUrl,
  isR2Configured,
  referenceExists,
} from "@/lib/r2";

const PreviewRequestSchema = z.object({
  urls: z.array(z.string().url().max(2048)).min(1).max(5),
});

/**
 * Re-issues short-lived signed read URLs for already-uploaded reference images
 * owned by the authenticated user (e.g. when restoring a Studio draft after
 * switching language or reloading the page).
 */
export async function POST(request: Request) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const failure = checkStudioMutation(request);
  if (failure) return failure;

  const body = await request.json().catch(() => null);
  const parsed = PreviewRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid preview request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }

  const userId = session.user.id;
  const uniqueUrls = Array.from(new Set(parsed.data.urls));

  const resolved = await Promise.all(
    uniqueUrls.map(async (url) => {
      const owned =
        isOwnedReferenceUrl(url, userId) ||
        (typeof isOwnedLookSheetUrl === "function" && isOwnedLookSheetUrl(url, userId));
      if (!owned) return null;
      if (!(await referenceExists(url))) return null;
      const previewUrl = await getObjectReadUrl(url, 3600);
      return { url, previewUrl };
    })
  ).catch(() => null);

  if (!resolved) {
    return NextResponse.json({ error: "Reference previews temporarily unavailable" }, { status: 503 });
  }

  return NextResponse.json({
    items: resolved.filter((item): item is { url: string; previewUrl: string } => item !== null),
  });
}
