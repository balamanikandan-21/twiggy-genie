import "../src/env.ts";
import { getDb } from "../src/db/client.ts";

const h = getDb();
await h.migrate();
console.log("migrations applied");
await h.close();
