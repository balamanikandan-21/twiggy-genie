import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client.ts";
import { DEFAULT_DATASET_DIR, loadDataset, seedCatalogue } from "../src/db/seed.ts";

describe("dataset import", () => {
  let h: DbHandle;
  beforeAll(async () => {
    h = createDb("pglite://memory");
    await h.migrate();
  });
  afterAll(() => h.close());

  it("imports the real dataset with ids preserved, and is idempotent", async () => {
    const first = await seedCatalogue(h.db, DEFAULT_DATASET_DIR);
    expect(first.restaurants).toMatchObject({ valid: 120, invalid: [] });
    expect(first.dishes).toMatchObject({ valid: 3000, invalid: [] });
    await seedCatalogue(h.db, DEFAULT_DATASET_DIR); // second run must not duplicate
    const res = await h.db.execute(sql`select count(*)::int as n from dishes`);
    expect((res as any).rows[0].n).toBe(3000);
    const r001 = await h.db.execute(sql`select id, is_open from restaurants where id = 'R001'`);
    expect((r001 as any).rows.length).toBe(1);
    expect((r001 as any).rows[0]).toEqual({ id: "R001", is_open: true });
    const d1 = await h.db.execute(sql`select restaurant_id, allergens from dishes where id = 'D0003'`);
    expect((d1 as any).rows[0]).toEqual({ restaurant_id: "R001", allergens: ["gluten", "tree_nut"] });
  });

  it("rejects malformed records instead of inventing values, and normalises formatting", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twiggy-"));
    const good = { id: "R900", name: "X", city: "Pune", cuisine: "Chinese", description: "d", lat: 18.5, lng: 73.8,
      rating: 4, open_hours: "10:00-23:00", is_open: "True", price_band: "2" };
    fs.writeFileSync(path.join(dir, "restaurants.json"), JSON.stringify([good, { ...good, id: "bad", lat: 999 }]));
    fs.writeFileSync(path.join(dir, "dishes.json"), JSON.stringify([
      { id: "D9000", restaurant_id: "R900", name: "Noodles", veg_type: "veg", jain_friendly: "False", spice_level: "2",
        allergens: " Soy;GLUTEN ", price: "150", prep_minutes: 12, rating: 4.2 },
      { id: "D9001", restaurant_id: "R900", name: "Mystery", veg_type: "vegan?", jain_friendly: false, spice_level: 9,
        allergens: [], price: -5, prep_minutes: 10, rating: 4 },
      { id: "D9002", restaurant_id: "R999", name: "Orphan", veg_type: "veg", jain_friendly: false, spice_level: 1,
        allergens: [], price: 100, prep_minutes: 10, rating: 4 },
    ]));
    const { restaurants, dishes, report } = loadDataset(dir);
    expect(restaurants.map((r) => r.id)).toEqual(["R900"]);
    expect(restaurants[0]).toMatchObject({ is_open: true, price_band: 2 });
    expect(report.restaurants.invalid).toHaveLength(1);
    expect(dishes.map((d) => d.id)).toEqual(["D9000"]);
    expect(dishes[0]).toMatchObject({ allergens: ["soy", "gluten"], price: 150, jain_friendly: false });
    expect(report.dishes.invalid.map((x) => x.id)).toEqual(["D9001"]);
    expect(report.consistencyWarnings.join()).toContain("D9002");
  });
});
