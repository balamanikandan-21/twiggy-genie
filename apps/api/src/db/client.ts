/**
 * One database handle for the whole process.
 *
 * - Production (Render + Neon): DATABASE_URL=postgres://... -> node-postgres pool.
 * - Local dev and tests: DATABASE_URL=pglite://./.pglite (or pglite://memory)
 *   -> PGlite, real Postgres compiled to WASM, so no Docker is needed.
 * Both speak the same SQL, so the service layer does not care which it gets.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema.ts";

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;

const migrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

export interface DbHandle {
  db: DB;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Which database to open. In production only a real Postgres URL is accepted:
 * the embedded PGlite needs over 1 GB of memory to start, which crashes a
 * 512 MB instance with an "out of memory" kill and no useful error. Failing
 * here prints a clear message instead. The message never includes the URL,
 * because a real one carries the database password.
 */
export function resolveDatabaseUrl(
  url = process.env.DATABASE_URL,
  env = process.env.NODE_ENV,
): string {
  if (env === "production") {
    if (!url) {
      throw new Error(
        "DATABASE_URL is not set. In production it must be a postgres:// connection string " +
          "(for example Neon's pooled string); the embedded PGlite database is for local development only.",
      );
    }
    if (!/^postgres(ql)?:\/\//.test(url.trim())) {
      throw new Error(
        "DATABASE_URL must start with postgres:// or postgresql:// in production " +
          "(check for a pasted 'DATABASE_URL=' prefix or quotes).",
      );
    }
    return url.trim();
  }
  return url ?? "pglite://./.pglite";
}

export function createDb(url = resolveDatabaseUrl()): DbHandle {
  if (url.startsWith("pglite://")) {
    const target = url.slice("pglite://".length);
    const client = target === "memory" ? new PGlite() : new PGlite(target);
    const db = drizzlePglite(client, { schema });
    return {
      db: db as unknown as DB,
      migrate: () => migratePglite(db, { migrationsFolder }),
      close: () => client.close(),
    };
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    // Neon requires TLS; sslmode in the URL is honoured by pg.
  });
  const db = drizzlePg(pool, { schema });
  return {
    db: db as unknown as DB,
    migrate: () => migratePg(db, { migrationsFolder }),
    close: () => pool.end(),
  };
}

let shared: DbHandle | undefined;
/** Lazily created process-wide handle (tests create their own with createDb). */
export function getDb(): DbHandle {
  shared ??= createDb();
  return shared;
}
