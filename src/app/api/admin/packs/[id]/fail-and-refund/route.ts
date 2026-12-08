import { z } from "zod";
import {
  adminJson,
  checkAdminMutation,
  requireAdminSession,
} from "@/lib/admin-auth";
import { adminFailAndRefundPack } from "@/lib/admin-service";

const FailRefundSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const mutationError = checkAdminMutation(request, { requireJson: true });
  if (mutationError) return mutationError;

  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    return adminJson({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = FailRefundSchema.safeParse(body);
  if (!parsed.success) {
    return adminJson({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const result = await adminFailAndRefundPack({
      packId: id,
      adminEmail: guard.session.user.email,
      reason: parsed.data.reason,
    });

    if (!result.ok) {
      if (result.error === "NOT_FOUND") {
        return adminJson({ error: "Pack not found" }, { status: 404 });
      }
      return adminJson(
        { error: "Only PENDING or PROCESSING packs can be marked failed and refunded" },
        { status: 409 }
      );
    }

    return adminJson(result);
  } catch (err) {
    console.error("[admin/packs/:id/fail-and-refund] Failed:", err);
    return adminJson({ error: "Failed to fail and refund pack" }, { status: 500 });
  }
}
