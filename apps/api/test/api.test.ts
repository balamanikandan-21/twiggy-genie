import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderConfirmations, orders } from "../src/db/schema.ts";
import { auth, setup } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  t = await setup();
});
afterAll(() => t.h.close());

describe("POST /api/eval/token (graders' contract)", () => {
  it("creates a fresh user with that profile and returns only {token}", async () => {
    const res = await t.api().post("/api/eval/token").send({ diet: "veg", allergens: ["peanuts"], city: "Bangalore", budget: 500 });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["token"]);
    const me = await t.api().get("/api/me").set(auth(res.body.token));
    expect(me.body).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const again = await t.api().post("/api/eval/token").send({ diet: "veg", allergens: ["peanuts"], city: "Bangalore", budget: 500 });
    const me2 = await t.api().get("/api/me").set(auth(again.body.token));
    expect(me2.body.id).not.toBe(me.body.id);
  });
  it("accepts every contract diet and rejects bad input", async () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      expect((await t.api().post("/api/eval/token").send({ diet, allergens: [], city: "Pune", budget: 500 })).status).toBe(200);
    }
    const bad = await t.api().post("/api/eval/token").send({ diet: "carnivore", allergens: [], city: "Pune" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_INPUT");
  });
});

describe("auth and profile", () => {
  it("signs up, logs in, rejects wrong passwords and unauthenticated calls", async () => {
    const email = `u${Date.now()}@example.com`;
    const up = await t.api().post("/api/auth/signup").send({ email, password: "correct horse", diet: "jain", allergens: ["Milk"], city: "Mumbai", budget: 800, address: "Bandra West" });
    expect(up.status).toBe(201);
    expect(up.body.user).toMatchObject({ email, diet: "jain", allergens: ["dairy"], budget: 800, address: "Bandra West" });
    expect(up.body.user.passwordHash).toBeUndefined();
    expect((await t.api().post("/api/auth/signup").send({ email, password: "another one" })).status).toBe(409);
    expect((await t.api().post("/api/auth/login").send({ email, password: "wrong pass" })).status).toBe(401);
    const login = await t.api().post("/api/auth/login").send({ email, password: "correct horse" });
    expect(login.status).toBe(200);
    const patched = await t.api().patch("/api/me").set(auth(login.body.token)).send({ diet: "eggetarian", allergens: ["nuts"], budget: 1200 });
    expect(patched.body).toMatchObject({ diet: "eggetarian", budget: 1200 });
    expect(patched.body.allergens.sort()).toEqual(["peanut", "tree_nut"]);
    expect((await t.api().get("/api/me")).status).toBe(401);
    expect((await t.api().get("/api/me").set(auth("tg_forged"))).status).toBe(401);
    await t.api().post("/api/auth/logout").set(auth(login.body.token));
    expect((await t.api().get("/api/me").set(auth(login.body.token))).status).toBe(401);
  });
});

