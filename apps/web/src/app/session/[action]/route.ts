/**
 * Browser sessions for the Genie web app.
 *
 *   POST /session/signup  { email, password, name, diet, allergens, city, budget, address }
 *   POST /session/login   { email, password }
 *   POST /session/logout
 *
 * The API returns a bearer token; we keep it in an httpOnly, Secure, SameSite=Lax
 * cookie and hand the browser only the public profile. Page JavaScript can never
 * read the token, so an injected script cannot steal it.
 */
import type { NextRequest } from "next/server";
import { API_URL, SESSION_COOKIE, SESSION_MAX_AGE, json } from "@/lib/upstream";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // first request may wake the API on Render's free plan

const ACTIONS = new Set(["signup", "login", "logout"]);

function sameSite(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    return !!origin && new URL(origin).host === req.nextUrl.host;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!ACTIONS.has(action)) return json(404, { error: { code: "NOT_FOUND", message: "Unknown session action" } });
  if (!sameSite(req)) return json(403, { error: { code: "CSRF_BLOCKED", message: "Cross-site request refused." } });

  const secure = req.nextUrl.protocol === "https:";

  if (action === "logout") {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    if (token) {
      // Revoke on the server too; ignore failures, the cookie goes either way.
      await fetch(`${API_URL}/api/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => undefined);
    }
    const res = json(200, { ok: true });
    res.headers.append("set-cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`);
    return res;
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/api/auth/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await req.text(),
      cache: "no-store",
    });
  } catch {
    return json(502, { error: { code: "UPSTREAM_UNREACHABLE", message: "The Twiggy API did not answer. It may be waking up; try again in a minute." } });
  }
  const data = (await upstream.json().catch(() => ({}))) as { token?: string; user?: unknown; error?: unknown };
  if (!upstream.ok || !data.token) return json(upstream.status || 500, data.error ? { error: data.error } : { error: { code: "AUTH_FAILED", message: "Sign-in failed." } });

  const res = json(upstream.status, { user: data.user });
  res.headers.append(
    "set-cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(data.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}${secure ? "; Secure" : ""}`,
  );
  return res;
}
