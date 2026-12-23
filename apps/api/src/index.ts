import "./env.ts";
import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { getDb } from "./db/client.ts";
import { DEFAULT_DATASET_DIR, seedCatalogue } from "./db/seed.ts";
import { sql } from "drizzle-orm";

const handle = getDb();
await handle.migrate();
// First boot on an empty database: import the official dataset automatically.
const res = await handle.db.execute(sql`select count(*)::int as n from restaurants`);
const n = Number((res as { rows?: { n: number }[] }).rows?.[0]?.n ?? 0);
if (n === 0) {
  const report = await seedCatalogue(handle.db, process.env.DATASET_DIR ?? DEFAULT_DATASET_DIR);
  console.log(`seeded ${report.restaurants.valid} restaurants, ${report.dishes.valid} dishes`);
}

const app = createApp(handle.db);
app.listen(config.port, () => console.log(`twiggy-api listening on :${config.port}`));
