import { sql } from "drizzle-orm";
import request from "supertest";
import { createApp } from "../src/app.ts";
import { createDb } from "../src/db/client.ts";
import { DEFAULT_DATASET_DIR, seedCatalogue } from "../src/db/seed.ts";

/** Fresh in-memory Postgres with the real dataset, plus an Express app on top. */
export async function setup() {
  const h = createDb("pglite://memory");
  await h.migrate();
  await seedCatalogue(h.db, DEFAULT_DATASET_DIR);
  const app = createApp(h.db);
  const api = () => request(app);
  async function token(profile: Record<string, unknown> = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 }) {
    const res = await api().post("/api/eval/token").send(profile);
    if (res.status !== 200) throw new Error(`eval token failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.token as string;
  }
  /** First dish id matching a SQL condition (open restaurant in the given city). */
  async function dish(where: ReturnType<typeof sql>, city = "Bengaluru", open = true): Promise<{ id: string; price: number; restaurant_id: string }> {
    const res = await h.db.execute(sql`select d.id, d.price, d.restaurant_id from dishes d join restaurants r on r.id = d.restaurant_id
      where r.city = ${city} and r.is_open = ${open} and ${where} order by d.id limit 1`);
    const row = (res as any).rows[0];
    if (!row) throw new Error("no dish matches test condition");
    return row;
  }
  return { h, db: h.db, app, api, token, dish };
}
export const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
