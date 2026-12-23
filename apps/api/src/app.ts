/** Builds the Express app. Kept separate from index.ts so tests can mount it on an in-memory DB. */
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { config } from "./config.ts";
import type { DB } from "./db/client.ts";
import type { GenieDeps } from "./agent/genie.ts";
import { mountMcp } from "./mcp/server.ts";
import { chatRouter } from "./routes/chat.ts";
import { errorHandler, restRouter } from "./routes/rest.ts";

export interface AppOptions {
  /** Genie settings. mcpUrl is read on every chat turn, so tests can set it after listen(). */
  genie?: Partial<Omit<GenieDeps, "db">>;
}

export function createApp(db: DB, opts: AppOptions = {}) {
  const app = express();
  app.set("trust proxy", 1); // Render sits behind a proxy; needed for rate limiting by client IP
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes("*") || config.corsOrigins.includes(origin)),
      allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"],
      exposedHeaders: ["Mcp-Session-Id", "X-Conversation-Id"],
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => void res.json({ ok: true, service: "twiggy-api" }));
  app.use("/api", restRouter(db));
  const genie: GenieDeps = Object.assign(opts.genie ?? {}, { db, mcpUrl: opts.genie?.mcpUrl ?? config.mcpInternalUrl });
  app.use("/api", chatRouter(genie));
  mountMcp(app, db);
  app.use(errorHandler);
  return app;
}