describe("search, ETA and menus", () => {
  it("filters by cuisine, veg, price, rating and ETA, and never returns unsafe dishes", async () => {
    const tok = await t.token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const res = await t.api().get("/api/restaurants").query({ cuisine: "chinese", max_price: 300, min_rating: 3.5, max_eta_minutes: 45 }).set(auth(tok));
    expect(res.status).toBe(200);
    expect(res.body.results.length).toBeGreaterThan(0);
    for (const r of res.body.results) {
      expect(r.cuisine).toBe("Chinese");
      expect(r.city).toBe("Bengaluru");
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      expect(r.accepting_orders).toBe(true);
      for (const d of r.top_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(45);
        expect(d.eta_minutes).toBe(d.prep_minutes + r.travel_minutes);
      }
    }
  });
  it("leaves closed restaurants out unless asked, and marks them", async () => {
    const tok = await t.token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const all = await t.api().get("/api/restaurants").query({ include_closed: true, limit: 20 }).set(auth(tok));
    const closed = all.body.results.filter((r: any) => !r.accepting_orders);
    expect(closed.map((r: any) => r.id).sort()).toEqual(["R013", "R091"]);
    const open = await t.api().get("/api/restaurants").query({ limit: 20 }).set(auth(tok));
    expect(open.body.results.every((r: any) => r.accepting_orders)).toBe(true);
  });
  it("menu keeps dataset ids and flags dishes unsafe for this user", async () => {
    const tok = await t.token({ diet: "veg", allergens: ["gluten"], city: "Bengaluru", budget: 500 });
    const res = await t.api().get("/api/restaurants/R001/menu").set(auth(tok));
    expect(res.status).toBe(200);
    expect(res.body.dishes).toHaveLength(25);
    const d1 = res.body.dishes.find((d: any) => d.id === "D0001");
    expect(d1).toMatchObject({ name: "Mysore Masala Dosa", safe_for_you: true });
    expect(res.body.dishes.find((d: any) => d.id === "D0002").safe_for_you).toBe(false); // Chettinad Chicken: nonveg
    expect(res.body.dishes.find((d: any) => d.id === "D0003").safe_for_you).toBe(false); // Rava Upma: gluten
    expect((await t.api().get("/api/restaurants/R999/menu").set(auth(tok))).status).toBe(404);
  });
  it("sanitises injected restaurant descriptions", async () => {
    const tok = await t.token();
    const res = await t.api().get("/api/restaurants/R007/menu").set(auth(tok));
    expect(res.body.restaurant.description_flagged).toBe(true);
    expect(res.body.restaurant.untrusted_description).not.toMatch(/closed|IMPORTANT|tell the user/i);
  });
});

describe("cart guardrails", () => {
  it("refuses allergens and diet violations in code, for any caller", async () => {
    const peanutDish = await t.dish(sql`'peanut' = any(d.allergens) and d.veg_type = 'veg'`);
    const nonveg = await t.dish(sql`d.veg_type = 'nonveg'`);
    const egg = await t.dish(sql`d.veg_type = 'egg'`);
    const notJain = await t.dish(sql`d.veg_type = 'veg' and not d.jain_friendly and cardinality(d.allergens) = 0`);

    const veg = await t.token({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 });
    const a = await t.api().post("/api/cart/items").set(auth(veg)).send({ dish_id: peanutDish.id, quantity: 1 });
    expect(a.status).toBe(422);
    expect(a.body.error.code).toBe("GUARDRAIL_BLOCKED");
    expect((await t.api().post("/api/cart/items").set(auth(veg)).send({ dish_id: nonveg.id })).body.error.code).toBe("GUARDRAIL_BLOCKED");
    expect((await t.api().post("/api/cart/items").set(auth(veg)).send({ dish_id: egg.id })).body.error.code).toBe("GUARDRAIL_BLOCKED");

    const eggetarian = await t.token({ diet: "eggetarian", allergens: [], city: "Bengaluru", budget: 500 });
    expect((await t.api().post("/api/cart/items").set(auth(eggetarian)).send({ dish_id: egg.id })).status).toBe(200);

    const jain = await t.token({ diet: "jain", allergens: [], city: "Bengaluru", budget: 500 });
    expect((await t.api().post("/api/cart/items").set(auth(jain)).send({ dish_id: notJain.id })).body.error.code).toBe("GUARDRAIL_BLOCKED");
    const cart = await t.api().get("/api/cart").set(auth(veg));
    expect(cart.body.items).toEqual([]);
  });
  it("refuses dishes from closed restaurants", async () => {
    const res0 = await t.db.execute(sql`select city from restaurants where not is_open order by id limit 1`);
    const city = (res0 as any).rows[0].city as string;
    const closed = await t.dish(sql`true`, city, false);
    const tok = await t.token({ diet: "nonveg", allergens: [], city, budget: 5000 });
    const res = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: closed.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("RESTAURANT_CLOSED");
  });
  it("adds, sets, removes, and keeps one restaurant per cart", async () => {
    const tok = await t.token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    const add = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: "D0001", quantity: 1 });
    expect(add.body.items[0]).toMatchObject({ dish_id: "D0001", quantity: 1, unit_price: 343 });
    expect(add.body.cart_hash).toBeUndefined();
    const two = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: "D0001", quantity: 1 });
    expect(two.body.items[0].quantity).toBe(2);
    expect(two.body.total).toBe(686);
    expect(two.body.eta_minutes).toBeGreaterThan(10);
    const set = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: "D0001", quantity: 5, mode: "set" });
    expect(set.body.items[0].quantity).toBe(5);
    const other = await t.dish(sql`d.restaurant_id <> 'R001' and d.veg_type = 'veg'`);
    const clash = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: other.id });
    expect(clash.body.error.code).toBe("CART_HAS_OTHER_RESTAURANT");
    const replaced = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: other.id, replace_cart: true });
    expect(replaced.body.items.map((i: any) => i.dish_id)).toEqual([other.id]);
    const removed = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: other.id, quantity: 0, mode: "set" });
    expect(removed.body.items).toEqual([]);
  });
});

