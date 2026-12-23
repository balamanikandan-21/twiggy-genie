/**
 * Reads a Genie chat response (the AI SDK UI message stream, sent as SSE) back
 * into plain data: the reply text, every tool call with its input and output,
 * and the metadata Genie attaches. Used by the tests and the eval script.
 */
export interface ParsedToolCall {
  id: string;
  name: string;
  input: unknown;
  output?: unknown;
  error?: string;
}

export interface ParsedTurn {
  text: string;
  toolCalls: ParsedToolCall[];
  metadata: Record<string, unknown>;
  errors: string[];
}

export function parseUIStream(body: string): ParsedTurn {
  const turn: ParsedTurn = { text: "", toolCalls: [], metadata: {}, errors: [] };
  const byId = new Map<string, ParsedToolCall>();
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    const id = String(chunk.toolCallId ?? "");
    switch (chunk.type) {
      case "text-delta":
        turn.text += String(chunk.delta ?? "");
        break;
      case "tool-input-available": {
        const call = { id, name: String(chunk.toolName), input: chunk.input };
        byId.set(id, call);
        turn.toolCalls.push(call);
        break;
      }
      case "tool-output-available":
        if (byId.has(id)) byId.get(id)!.output = chunk.output;
        break;
      case "tool-output-error":
      case "tool-input-error":
        if (byId.has(id)) byId.get(id)!.error = String(chunk.errorText ?? "error");
        break;
      case "start":
      case "finish":
      case "message-metadata":
        if (chunk.messageMetadata && typeof chunk.messageMetadata === "object") Object.assign(turn.metadata, chunk.messageMetadata);
        break;
      case "error":
        turn.errors.push(String(chunk.errorText ?? "error"));
        break;
    }
  }
  return turn;
}

/** Tool calls whose output is a Twiggy error object, e.g. { error: { code: "GUARDRAIL_BLOCKED" } }. */
export function errorCode(call: ParsedToolCall): string | null {
  const o = call.output as { error?: { code?: string } } | undefined;
  return o?.error?.code ?? null;
}
