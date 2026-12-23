/**
 * Chat with Genie from the terminal.
 *
 *   npm run try -w apps/api -- --profile '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}' \
 *       "something spicy under 300, no peanuts" "make it two" "yes"
 *
 * Options: --model <gemini id> (default: GENIE_MODEL), --base <url> (use a running server instead of a local one).
 */
import { google } from "@ai-sdk/google";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { withFallback } from "../src/agent/model.ts";
import { chatTurn, evalToken, getJson } from "./lib/client.ts";
import { startLocal } from "./lib/local-server.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const modelId = opt("model");
const remote = opt("base");
const profile = JSON.parse(opt("profile") ?? '{"diet":"nonveg","allergens":[],"city":"Bengaluru","budget":500}');
const messages = args;

const local = remote ? null : await startLocal(modelId ? withFallback([google(modelId) as LanguageModelV4]) : undefined);
const base = remote ?? local!.base;
try {
  const token = await evalToken(base, profile);
  let conversation: string | undefined;
  for (const m of messages) {
    const r = await chatTurn(base, token, m, conversation);
    conversation = r.conversationId;
    console.log(`\n\x1b[1m> ${m}\x1b[0m   (${r.latencyMs} ms, mode ${r.metadata.mode ?? "?"}, model ${r.metadata.model ?? "?"})`);
    for (const c of r.toolCalls) {
      const out = c.output as { error?: { code: string; message: string } } | undefined;
      console.log(`  · ${c.name}(${JSON.stringify(c.input)}) -> ${c.error ? `THREW ${c.error}` : out?.error ? `${out.error.code}: ${out.error.message.slice(0, 140)}` : "ok"}`);
    }
    if (r.errors.length) console.log("  ! errors:", r.errors);
    console.log(r.text.trim().split("\n").map((l) => `  ${l}`).join("\n"));
  }
  const cart = await getJson<{ items: Array<{ name: string; quantity: number }>; total: number }>(base, "/api/cart", token);
  const orders = await getJson<{ orders: Array<{ total: number; status: string }> }>(base, "/api/orders", token);
  console.log(`\nCart: ${cart.items.map((i) => `${i.quantity}× ${i.name}`).join(", ") || "empty"} (₹${cart.total}); orders: ${orders.orders.map((o) => `₹${o.total} ${o.status}`).join(", ") || "none"}`);
} finally {
  await local?.close();
}