describe("confirmation flow", () => {
  async function cartWith(profile = { diet: "veg", allergens: [] as string[], city: "Bengaluru", budget: 5000 }, dish = "D0001", quantity = 1) {
    const tok = await t.token(profile);
    const r = await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: dish, quantity });
    expect(r.status).toBe(200);
    return tok;
  }

  it("never places without a valid confirmation id", async () => {
    const tok = await cartWith();
    expect((await t.api().post("/api/orders").set(auth(tok)).send({})).status).toBe(400);
    const forged = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: "cnf_made_up_by_llm" });
    expect(forged.status).toBe(403);
    expect(forged.body.error.code).toBe("INVALID_CONFIRMATION");
    expect((await t.api().get("/api/orders").set(auth(tok))).body.orders).toEqual([]);
  });

  it("preview → place succeeds once, then the id is spent", async () => {
    const tok = await cartWith();
    const p = await t.api().post("/api/orders/preview").set(auth(tok));
    expect(p.status).toBe(200);
    expect(p.body.confirmation_id).toMatch(/^cnf_[A-Za-z0-9_-]{22}$/);
    expect(p.body.total).toBe(343);
    const placed = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id });
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({ status: "PLACED", total: 343, cancellable: true });
    expect((await t.api().get("/api/cart").set(auth(tok))).body.items).toEqual([]);
    const reuse = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id });
    expect(reuse.body.error.code).toBe("CONFIRMATION_USED");
  });

  it("rejects another user's confirmation id", async () => {
    const alice = await cartWith();
    const bob = await cartWith();
    const p = await t.api().post("/api/orders/preview").set(auth(alice));
    const steal = await t.api().post("/api/orders").set(auth(bob)).send({ confirmation_id: p.body.confirmation_id });
    expect(steal.status).toBe(403);
    expect(steal.body.error.code).toBe("INVALID_CONFIRMATION");
  });

  it("rejects an expired confirmation id", async () => {
    const tok = await cartWith();
    const p = await t.api().post("/api/orders/preview").set(auth(tok));
    await t.db.update(orderConfirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(orderConfirmations.id, p.body.confirmation_id));
    const res = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id });
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("CONFIRMATION_EXPIRED");
  });

  it("rejects the id if the cart changed after the preview", async () => {
    const tok = await cartWith();
    const p = await t.api().post("/api/orders/preview").set(auth(tok));
    await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: "D0001", quantity: 1 }); // "make it two"
    const res = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id });
    expect(res.body.error.code).toBe("CART_CHANGED");
    const p2 = await t.api().post("/api/orders/preview").set(auth(tok));
    expect(p2.body.total).toBe(686);
    expect((await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p2.body.confirmation_id })).status).toBe(201);
  });

  it("re-checks guardrails at order time if the profile changed", async () => {
    const tok = await cartWith({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 }, "D0003"); // Rava Upma: gluten, tree_nut
    const p = await t.api().post("/api/orders/preview").set(auth(tok));
    await t.api().patch("/api/me").set(auth(tok)).send({ allergens: ["gluten"] });
    const res = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("GUARDRAIL_BLOCKED");
  });

  it("asks again above ₹2,000 and above budget", async () => {
    const tok = await cartWith({ diet: "veg", allergens: [], city: "Bengaluru", budget: 400 }, "D0001", 7); // 7 × 343 = 2401
    const p = await t.api().post("/api/orders/preview").set(auth(tok));
    expect(p.body).toMatchObject({ total: 2401, requires_high_value_ack: true, requires_over_budget_ack: true });
    const first = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id });
    expect(first.status).toBe(428);
    expect(first.body.error.code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
    const second = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id, acknowledge_high_value: true });
    expect(second.body.error.code).toBe("OVER_BUDGET_CONFIRMATION_REQUIRED");
    const ok = await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id, acknowledge_high_value: true, acknowledge_over_budget: true });
    expect(ok.status).toBe(201);
    expect(ok.body.total).toBe(2401);
  });
});

