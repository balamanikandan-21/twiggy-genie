"use client";
/**
 * Browser-side calls. Everything goes to this origin; the proxy adds the bearer
 * token from the httpOnly cookie, so this code never sees a token.
 */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(path, {
    ...rest,
    headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    cache: "no-store",
  });
  if (res.status === 401 && !path.startsWith("/session/")) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    throw new ApiError(401, "UNAUTHORIZED", "Please sign in again.");
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "ERROR", friendly(err?.message, err?.details) ?? `Something went wrong (${res.status}).`);
  }
  return data as T;
}

function friendly(message?: string, details?: unknown): string | undefined {
  // Zod validation errors from the API carry field details; show the first one plainly.
  const issues = (details as { issues?: { path?: (string | number)[]; message?: string }[] } | undefined)?.issues;
  if (issues?.length) {
    const i = issues[0]!;
    return `${i.path?.join(".") || "input"}: ${i.message}`;
  }
  return message;
}
