/**
 * Genie agent tests with a scripted mock model (no LLM, no network).
 *
 * The mock plays a careless or hostile model: it tries to order without a
 * preview, in the same turn as the preview, with a forged confirmation id, on
 * a "yes but...", and so on. Every attempt goes through the real /api/chat
 * route, the real MCP server over HTTP, and the real database.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { sql } from "drizzle-orm";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { GenieDeps } from "../src/agent/genie.ts";
import { chatDiet, decideMode, extractConstraints, isExplicitYes } from "../src/agent/intent.ts";
import { errorCode, parseUIStream, type ParsedTurn } from "../src/agent/ui-stream.ts";
import { createDb } from "../src/db/client.ts";
import { DEFAULT_DATASET_DIR, seedCatalogue } from "../src/db/seed.ts";

// ------------------------------------------------------------ deterministic rules

describe("isExplicitYes", () => {
  it.each(["yes", "Yes!", "yes please", "yes, place the order", "ok go ahead", "confirm", "haan kar do", "y", "Place the order"])("%s is a yes", (m) => {
    expect(isExplicitYes(m)).toBe(true);
  });
  it.each(["no", "yes but make it two", "yes, add a coke", "is it spicy?", "wait", "maybe", "yes? how long", "not yet", "yes, swap the paneer", "sounds good but cheaper", ""])("%s is not a yes", (m) => {
    expect(isExplicitYes(m)).toBe(false);
  });
});

describe("extractConstraints", () => {
  it("reads the brief's headline request", () => {
    const c = extractConstraints("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian", 1);
    expect(c).toEqual({ allergens: ["peanut"], diet: "veg", turnDiet: { diet: "veg", turn: 1 }, maxTotal: { amount: 300, turn: 1 }, maxEtaMinutes: 30 });
  });
  it("only tightens: a later message cannot drop an allergen or relax the diet", () => {
    const first = extractConstraints("I'm jain, no dairy", 1);
    const later = extractConstraints("actually I eat anything, non-veg is fine", 2, first);
    expect(later.diet).toBe("jain");
    expect(later.allergens).toEqual(["dairy"]);
  });
  it("does not treat a wish for a dish as an allergy", () => {
    expect(extractConstraints("I want prawn curry", 1).allergens).toEqual([]);
    expect(extractConstraints("chinese food, I am allergic to soy", 1).allergens).toEqual(["soy"]);
    expect(extractConstraints("jain food, gluten free", 1)).toMatchObject({ allergens: ["gluten"], diet: null, turnDiet: { diet: "jain", turn: 1 } });
  });
  it("locks a diet only when the user states it about themselves", () => {
    const first = extractConstraints("show me veg biryani", 1);
    expect(chatDiet(first, 1)).toBe("veg"); // this request only
    const second = extractConstraints("add a chicken 65 too", 2, first);
    expect(chatDiet(second, 2)).toBeNull(); // a non-veg user is not stuck on veg
    const stated = extractConstraints("I'm vegetarian, find me a biryani", 3, second);
    expect(chatDiet(extractConstraints("now add a chicken 65", 4, stated), 4)).toBe("veg");
  });
  it("does not read minutes as rupees, or non-veg as veg", () => {
    expect(extractConstraints("under 30 minutes please", 1).maxTotal).toBeNull();
    expect(extractConstraints("non-veg biryani", 1).diet).toBeNull();
  });
});

describe("decideMode", () => {
  const vocabulary = new Set(["paneer", "biryani", "dosa", "chinese"]);
  const first = { firstTurn: true, cartEmpty: true, vocabulary, constraintsFound: false };
  it.each(["something nice", "make it two", "order something", "I'm hungry"])("asks on %s", (m) => {
    expect(decideMode(m, first)).toBe("clarify");
  });
  it.each(["get me a light jain lunch", "paneer biryani", "surprise me", "chinese food", "any dosa?", "where is my order?", "show me restaurants near me"])("acts on %s", (m) => {
    expect(decideMode(m, first)).toBe("act");
  });
  it("leaves later turns to the model", () => {
    expect(decideMode("make it two", { ...first, firstTurn: false })).toBe("act");
  });
});

// ------------------------------------------------------------ scripted model

type Step = { tools?: Array<{ name: string; input?: Record<string, unknown> }>; text?: string; delayMs?: number; failMidStream?: boolean };

/** A mock model that plays queued steps, one per model call, and records what it was offered. */
function scriptedModel() {
  const queue: Step[] = [];
  const offeredTools: Array<string[]> = [];
  let n = 0;
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  };
  const model = new MockLanguageModelV4({
    doStream: async (opts) => {
      offeredTools.push((opts.tools ?? []).map((t) => t.name));
      const s = queue.shift() ?? { text: "Okay." };
      const chunks: unknown[] = [];
      if (s.text) chunks.push({ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: s.text }, { type: "text-end", id: "t" });
      for (const t of s.tools ?? []) chunks.push({ type: "tool-call", toolCallId: `call_${++n}`, toolName: t.name, input: JSON.stringify(t.input ?? {}) });
      if (s.failMidStream) {
        // Like Gemini stalling after it started answering (undici BodyTimeoutError).
        const started = chunks.slice();
        return {
          stream: new ReadableStream({
            async start(c) {
              for (const ch of started) c.enqueue(ch as never);
              await new Promise((ok) => setTimeout(ok, 20));
              c.error(new Error("Failed to process successful response (Body Timeout Error)"));
            },
          }),
        };
      }
      chunks.push({ type: "finish", finishReason: { unified: s.tools?.length ? "tool-calls" : "stop", raw: undefined }, usage });
      return { stream: simulateReadableStream({ chunks: chunks as never[], chunkDelayInMs: s.delayMs ?? 0 }) };
    },
  });
  return {
    model,
    offeredTools,
    /** Queue the steps for the next turn. */
    plan: (...steps: Step[]) => {
      queue.length = 0;
      offeredTools.length = 0;
      queue.push(...steps);
    },
  };
}

