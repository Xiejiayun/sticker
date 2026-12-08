import {
  adminJson,
  checkAdminMutation,
  requireAdminSession,
} from "@/lib/admin-auth";
import { adminDeletePack } from "@/lib/admin-service";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const mutationError = checkAdminMutation(request, { requireJson: false });
  if (mutationError) return mutationError;

  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;

  try {
    const result = await adminDeletePack(id);
    if (!result.ok) {
      if (result.error === "NOT_FOUND") {
        return adminJson({ error: "Pack not found" }, { status: 404 });
      }
      if (result.error === "IN_PROGRESS") {
        return adminJson(
          {
            error: "Pack is still in progress; mark it failed and refund first",
            code: result.error,
          },
          { status: 409 }
        );
      }
      return adminJson(
        {
          error: "Failed to clean up stored cloud images; DB record was preserved for retry",
          retryable: true,
        },
        { status: 502 }
      );
    }
    return adminJson(result);
  } catch (err) {
    console.error("[admin/packs/:id] Delete failed:", err);
    return adminJson({ error: "Failed to delete sticker pack" }, { status: 500 });
  }
}
