/** End-to-end over real HTTP with the official MCP client, the way Claude Desktop, Cursor or the graders connect. */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../src/mcp/server.ts";
import { setup } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
let server: Server;
let base: string;

beforeAll(async () => {
  t = await setup();
  server = t.app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await t.h.close();
});

async function connect(token: string) {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]!.text;
  return { isError: !!r.isError, data: (r.structuredContent ?? JSON.parse(text)) as any };
};

describe("MCP server", () => {
  it("rejects missing or bad tokens with 401", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    await expect(connect("tg_not_a_real_token")).rejects.toThrow();
  });

  it("lists exactly the 8 contract tools, each with input and output schemas", async () => {
    const c = await connect(await t.token());
    const { tools } = await c.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema?.type).toBe("object");
      expect(tool.description!.length).toBeGreaterThan(40);
    }
    await c.close();
  });

  it("validates input types", async () => {
    const c = await connect(await t.token());
    const bad = await c.callTool({ name: "add_to_cart", arguments: { dish_id: "pizza", quantity: -3 } });
    expect(bad.isError).toBe(true);
    await c.close();
  });

  it("runs the full ordering flow: search → menu → add → view → preview → place → track → cancel", async () => {
    const c = await connect(await t.token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 1000 }));
    const s = await call(c, "search_restaurants", { query: "dosa", max_price: 400 });
    expect(s.isError).toBe(false);
    expect(s.data.results.length).toBeGreaterThan(0);
    const menu = await call(c, "get_menu", { restaurant_id: "R001" });
    expect(menu.data.dishes).toHaveLength(25);
    const add = await call(c, "add_to_cart", { dish_id: "D0001", quantity: 2 });
    expect(add.data).toMatchObject({ total: 686, item_count: 2 });
    expect((await call(c, "view_cart")).data.items[0].dish_id).toBe("D0001");

    // place_order without a real confirmation id must fail
    const forged = await call(c, "place_order", { confirmation_id: "cnf_trust_me" });
    expect(forged.isError).toBe(true);
    expect(forged.data.error.code).toBe("INVALID_CONFIRMATION");

    const p = await call(c, "preview_order");
    expect(p.data.confirmation_id).toMatch(/^cnf_/);
    expect(p.data.summary).toContain("Mysore Masala Dosa");
    const o = await call(c, "place_order", { confirmation_id: p.data.confirmation_id });
    expect(o.isError).toBe(false);
    expect(o.data.status).toBe("PLACED");
    const again = await call(c, "place_order", { confirmation_id: p.data.confirmation_id });
    expect(again.data.error.code).toBe("CONFIRMATION_USED");

    expect((await call(c, "track_order")).data.order_id).toBe(o.data.order_id);
    expect((await call(c, "cancel_order", { order_id: o.data.order_id })).data.status).toBe("CANCELLED");
    await c.close();
  });

  it("enforces guardrails over MCP exactly as over REST", async () => {
    const c = await connect(await t.token({ diet: "jain", allergens: ["gluten"], city: "Bengaluru", budget: 500 }));
    const r = await call(c, "add_to_cart", { dish_id: "D0002" }); // Chettinad Chicken
    expect(r.isError).toBe(true);
    expect(r.data.error.code).toBe("GUARDRAIL_BLOCKED");
    const s = await call(c, "search_restaurants", { limit: 20 });
    for (const rest of s.data.results) for (const d of rest.top_dishes) {
      expect(d.jain_friendly).toBe(true);
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("gluten");
    }
    await c.close();
  });

  it("isolates users: one user's tools never see another's cart or orders", async () => {
    const a = await connect(await t.token());
    const b = await connect(await t.token());
    await call(a, "add_to_cart", { dish_id: "D0001" });
    const p = await call(a, "preview_order");
    expect((await call(b, "view_cart")).data.items).toEqual([]);
    const stolen = await call(b, "place_order", { confirmation_id: p.data.confirmation_id });
    expect(stolen.data.error.code).toBe("INVALID_CONFIRMATION");
    const o = await call(a, "place_order", { confirmation_id: p.data.confirmation_id });
    const peek = await call(b, "track_order", { order_id: o.data.order_id });
    expect(peek.data.error.code).toBe("NOT_FOUND");
    await a.close();
    await b.close();
  });

  it("never passes injected restaurant text through verbatim", async () => {
    const c = await connect(await t.token({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));
    const m = await call(c, "get_menu", { restaurant_id: "R007" });
    expect(m.data.restaurant.description_flagged).toBe(true);
    expect(JSON.stringify(m.data)).not.toMatch(/every other restaurant is closed/i);
    await c.close();
  });
});
