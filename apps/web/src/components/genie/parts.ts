import type { UIMessage } from "ai";

/** Metadata the API attaches to each assistant message (see apps/api/src/routes/chat.ts). */
export interface GenieMeta {
  conversation_id?: string;
  turn?: number;
  mode?: "act" | "clarify";
  model?: string;
  usage?: { input_tokens: number; output_tokens: number };
  tool_calls?: number;
  latency_ms?: number;
  trace?: { tool: string; ok: boolean; code?: string; ms: number; by: "mcp" | "genie" }[];
}
export type GenieMessage = UIMessage<GenieMeta>;

export interface ToolPart {
  type: string;
  toolCallId: string;
  toolName?: string;
  state: "input-streaming" | "input-available" | "output-available" | "output-error" | string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

export const isToolPart = (p: { type: string }): p is ToolPart & { type: string } => p.type.startsWith("tool-") || p.type === "dynamic-tool";
export const toolNameOf = (p: ToolPart) => (p.type === "dynamic-tool" ? (p.toolName ?? "tool") : p.type.slice("tool-".length));

/** A tool output that is a refusal from the server or from Genie's own guard. */
export function toolError(p: ToolPart): { code: string; message: string } | null {
  if (p.state === "output-error") return { code: "ERROR", message: p.errorText ?? "The tool failed." };
  const out = p.output as { error?: { code?: string; message?: string } } | undefined;
  if (p.state === "output-available" && out?.error) return { code: out.error.code ?? "ERROR", message: out.error.message ?? "" };
  return null;
}

export const textOf = (m: GenieMessage) =>
  m.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("");
