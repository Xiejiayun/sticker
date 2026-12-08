import { adminJson, requireAdminSession } from "@/lib/admin-auth";
import { getAdminUserDetail } from "@/lib/admin-service";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;
  if (!id || id.length > 128) {
    return adminJson({ error: "Invalid user ID" }, { status: 400 });
  }

  try {
    const detail = await getAdminUserDetail(id);
    if (!detail) {
      return adminJson({ error: "User not found" }, { status: 404 });
    }
    return adminJson({
      ...detail,
      currentAdminSessionId: guard.session.session?.id ?? null,
    });
  } catch (err) {
    console.error("[admin/users/:id] Failed to load user detail:", err);
    return adminJson({ error: "Failed to load user detail" }, { status: 500 });
  }
}
