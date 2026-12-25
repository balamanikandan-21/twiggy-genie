/**
 * /api/* on the web host is a pure passthrough to the Twiggy API (including the
 * graders' POST /api/eval/token), so either host can be submitted as the live link.
 */
import type { NextRequest } from "next/server";
import { forward } from "@/lib/upstream";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // a Genie turn can take a while, plus a Render cold start

type Ctx = { params: Promise<{ path: string[] }> };

async function handle(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return forward(req, `/api/${path.map(encodeURIComponent).join("/")}`);
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
