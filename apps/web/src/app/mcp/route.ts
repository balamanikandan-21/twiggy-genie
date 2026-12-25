/** /mcp on the web host forwards to the Twiggy MCP server unchanged (Streamable HTTP). */
import type { NextRequest } from "next/server";
import { forward } from "@/lib/upstream";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const handle = (req: NextRequest) => forward(req, "/mcp");

export { handle as GET, handle as POST, handle as DELETE };
