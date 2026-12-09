import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "@/lib/auth";
import { checkStudioMutation, checkUserRateLimit } from "@/lib/studio-request";
import {
  buildObjectUrl,
  createPresignedUploadUrl,
  getObjectReadUrl,
  isR2Configured,
  referenceExists,
} from "@/lib/r2";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // max 10MB
const PRESIGN_RATE_LIMIT = { limit: 30, windowMs: 60_000 };

const EXT_MAP: Record<"image/jpeg" | "image/png" | "image/webp", string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const PresignSchema = z
  .object({
    contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    fileSize: z.number().int().positive().max(MAX_UPLOAD_BYTES).optional(),
    size: z.number().int().positive().max(MAX_UPLOAD_BYTES).optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .refine(
    (data) => typeof data.fileSize === "number" || typeof data.size === "number",
    { message: "fileSize is required", path: ["fileSize"] }
  )
  .transform((data) => ({
    contentType: data.contentType,
    fileSize: data.fileSize ?? data.size!,
    sha256: data.sha256,
  }));

export async function POST(request: Request) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const failure = checkStudioMutation(request);
  if (failure) return failure;
  if (typeof checkUserRateLimit === "function") {
    const rateLimited = checkUserRateLimit("uploads-presign", session.user.id, PRESIGN_RATE_LIMIT);
    if (rateLimited) return rateLimited;
  }

  const body = await request.json().catch(() => null);
  const parsed = PresignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid upload request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (!isR2Configured()) {
    return NextResponse.json({ error: "Image storage is not configured" }, { status: 503 });
  }

  const { contentType, fileSize, sha256 } = parsed.data;
  const ext = EXT_MAP[contentType] ?? "jpg";
  const key = `refs/${session.user.id}/${sha256 ?? crypto.randomUUID()}.${ext}`;

  if (sha256) {
    const objectUrl = buildObjectUrl(key);
    if (await referenceExists(objectUrl)) {
      const previewUrl = await getObjectReadUrl(objectUrl);
      return NextResponse.json({
        mode: "r2",
        alreadyExists: true,
        url: objectUrl,
        objectUrl,
        previewUrl,
        uploadUrl: null,
        method: "PUT",
        headers: {},
      });
    }
  }

  const signed = await createPresignedUploadUrl({
    key,
    contentType,
    fileSize,
  });

  return NextResponse.json({
    mode: "r2",
    alreadyExists: false,
    uploadUrl: signed.uploadUrl,
    url: signed.url,
    objectUrl: signed.url,
    previewUrl: null,
    method: "PUT",
    headers: { "Content-Type": contentType },
  });
}
