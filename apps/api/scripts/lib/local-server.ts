/**
 * Start a throwaway Twiggy server for scripts: in-memory Postgres seeded with
 * the real dataset, the full app (REST + /mcp + Genie) on a random local port.
 */
import "../../src/env.ts";
import type { AddressInfo } from "node:net";
import type { LanguageModel } from "ai";
import { createApp } from "../../src/app.ts";
import type { GenieDeps } from "../../src/agent/genie.ts";
import { createDb } from "../../src/db/client.ts";
import { DEFAULT_DATASET_DIR, seedCatalogue } from "../../src/db/seed.ts";

export async function startLocal(model?: LanguageModel) {
  const h = createDb("pglite://memory");
  await h.migrate();
  await seedCatalogue(h.db, DEFAULT_DATASET_DIR);
  const genie: Partial<GenieDeps> = model ? { model } : {};
  const app = createApp(h.db, { genie });
  const server = await new Promise<import("node:http").Server>((ok) => {
    const s = app.listen(0, "127.0.0.1", () => ok(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  genie.mcpUrl = `${base}/mcp`;
  return {
    base,
    db: h.db,
    close: async () => {
      await new Promise((ok) => server.close(ok));
      await h.close();
    },
  };
}
