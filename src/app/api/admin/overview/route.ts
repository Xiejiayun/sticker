import { adminJson, requireAdminSession } from "@/lib/admin-auth";
import { getAdminOverview } from "@/lib/admin-service";

export async function GET(request: Request) {
  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  try {
    const overview = await getAdminOverview();
    return adminJson({
      adminEmail: guard.session.user.email,
      currentSessionId: guard.session.session?.id ?? null,
      overview,
    });
  } catch (err) {
    console.error("[admin/overview] Failed to load overview:", err);
    return adminJson({ error: "Failed to load admin overview" }, { status: 500 });
  }
}