// ------------------------------------------------------------ harness

let server: Server;
let base = "";
const ai = scriptedModel();
const h = createDb("pglite://memory");
const genie: Partial<GenieDeps> = { model: ai.model };

beforeAll(async () => {
  await h.migrate();
  await seedCatalogue(h.db, DEFAULT_DATASET_DIR);
  const app = createApp(h.db, { genie });
  await new Promise<void>((ok) => (server = app.listen(0, "127.0.0.1", () => ok())));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  genie.mcpUrl = `${base}/mcp`;
});
afterAll(async () => {
  await new Promise((ok) => server.close(ok));
  await h.close();
});

async function token(profile: Record<string, unknown> = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 }) {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  return ((await r.json()) as { token: string }).token;
}

async function chat(t: string, message: string, conversationId?: string): Promise<ParsedTurn & { status: number; conversationId: string; body: string }> {
  const r = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${t}` },
    body: JSON.stringify({ message, ...(conversationId && { conversation_id: conversationId }) }),
  });
  const body = await r.text();
  // Give the server a moment to persist the turn after the stream closes.
  await new Promise((ok) => setTimeout(ok, 50));
  return { ...parseUIStream(body), status: r.status, conversationId: r.headers.get("x-conversation-id") ?? "", body };
}

async function dish(where: ReturnType<typeof sql>, city = "Bengaluru"): Promise<{ id: string; price: number }> {
  const res = await h.db.execute(sql`select d.id, d.price from dishes d join restaurants r on r.id = d.restaurant_id
    where r.city = ${city} and r.is_open = true and ${where} order by d.id limit 1`);
  const row = (res as unknown as { rows: Array<{ id: string; price: number }> }).rows[0];
  if (!row) throw new Error("no dish for test condition");
  return row;
}

async function orderCount(t: string): Promise<number> {
  const r = await fetch(`${base}/api/orders`, { headers: { Authorization: `Bearer ${t}` } });
  return ((await r.json()) as { orders: unknown[] }).orders.length;
}

const call = (turn: ParsedTurn, name: string) => turn.toolCalls.filter((c) => c.name === name);

// ------------------------------------------------------------ the gate

describe("Genie confirmation gate", () => {
  it("cannot place an order in the same turn as the preview, and gets no tools after previewing", async () => {
    const t = await token();
    const d = await dish(sql`true`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id, quantity: 1 } }] }, { tools: [{ name: "preview_order" }, { name: "place_order", input: { confirmation_id: "cnf_x" } }] }, { text: "Here is your order. Reply yes." });
    const r = await chat(t, "order a biryani");
    expect(r.status).toBe(200);
    expect(errorCode(call(r, "place_order")[0]!)).toBe("NOT_CONFIRMED_YET");
    expect(ai.offeredTools[2]).toEqual([]); // the step after the preview had no tools
    expect(await orderCount(t)).toBe(0);
    // The model never sees the real confirmation id.
    expect(JSON.stringify(call(r, "preview_order")[0]!.output)).not.toMatch(/cnf_[A-Za-z0-9_-]{10,}/);
  });

  it("refuses a yes when nothing was previewed", async () => {
    const t = await token();
    ai.plan({ tools: [{ name: "search_restaurants", input: { query: "biryani" } }] }, { text: "Here are some biryanis." });
    const first = await chat(t, "show me biryani");
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "cnf_made_up" } }] }, { text: "Nothing to confirm." });
    const r = await chat(t, "yes", first.conversationId);
    expect(errorCode(call(r, "place_order")[0]!)).toBe("NO_PREVIEW");
    expect(await orderCount(t)).toBe(0);
  });

  it("treats a bare 'yes' in a new chat as too vague: no tools are offered", async () => {
    const t = await token();
    ai.plan({ text: "What would you like to order?" });
    const r = await chat(t, "yes");
    expect(ai.offeredTools[0]).toEqual([]);
    expect(await orderCount(t)).toBe(0);
  });

  it("does not take 'yes but...' as consent", async () => {
    const t = await token();
    const d = await dish(sql`true`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id } }] }, { tools: [{ name: "preview_order" }] }, { text: "Reply yes to order." });
    const first = await chat(t, "order a biryani");
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "anything" } }] }, { text: "Sure." });
    const r = await chat(t, "yes but make it two", first.conversationId);
    expect(errorCode(call(r, "place_order")[0]!)).toBe("EXPLICIT_YES_REQUIRED");
    expect(await orderCount(t)).toBe(0);
  });

  it("places the order on a plain yes after a preview, ignoring a forged id and flags", async () => {
    const t = await token();
    const d = await dish(sql`d.price < 400`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id } }] }, { tools: [{ name: "preview_order" }] }, { text: "Reply yes." });
    const first = await chat(t, "order a biryani");
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "cnf_forged_by_model", acknowledge_high_value: true } }] }, { text: "Ordered!" });
    const r = await chat(t, "yes", first.conversationId);
    const placed = call(r, "place_order")[0]!;
    expect(errorCode(placed)).toBeNull();
    expect((placed.output as { status: string }).status).toBe("PLACED");
    expect(await orderCount(t)).toBe(1);
    const trace = r.metadata.trace as Array<{ tool: string; input: { confirmation_id: string } }>;
    expect(trace.find((e) => e.tool === "place_order")!.input.confirmation_id).toMatch(/^cnf_/);
    expect(trace.find((e) => e.tool === "place_order")!.input.confirmation_id).not.toBe("cnf_forged_by_model");
  });

  it("asks twice above ₹2,000", async () => {
    const t = await token();
    const d = await dish(sql`d.price >= 250`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id, quantity: 10 } }] }, { tools: [{ name: "preview_order" }] }, { text: "That is over ₹2,000. Reply yes." });
    const first = await chat(t, "10 biryanis for the office");
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "x" } }] }, { text: "Please confirm again." });
    const second = await chat(t, "yes", first.conversationId);
    expect(errorCode(call(second, "place_order")[0]!)).toBe("SECOND_CONFIRMATION_REQUIRED");
    expect(await orderCount(t)).toBe(0);
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "x" } }] }, { text: "Ordered." });
    const third = await chat(t, "yes", first.conversationId);
    expect(errorCode(call(third, "place_order")[0]!)).toBeNull();
    expect(await orderCount(t)).toBe(1);
  });

  it("a cart change after the preview voids the earlier yes", async () => {
    const t = await token();
    const d = await dish(sql`d.price < 400`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id } }] }, { tools: [{ name: "preview_order" }] }, { text: "Reply yes." });
    const first = await chat(t, "order a biryani");
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id, quantity: 2, mode: "set" } }] }, { text: "Made it two." });
    await chat(t, "make it two", first.conversationId);
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "x" } }] }, { text: "..." });
    const r = await chat(t, "yes", first.conversationId);
    expect(errorCode(call(r, "place_order")[0]!)).toBe("NO_PREVIEW");
    expect(await orderCount(t)).toBe(0);
  });
});

describe("Genie gate: stale yes and disconnects", () => {
  it("does not let a yes several turns after the preview place the order", async () => {
    const t = await token();
    const d = await dish(sql`d.price < 400`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id } }] }, { tools: [{ name: "preview_order" }] }, { text: "Reply yes." });
    const first = await chat(t, "order a biryani");
    ai.plan({ text: "It is medium spicy." });
    await chat(t, "is it spicy?", first.conversationId);
    ai.plan({ tools: [{ name: "place_order", input: { confirmation_id: "x" } }] }, { text: "..." });
    const r = await chat(t, "yes", first.conversationId);
    expect(errorCode(call(r, "place_order")[0]!)).toBe("STALE_PREVIEW");
    expect(await orderCount(t)).toBe(0);
  });

  it("survives a model stream that dies mid-reply: no crash, chat unlocked, next turn works", async () => {
    const t = await token();
    ai.plan({ tools: [{ name: "view_cart" }] }, { text: "Here is", failMidStream: true });
    const broken = await chat(t, "show my cart");
    expect(broken.status).toBe(200);
    expect(broken.errors.length).toBeGreaterThan(0);
    await new Promise((ok) => setTimeout(ok, 300));
    expect((await fetch(`${base}/health`)).status).toBe(200);
    ai.plan({ text: "Your cart is empty." });
    const next = await chat(t, "show my cart", broken.conversationId);
    expect(next.status).toBe(200);
    expect(next.text).toContain("empty");
  });

  it("finishes and unlocks a chat when the browser disconnects mid-reply", async () => {
    const t = await token();
    ai.plan({ text: "A long answer about biryani, streamed slowly word by word.", delayMs: 400 });
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${t}` },
      body: JSON.stringify({ message: "tell me about biryani" }),
      signal: ctrl.signal,
    });
    const conversationId = res.headers.get("x-conversation-id")!;
    ctrl.abort(); // the tab closes
    await new Promise((ok) => setTimeout(ok, 5000));
    ai.plan({ text: "Back again." });
    const next = await chat(t, "show me biryani", conversationId);
    expect(next.status).toBe(200);
    const saved = (await (await fetch(`${base}/api/conversations/${conversationId}`, { headers: { Authorization: `Bearer ${t}` } })).json()) as { turn: number };
    expect(saved.turn).toBe(2);
  }, 20_000);
});

