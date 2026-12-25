import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { API_URL, SESSION_COOKIE } from "./upstream";
import type { Profile } from "./types";

/** For server components on signed-in pages: the profile, or a redirect to /login. */
export async function requireProfile(next: string): Promise<Profile> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) redirect(`/login?next=${encodeURIComponent(next)}`);
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/me`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
  } catch {
    throw new Error("The Twiggy API did not answer. It may be waking up; reload in a minute.");
  }
  if (res.status === 401) redirect(`/login?next=${encodeURIComponent(next)}&expired=1`);
  if (!res.ok) throw new Error(`Could not load your profile (${res.status}).`);
  return (await res.json()) as Profile;
}

/** Server-side GET to the API with the signed-in user's token (null on 404). */
export async function apiServer<T>(path: string): Promise<T | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const res = await fetch(`${API_URL}${path}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" }).catch(() => null);
  if (!res || !res.ok) return null;
  return (await res.json()) as T;
}
