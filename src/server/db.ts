import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";
import { getDbEnv } from "./env";
import { log } from "./log";

/**
 * One connection pool per server process. In development the pool is kept on globalThis so
 * hot reloads don't open a new pool each time. Every connection gets the architecture's
 * timeouts: a lock wait over 3 s or a statement over 10 s fails instead of hanging the counter.
 */
export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

type DbGlobal = { nexoraPool?: Pool; nexoraDb?: Database };
const globalForDb = globalThis as unknown as DbGlobal;

/**
 * Transaction-mode poolers (PgBouncer, Neon's "-pooler" hosts) reject the `options` startup
 * parameter and don't keep session settings, so there the timeouts are set per transaction instead.
 */
export function usesTransactionPooler(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host.includes("-pooler.") || process.env.DATABASE_POOLER === "transaction";
  } catch {
    return false;
  }
}

let pooled = false;

/**
 * Pool settings. Waiting for a free connection (pool exhausted) or for a database that is down fails after 5 s instead of
 * hanging the counter; idle connections are recycled after 30 s so a restarted database or a pooler that closed them
 * never leaves the app holding dead sockets; TCP keep-alive detects a vanished server.
 */
export function buildPoolConfig(env: { APP_DATABASE_URL: string; DATABASE_POOL_MAX: number }): PoolConfig {
  return {
    connectionString: env.APP_DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    application_name: "nexora",
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    ...(usesTransactionPooler(env.APP_DATABASE_URL) ? {} : { options: "-c lock_timeout=3000 -c statement_timeout=10000 -c idle_in_transaction_session_timeout=30000" }),
  };
}

function createPool(): Pool {
  const env = getDbEnv();
  pooled = usesTransactionPooler(env.APP_DATABASE_URL);
  const pool = new Pool(buildPoolConfig(env));
  pool.on("error", (error) => {
    // An idle client lost its connection; the pool replaces it. Log without connection details.
    log.error("db_idle_client_error", { name: error.name, pgCode: (error as { code?: string }).code ?? null });
  });
  return pool;
}

export function getDb(): Database {
  if (!globalForDb.nexoraDb) {
    globalForDb.nexoraPool = createPool();
    globalForDb.nexoraDb = drizzle(globalForDb.nexoraPool, { schema });
  }
  return globalForDb.nexoraDb;
}

/**
 * Runs `work` in one database transaction (READ COMMITTED). Services take the `tx` so several
 * modules can join the same transaction; nothing commits unless `work` resolves.
 */
export function withTransaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
  const db = getDb();
  if (!pooled) return db.transaction(work);
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = 3000`);
    await tx.execute(sql`set local statement_timeout = 10000`);
    await tx.execute(sql`set local idle_in_transaction_session_timeout = 30000`);
    return work(tx);
  });
}

/** For scripts and tests: closes the pool so the process can exit. */
export async function closeDb(): Promise<void> {
  const pool = globalForDb.nexoraPool;
  globalForDb.nexoraPool = undefined;
  globalForDb.nexoraDb = undefined;
  await pool?.end();
}