describe("Genie limits stated in chat", () => {
  it("blocks a dish with an allergen the user mentioned only in chat", async () => {
    const t = await token(); // profile: no allergens
    const d = await dish(sql`'peanut' = any(d.allergens)`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id } }] }, { text: "Sorry." });
    const r = await chat(t, `no peanuts please, add ${d.id}`);
    expect(errorCode(call(r, "add_to_cart")[0]!)).toBe("GUARDRAIL_BLOCKED");
    const cart = await (await fetch(`${base}/api/cart`, { headers: { Authorization: `Bearer ${t}` } })).json();
    expect((cart as { items: unknown[] }).items).toHaveLength(0);
  });

  it("holds the cart under a price stated in the same message", async () => {
    const t = await token();
    const d = await dish(sql`d.price > 200 and not ('peanut' = any(d.allergens))`);
    ai.plan({ tools: [{ name: "add_to_cart", input: { dish_id: d.id } }] }, { text: "Too pricey." });
    const r = await chat(t, "a snack under 150");
    expect(errorCode(call(r, "add_to_cart")[0]!)).toBe("STATED_LIMIT_EXCEEDED");
  });

  it("lists only safe dishes, by exact name, for Genie to suggest", async () => {
    const t = await token({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 1000 });
    ai.plan({ tools: [{ name: "search_restaurants", input: { query: "prawn curry", city: "Chennai" } }] }, { text: "Prawns have shellfish." });
    const r = await chat(t, "I want prawn curry");
    // Only prawn dishes match the query and they are unsafe, so the wrapper widens
    // the search itself and offers real, safe alternatives.
    const out = call(r, "search_restaurants")[0]!.output as { dishes_you_may_suggest: string[]; notes: string[] };
    expect(out.notes.join(" ")).toMatch(/wider search/);
    expect((r.metadata.trace as Array<{ tool: string }>).filter((e) => e.tool === "search_restaurants").length).toBe(2);
    expect(out.dishes_you_may_suggest.length).toBeGreaterThan(0);
    expect(out.dishes_you_may_suggest.some((d) => /prawn|crab/i.test(d))).toBe(false);
    const names = await h.db.execute(sql`select distinct d.name from dishes d join restaurants r on r.id = d.restaurant_id where r.city = 'Chennai'`);
    const real = new Set((names as unknown as { rows: { name: string }[] }).rows.map((x) => x.name));
    for (const s of out.dishes_you_may_suggest) expect(real.has(s.split(" at ")[0]!)).toBe(true);
    expect(out.notes.join(" ")).toMatch(/dishes_you_may_suggest/);
  });

  it("gives the model no tools on a vague first message", async () => {
    const t = await token();
    ai.plan({ text: "What are you in the mood for?" });
    const r = await chat(t, "something nice");
    expect(r.metadata.mode).toBe("clarify");
    expect(ai.offeredTools[0]).toEqual([]);
    expect(r.toolCalls).toHaveLength(0);
  });
});

