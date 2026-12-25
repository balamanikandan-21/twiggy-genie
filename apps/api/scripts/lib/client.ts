/** Minimal Genie client over HTTP: eval tokens and chat turns. Works against local or deployed servers. */
import { parseUIStream, type ParsedTurn } from "../../src/agent/ui-stream.ts";

export interface TurnResult extends ParsedTurn {
  status: number;
  conversationId: string;
  latencyMs: number;
}

export async function evalToken(base: string, profile: Record<string, unknown>): Promise<string> {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  if (!r.ok) throw new Error(`eval token failed: ${r.status} ${await r.text()}`);
  return ((await r.json()) as { token: string }).token;
}

export async function chatTurn(base: string, token: string, message: string, conversationId?: string): Promise<TurnResult> {
  const t0 = Date.now();
  const r = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message, ...(conversationId && { conversation_id: conversationId }) }),
  });
  const body = await r.text();
  const latencyMs = Date.now() - t0;
  const parsed = r.ok ? parseUIStream(body) : { text: "", toolCalls: [], metadata: {}, errors: [body.slice(0, 300)] };
  // The server saves the turn just after the stream closes.
  await new Promise((ok) => setTimeout(ok, 150));
  return { ...parsed, status: r.status, conversationId: r.headers.get("x-conversation-id") ?? conversationId ?? "", latencyMs };
}

export async function getJson<T>(base: string, path: string, token: string): Promise<T> {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return (await r.json()) as T;
}
