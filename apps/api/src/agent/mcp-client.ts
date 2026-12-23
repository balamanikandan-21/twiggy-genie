/**
 * Genie's connection to the Twiggy MCP server.
 *
 * Genie is an ordinary MCP client: it POSTs to /mcp over Streamable HTTP with
 * the signed-in user's own bearer token, exactly as Claude Desktop or the
 * graders' client would. So Genie gets the same tools, the same per-user
 * auth and the same server-side guardrails, and cannot reach the database
 * any other way to change it.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export interface ToolError {
  error: { code: string; message: string; details?: unknown };
}
export type ToolOutcome = { ok: true; data: Record<string, unknown> } | ({ ok: false } & ToolError);

export interface TwiggyMcp {
  tools: Tool[];
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  close(): Promise<void>;
}

function parseError(content: unknown): ToolError {
  const first = Array.isArray(content) ? content[0] : undefined;
  if (first && typeof first === "object" && "text" in first && typeof first.text === "string") {
    try {
      const parsed = JSON.parse(first.text) as Partial<ToolError>;
      if (parsed.error?.code) return parsed as ToolError;
    } catch {
      /* fall through */
    }
    return { error: { code: "TOOL_ERROR", message: first.text.slice(0, 300) } };
  }
  return { error: { code: "TOOL_ERROR", message: "Tool failed without a message" } };
}

export async function connectTwiggyMcp(url: string, token: string): Promise<TwiggyMcp> {
  const client = new Client({ name: "twiggy-genie", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  const { tools } = await client.listTools();

  // One call at a time. The model may ask for add_to_cart and preview_order in
  // the same step; running them in parallel could preview a half-built cart.
  let queue: Promise<unknown> = Promise.resolve();
  const call = (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    const run = queue.then(async (): Promise<ToolOutcome> => {
      const res = await client.callTool({ name, arguments: args });
      if (res.isError) return { ok: false, ...parseError(res.content) };
      const data = (res.structuredContent ?? {}) as Record<string, unknown>;
      return { ok: true, data };
    });
    queue = run.catch(() => undefined);
    return run;
  };

  return { tools, call, close: () => client.close() };
}