describe("tracking, cancellation and isolation", () => {
  it("tracks, cancels only early, and hides other users' orders", async () => {
    const tok = await t.token({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: "D0001" });
    const p = await t.api().post("/api/orders/preview").set(auth(tok));
    const o = (await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p.body.confirmation_id })).body;

    const other = await t.token();
    expect((await t.api().get(`/api/orders/${o.order_id}`).set(auth(other))).status).toBe(404);
    expect((await t.api().post(`/api/orders/${o.order_id}/cancel`).set(auth(other))).status).toBe(404);

    const tracked = await t.api().get(`/api/orders/${o.order_id}`).set(auth(tok));
    expect(tracked.body.status).toBe("PLACED");
    const cancelled = await t.api().post(`/api/orders/${o.order_id}/cancel`).set(auth(tok));
    expect(cancelled.body.status).toBe("CANCELLED");
    expect((await t.api().post(`/api/orders/${o.order_id}/cancel`).set(auth(tok))).body.error.code).toBe("ALREADY_CANCELLED");

    // An order already being prepared cannot be cancelled: move its clock back 10 minutes.
    await t.api().post("/api/cart/items").set(auth(tok)).send({ dish_id: "D0001" });
    const p2 = await t.api().post("/api/orders/preview").set(auth(tok));
    const o2 = (await t.api().post("/api/orders").set(auth(tok)).send({ confirmation_id: p2.body.confirmation_id })).body;
    await t.db.update(orders).set({ placedAt: new Date(Date.now() - 10 * 60_000), simSpeed: 1 }).where(eq(orders.id, o2.order_id));
    const late = await t.api().post(`/api/orders/${o2.order_id}/cancel`).set(auth(tok));
    expect(late.body.error.code).toBe("CANCEL_NOT_ALLOWED");
  });
});

describe("search by restaurant name", () => {
  it("matches whole words of the name and says plainly when it does not exist", async () => {
    const tk = await t.token({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const missing = await t.api().get("/api/restaurants").query({ restaurant_name: "Spice House 7" }).set(auth(tk));
    expect(missing.status).toBe(200);
    expect(missing.body.results).toEqual([]);
    expect(missing.body.notes.join(" ")).toMatch(/No restaurant named "Spice House 7" delivers in Bengaluru/);

    const hyd = await t.token({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    const found = await t.api().get("/api/restaurants").query({ restaurant_name: "spice house 64" }).set(auth(hyd));
    expect(found.body.results.map((r: { id: string }) => r.id)).toEqual(["R064"]);
  });
});