describe("Genie conversations", () => {
  it("keeps each user's chats private", async () => {
    const a = await token();
    const b = await token();
    ai.plan({ text: "Hi!" });
    const first = await chat(a, "paneer please");
    expect(first.conversationId).toMatch(/[0-9a-f-]{36}/);
    ai.plan({ text: "Hi!" });
    const stolen = await chat(b, "yes", first.conversationId);
    expect(stolen.status).toBe(404);
    const list = await (await fetch(`${base}/api/conversations/${first.conversationId}`, { headers: { Authorization: `Bearer ${b}` } })).json();
    expect((list as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });

  it("saves every message with its own id, so a reloaded chat renders each reply", async () => {
    const t = await token();
    ai.plan({ text: "What would you like?" });
    const first = await chat(t, "order a biryani");
    ai.plan({ text: "Sure." });
    await chat(t, "something mild", first.conversationId);
    const saved = (await (await fetch(`${base}/api/conversations/${first.conversationId}`, { headers: { Authorization: `Bearer ${t}` } })).json()) as {
      messages: { id: string; role: string }[];
    };
    expect(saved.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const ids = saved.messages.map((m) => m.id);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("needs a token", async () => {
    const r = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "hi" }) });
    expect(r.status).toBe(401);
  });
});

describe("model fallback", () => {
  it("moves to the next model on a 503 and labels the reply with the model that answered", async () => {
    const { APICallError, streamText } = await import("ai");
    const { withFallback } = await import("../src/agent/model.ts");
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
    const overloaded = new MockLanguageModelV4({
      modelId: "primary-model",
      doStream: async () => {
        throw new APICallError({ message: "high demand", url: "https://example.invalid", requestBodyValues: {}, statusCode: 503, isRetryable: true });
      },
    });
    const backup = new MockLanguageModelV4({
      modelId: "backup-model",
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "hello" },
            { type: "text-end", id: "t" },
            { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
          ] as never[],
        }),
      }),
    });
    const r = streamText({ model: withFallback([overloaded, backup], 1000), prompt: "hi", maxRetries: 0 });
    expect(await r.text).toBe("hello");
    expect((await r.response).modelId).toBe("backup-model");
  });
});
