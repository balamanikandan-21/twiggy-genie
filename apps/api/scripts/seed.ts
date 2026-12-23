/** Usage: npm run seed [-- <dataset dir>]  (applies migrations first). */
import "../src/env.ts";
import { sql } from "drizzle-orm";
import { getDb } from "../src/db/client.ts";
import { DEFAULT_DATASET_DIR, seedCatalogue } from "../src/db/seed.ts";

const dir = process.argv[2] ?? process.env.DATASET_DIR ?? DEFAULT_DATASET_DIR;
const h = getDb();
await h.migrate();
const report = await seedCatalogue(h.db, dir);
const counts = await h.db.execute(
  sql`select (select count(*) from restaurants) as restaurants, (select count(*) from dishes) as dishes,
             (select count(*) from restaurants where not is_open) as closed`,
);
console.log(JSON.stringify({ dataset: dir, report, database: (counts as any).rows?.[0] ?? counts }, null, 2));
await h.close();
if (report.restaurants.invalid.length || report.dishes.invalid.length) process.exitCode = 1;
