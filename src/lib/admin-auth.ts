import { NextResponse } from "next/server";
import { getServerSession } from "@/lib/auth";
import { isAdminEmail } from "@/lib/access-control";

export const ADMIN_NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
} as const;

export function adminJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", ADMIN_NO_STORE_HEADERS["Cache-Control"]);
  return NextResponse.json(body, { ...init, headers });
}

export type AdminSession = NonNullable<Awaited<ReturnType<typeof getServerSession>>>;

/**
 * Returns the live DB-verified session (bypassing cookie cache) only if the
 * signed-in user's email matches the admin allowlist.
 */
export async function getAdminSession(headers: Headers): Promise<AdminSession | null> {
  const session = await getServerSession(headers, { disableCookieCache: true });
  if (!session?.user || !isAdminEmail(session.user.email)) {
    return null;
  }
  return session;
}

export type AdminGuardResult =
  | { ok: true; session: AdminSession }
  | { ok: false; response: NextResponse };

export async function requireAdminSession(headers: Headers): Promise<AdminGuardResult> {
  const session = await getServerSession(headers, { disableCookieCache: true });
  if (!session?.user) {
    return {
      ok: false,
      response: adminJson({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  if (!isAdminEmail(session.user.email)) {
    return {
      ok: false,
      response: adminJson({ error: "Forbidden" }, { status: 403 }),
    };
  }
  return { ok: true, session };
}

/**
 * Validates same-origin CSRF protection and content-type for admin mutations.
 */
export function checkAdminMutation(
  request: Request,
  options?: { requireJson?: boolean }
): NextResponse | null {
  let expectedOrigin: string | null = null;
  for (const candidate of [process.env.BETTER_AUTH_URL, request.url]) {
    if (!candidate) continue;
    try {
      expectedOrigin = new URL(candidate).origin;
      break;
    } catch {
      // Fall through to next candidate
    }
  }
  const origin = request.headers.get("origin");
  if (origin !== null && (!expectedOrigin || origin !== expectedOrigin)) {
    return adminJson({ error: "Cross-origin request not allowed" }, { status: 403 });
  }
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (origin === null && secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return adminJson({ error: "Cross-site request not allowed" }, { status: 403 });
  }
  const requireJson = options?.requireJson ?? true;
  if (requireJson) {
    const mediaType = request.headers
      .get("content-type")
      ?.split(";", 1)[0]
      .trim()
      .toLowerCase();
    if (mediaType !== "application/json") {
      return adminJson({ error: "Expected application/json" }, { status: 415 });
    }
  }
  return null;
}
