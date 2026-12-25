/**
 * Forwarding to the Twiggy API on Render.
 *
 * The web app is a thin "backend for frontend": the browser only ever talks to
 * this origin. Two kinds of callers come through here:
 *
 * - MCP clients and graders' scripts send their own `Authorization: Bearer`
 *   header. It is forwarded untouched, so /mcp and /api/eval/token on this host
 *   behave exactly like the API itself.
 * - The Genie web UI has no token in JavaScript. Its token lives in an httpOnly
 *   cookie, and the proxy turns that cookie into the bearer header on the way out.
 *
 * Cookie-authenticated writes must come from this site (Origin check), which
 * blocks cross-site request forgery. Bearer requests skip that check because a
 * forged cross-site request cannot attach someone else's bearer header.
 */
import type { NextRequest } from "next/server";

export const API_URL = (process.env.API_URL ?? "https://twiggy-genie-api-ycxb.onrender.com").replace(/\/+$/, "");
export const SESSION_COOKIE = "tg_session";
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // matches the API's 30-day session tokens

// Hop-by-hop and host-specific headers never cross the proxy. Encoding and
// length are dropped because fetch() has already decoded the body.
const DROP_REQUEST = new Set(["host", "connection", "keep-alive", "transfer-encoding", "te", "upgrade", "cookie", "content-length", "accept-encoding"]);
const DROP_RESPONSE = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "set-cookie"]);

export function json(status: number, body: unknown) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** True when a state-changing, cookie-authenticated request comes from another site. */
function crossSite(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "cross-site";
  try {
    return new URL(origin).host !== req.nextUrl.host;
  } catch {
    return true;
  }
}

export async function forward(req: NextRequest, upstreamPath: string): Promise<Response> {
  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!DROP_REQUEST.has(key.toLowerCase())) headers.set(key, value);
  });

  const cookieToken = req.cookies.get(SESSION_COOKIE)?.value;
  const usesCookie = !headers.has("authorization") && !!cookieToken;
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (usesCookie) {
    if (isWrite && crossSite(req)) {
      return json(403, { error: { code: "CSRF_BLOCKED", message: "Cross-site request refused." } });
    }
    headers.set("authorization", `Bearer ${cookieToken}`);
  }

  const body = ["GET", "HEAD"].includes(req.method) ? undefined : await req.arrayBuffer();
  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}${upstreamPath}${req.nextUrl.search}`, {
      method: req.method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    return json(502, { error: { code: "UPSTREAM_UNREACHABLE", message: "The Twiggy API did not answer. It may be waking up; try again in a minute." } });
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!DROP_RESPONSE.has(key.toLowerCase())) out.set(key, value);
  });
  // Pass the body through as a stream, so Genie's reply and MCP's SSE arrive as they are produced.
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
