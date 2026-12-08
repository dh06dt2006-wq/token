// Cloudflare Worker: CORS proxy for FPT AI token API.
// Only needed if the browser blocks direct calls to token-api.fpt.ai (CORS error).
// Deploy: Cloudflare dashboard → Workers → Create → paste this file → Deploy.
// Then in the app's Settings set Base URL = https://<your-worker>.workers.dev/v1
const UPSTREAM = "https://token-api.fpt.ai";
// Optional: restrict which sites may use your proxy, e.g. ["https://yourname.github.io"]. Empty = allow all.
const ALLOWED_ORIGINS = [];

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const allow = !ALLOWED_ORIGINS.length || ALLOWED_ORIGINS.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": allow ? origin || "*" : "null",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (!allow) return new Response("Forbidden origin", { status: 403, headers: cors });

    const url = new URL(request.url);

    // GET /fetch?url=https://… — lets the web app's "read web page" tool load pages that don't allow CORS.
    if (url.pathname === "/fetch") {
      const target = url.searchParams.get("url") || "";
      if (!/^https?:\/\//i.test(target)) return new Response("Bad url", { status: 400, headers: cors });
      const page = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0 (compatible; FPTChat/1.0)" }, redirect: "follow" });
      const h = new Headers({ "Content-Type": page.headers.get("Content-Type") || "text/plain", ...cors });
      return new Response(page.body, { status: page.status, headers: h });
    }

    if (!url.pathname.startsWith("/v1/")) return new Response("Not found", { status: 404, headers: cors });

    const upstream = await fetch(UPSTREAM + url.pathname + url.search, {
      method: request.method,
      headers: {
        Authorization: request.headers.get("Authorization") || "",
        "Content-Type": request.headers.get("Content-Type") || "application/json",
      },
      body: request.method === "GET" ? undefined : request.body,
    });
    const headers = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
