import routes from "../.open-next/static-routes.json";
import { pages } from "./public-routes.json";
import { extractLocalePrefix, preferredLocale } from "../src/i18n/locales.ts";
import { serveMedia } from "./media.js";

function applySecurityHeaders(headers) {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
}

function redirect(url, status = 307, extraHeaders = {}) {
  return new Response(null, {
    status,
    headers: { Location: url.href, "Cache-Control": "private, no-store", ...extraHeaders },
  });
}

function hasSessionCookie(request) {
  return /session_token=/i.test(request.headers.get("cookie") ?? "");
}

async function forwardToOpenNext(request, env, ctx) {
  const { default: worker } = await import("../.open-next/worker.js");
  return worker.fetch(request, env, ctx);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/media/")) return serveMedia(request, env);
    // Cookie-less GET /api/auth/get-session fast-path: return null JSON at the edge
    // without loading the OpenNext bundle or querying Neon when no session cookie is present.
    if (
      request.method === "GET" &&
      url.pathname === "/api/auth/get-session" &&
      !hasSessionCookie(request)
    ) {
      return new Response("null", {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Sticker-Auth-Fastpath": "1",
        },
      });
    }
    // Keep authorization, cookies, mutations and all API responses in Next/Better Auth.
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return forwardToOpenNext(request, env, ctx);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const path = url.pathname.replace(/\/$/, "");

    // Locale links retain the clean URLs while saving the selected language.
    const prefixed = extractLocalePrefix(path);
    if (prefixed) {
      const locale = prefixed.locale;
      const rest = prefixed.pathname;
      const legacyPack = rest.match(/^\/packs\/([^/]+)$/);
      if (legacyPack && legacyPack[1] !== "view") {
        url.pathname = "/packs/view";
        try {
          url.searchParams.set("id", decodeURIComponent(legacyPack[1]));
        } catch {
          return new Response("Invalid pack ID", { status: 400 });
        }
      } else {
        url.pathname = rest || "/";
      }
      const secureAttr = url.protocol === "https:" ? "; Secure" : "";
      return redirect(url, 307, {
        "Set-Cookie": `NEXT_LOCALE=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secureAttr}`,
      });
    }

    const legacyPack = path.match(/^\/packs\/([^/]+)$/);
    if (legacyPack && legacyPack[1] !== "view") {
      url.pathname = "/packs/view";
      try {
        url.searchParams.set("id", decodeURIComponent(legacyPack[1]));
      } catch {
        return new Response("Invalid pack ID", { status: 400 });
      }
      return redirect(url);
    }

    // Never expose internal pre-rendered static page snapshots directly.
    if (path === "/__pages" || path.startsWith("/__pages/")) {
      return new Response("Not found", {
        status: 404,
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    if (path === "/admin") {
      if (path !== url.pathname) {
        url.pathname = path;
        return redirect(url, 308);
      }
      // Fast-path unauthenticated requests to 404 without waking the SSR worker.
      if (!hasSessionCookie(request)) {
        return new Response("Not found", {
          status: 404,
          headers: { "Cache-Control": "private, no-store" },
        });
      }
      return forwardToOpenNext(request, env, ctx);
    }

    if (pages.includes(path)) {
      if (path !== "" && path !== url.pathname) {
        url.pathname = path;
        return redirect(url, 308);
      }
      const locale = preferredLocale(request);
      const routeKey = `/${locale}${path}`;
      const assetBase = routes[routeKey];
      if (!assetBase) return new Response("Static page unavailable", { status: 503 });
      const rsc = request.headers.get("RSC") === "1";
      url.pathname = `${assetBase}.${rsc ? "rsc" : "html"}`;
      url.search = "";
      // Do not forward browser cookies, conditional headers or RSC headers to Assets.
      const asset = await env.ASSETS.fetch(new Request(url, { method: request.method }));
      if (!asset.ok) return new Response("Static page unavailable", { status: 503 });
      const headers = new Headers(asset.headers);
      headers.set("Content-Type", rsc ? "text/x-component; charset=utf-8" : "text/html; charset=utf-8");
      headers.set("Cache-Control", "private, no-cache, must-revalidate");
      headers.set("Vary", "Cookie, Accept-Language, RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Accept-Encoding");
      headers.set("X-Sticker-Rendering", "static");
      headers.set("X-Sticker-Locale", locale);
      headers.set("Content-Language", locale);
      applySecurityHeaders(headers);
      return new Response(asset.body, { status: asset.status, headers });
    }
    // Unknown pages must not load the SSR bundle or masquerade as the home page.
    const asset = await env.ASSETS.fetch(request);
    return asset.status === 404 ? new Response("Not found", { status: 404 }) : asset;
  },
};
