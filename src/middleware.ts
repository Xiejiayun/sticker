import createMiddleware from "next-intl/middleware";
import { NextRequest } from "next/server";
import { routing } from "./i18n/routing";
import { preferredLocale } from "./i18n/locales";

const intlMiddleware = createMiddleware(routing);

export default function middleware(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("accept-language", preferredLocale(request));
  return intlMiddleware(new NextRequest(request, { headers }));
}

export const config = {
  matcher: ["/((?!api|media|_next|_vercel|.*\\..*).*)"],
};
