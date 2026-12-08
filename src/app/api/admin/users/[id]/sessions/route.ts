import {
  adminJson,
  checkAdminMutation,
  requireAdminSession,
} from "@/lib/admin-auth";
import { revokeAdminUserSessions } from "@/lib/admin-service";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const mutationError = checkAdminMutation(request, { requireJson: false });
  if (mutationError) return mutationError;

  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;
  if (!id || id.length > 128) {
    return adminJson({ error: "Invalid user ID" }, { status: 400 });
  }

  const sessionId = new URL(request.url).searchParams.get("sessionId")?.trim() || undefined;

  try {
    const result = await revokeAdminUserSessions({
      userId: id,
      sessionId,
      currentAdminSessionId: guard.session.session?.id ?? null,
    });

    if (!result.ok) {
      if (result.error === "USER_NOT_FOUND") {
        return adminJson({ error: "User not found" }, { status: 404 });
      }
      return adminJson(
        { error: "Cannot revoke your own active admin session", code: result.error },
        { status: 409 }
      );
    }

    return adminJson(result);
  } catch (err) {
    console.error("[admin/users/:id/sessions] Revoke failed:", err);
    return adminJson({ error: "Failed to revoke sessions" }, { status: 500 });
  }
}
