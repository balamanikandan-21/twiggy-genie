/**
 * Imports the official Twiggy dataset (restaurants.json + dishes.json).
 *
 * - Validates every record with zod; invalid records are reported and skipped,
 *   never silently "fixed" into something the dataset did not say.
 * - Normalises harmless formatting only (trim, lower-case allergen tokens,
 *   "True"/"False" strings to booleans, numeric strings to numbers).
 * - Idempotent: upserts by the dataset ids (R001, D0001...), so re-running is safe.
 * - Keeps restaurant descriptions verbatim in the DB (they are data); they are
 *   sanitised only at the point where they are shown to an LLM.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "./client.ts";
import { dishes, restaurants } from "./schema.ts";

const boolish = z.union([z.boolean(), z.enum(["True", "False", "true", "false"])]).transform((v) =>
  typeof v === "boolean" ? v : v.toLowerCase() === "true",
);
const num = z.union([z.number(), z.string().trim().min(1)]).pipe(z.coerce.number()).pipe(z.number().finite());

export const RestaurantRecord = z.object({
  id: z.string().trim().regex(/^R\d{3}$/),
  name: z.string().trim().min(1),
  city: z.string().trim().min(1),
  cuisine: z.string().trim().min(1),
  description: z.string().default(""),
  lat: num.pipe(z.number().min(-90).max(90)),
  lng: num.pipe(z.number().min(-180).max(180)),
  rating: num.pipe(z.number().min(0).max(5)),
  open_hours: z.string().trim().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: boolish,
  price_band: num.pipe(z.number().int().min(1).max(4)),
});

export const DishRecord = z.object({
  id: z.string().trim().regex(/^D\d{4}$/),
  restaurant_id: z.string().trim().regex(/^R\d{3}$/),
  name: z.string().trim().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: boolish,
  spice_level: num.pipe(z.number().int().min(0).max(5)),
  allergens: z
    .union([z.array(z.string()), z.string()])
    .transform((v) => (Array.isArray(v) ? v : v.split(";")))
    .transform((v) => [...new Set(v.map((a) => a.trim().toLowerCase()).filter(Boolean))]),
  price: num.pipe(z.number().int().positive()),
  prep_minutes: num.pipe(z.number().int().positive()),
  rating: num.pipe(z.number().min(0).max(5)),
});

export interface SeedReport {
  restaurants: { valid: number; invalid: { index: number; id?: unknown; error: string }[] };
  dishes: { valid: number; invalid: { index: number; id?: unknown; error: string }[] };
  consistencyWarnings: string[];
}

function validateAll<T extends z.ZodType>(schema: T, rows: unknown[]) {
  const valid: z.output<T>[] = [];
  const invalid: SeedReport["restaurants"]["invalid"] = [];
  rows.forEach((row, index) => {
    const parsed = schema.safeParse(row);
    if (parsed.success) valid.push(parsed.data);
    else
      invalid.push({
        index,
        id: (row as { id?: unknown })?.id,
        error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      });
  });
  return { valid, invalid };
}

export function loadDataset(dir: string) {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as unknown;
  const rawR = read("restaurants.json");
  const rawD = read("dishes.json");
  if (!Array.isArray(rawR) || !Array.isArray(rawD)) throw new Error("dataset files must be JSON arrays");

  const r = validateAll(RestaurantRecord, rawR);
  const d = validateAll(DishRecord, rawD);
  const warnings: string[] = [];

  // Referential and uniqueness checks the per-record schema cannot do.
  const rIds = new Set<string>();
  r.valid = r.valid.filter((x) => (rIds.has(x.id) ? (warnings.push(`duplicate restaurant ${x.id} skipped`), false) : rIds.add(x.id)));
  const dIds = new Set<string>();
  d.valid = d.valid.filter((x) => {
    if (dIds.has(x.id)) return warnings.push(`duplicate dish ${x.id} skipped`), false;
    if (!rIds.has(x.restaurant_id)) return warnings.push(`dish ${x.id} references unknown ${x.restaurant_id}, skipped`), false;
    dIds.add(x.id);
    return true;
  });
  // A dish marked Jain-friendly must be vegetarian; flag (but keep) contradictions,
  // and the guardrail treats such a dish as NOT Jain-safe.
  for (const x of d.valid) {
    if (x.jain_friendly && x.veg_type !== "veg") warnings.push(`dish ${x.id} is jain_friendly but ${x.veg_type}`);
    if (x.veg_type === "egg" && !x.allergens.includes("egg")) warnings.push(`dish ${x.id} is egg type without egg allergen`);
  }

  const report: SeedReport = {
    restaurants: { valid: r.valid.length, invalid: r.invalid },
    dishes: { valid: d.valid.length, invalid: d.invalid },
    consistencyWarnings: warnings,
  };
  return { restaurants: r.valid, dishes: d.valid, report };
}

export async function seedCatalogue(db: DB, dir: string): Promise<SeedReport> {
  const data = loadDataset(dir);

  await db.transaction(async (tx) => {
    for (let i = 0; i < data.restaurants.length; i += 200) {
      const chunk = data.restaurants.slice(i, i + 200).map((x) => ({
        id: x.id,
        name: x.name,
        city: x.city,
        cuisine: x.cuisine,
        description: x.description,
        lat: x.lat,
        lng: x.lng,
        rating: x.rating,
        openHours: x.open_hours,
        isOpen: x.is_open,
        priceBand: x.price_band,
      }));
      await tx
        .insert(restaurants)
        .values(chunk)
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }
    for (let i = 0; i < data.dishes.length; i += 500) {
      const chunk = data.dishes.slice(i, i + 500).map((x) => ({
        id: x.id,
        restaurantId: x.restaurant_id,
        name: x.name,
        vegType: x.veg_type,
        jainFriendly: x.jain_friendly,
        spiceLevel: x.spice_level,
        allergens: x.allergens,
        price: x.price,
        prepMinutes: x.prep_minutes,
        rating: x.rating,
      }));
      await tx
        .insert(dishes)
        .values(chunk)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  return data.report;
}

export const DEFAULT_DATASET_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../data/twiggy_genie_v1",
);
