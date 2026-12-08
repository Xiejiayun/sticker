import { adminJson, requireAdminSession } from "@/lib/admin-auth";
import { listAdminUsers, type AdminUserSort } from "@/lib/admin-service";

const ALLOWED_SORTS = new Set<AdminUserSort>([
  "newest",
  "lastLogin",
  "balance",
  "packs",
  "spent",
]);

export async function GET(request: Request) {
  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;
  const search = params.get("search")?.trim() ?? "";
  const sortRaw = params.get("sort")?.trim() ?? "newest";
  const sort: AdminUserSort = ALLOWED_SORTS.has(sortRaw as AdminUserSort)
    ? (sortRaw as AdminUserSort)
    : "newest";
  const page = Number(params.get("page") ?? "1");
  const pageSize = Number(params.get("pageSize") ?? "20");

  try {
    const data = await listAdminUsers({ search, sort, page, pageSize });
    return adminJson(data);
  } catch (err) {
    console.error("[admin/users] Failed to list users:", err);
    return adminJson({ error: "Failed to load users" }, { status: 500 });
  }
}
