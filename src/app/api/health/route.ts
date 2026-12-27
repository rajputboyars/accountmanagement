import { sql } from "drizzle-orm";
import { connection } from "next/server";
import journal from "../../../../db/migrations/meta/_journal.json";
import { getDb } from "@/server/db";
import { getAuthEnv, isDemoMode } from "@/server/env";
import { migrationVerdict, type MigrationVerdict } from "@/server/migration-health";
import { log } from "@/server/log";

/**
 * Health check for the host / uptime monitor: GET /api/health → 200 only when the database answers AND its applied
 * migrations are exactly the ones this build ships; otherwise 503. No session needed (excluded from the proxy).
 * It also checks that the sign-in settings are valid for this environment (config: "ok" | "invalid": for example SMS
 * provider missing or not allowed in production), so a bad install fails the deploy check instead of failing at the first
 * sign-in. It reveals only up/down, a migration verdict and the short commit id: never the database, host, role or a count.
 *
 * migrations: "current" (applied list equals this build's), "pending" (this build ships migrations the database
 * lacks), "ahead" (the database has migrations this build does not know: for example right after rolling the
 * code back; the older code still runs, but it is not the state a release leaves, so it is reported, not hidden),
 * "unknown" (the state could not be read or does not match, which is never treated as healthy).
 */
const EXPECTED = journal.entries;
const EXPECTED_COUNT = EXPECTED.length;
const EXPECTED_LATEST = EXPECTED[EXPECTED.length - 1]?.when ?? 0;

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

export async function GET() {
  await connection(); // always run at request time, never pre-rendered at build
  let database: "ok" | "down" = "down";
  let migrations: MigrationVerdict = "unknown";
  let config: "ok" | "invalid" = "ok";
  try {
    getAuthEnv(); // throws on a missing or forbidden sign-in setting; the reason stays out of this response
  } catch {
    config = "invalid";
  }
  try {
    await withTimeout(getDb().execute(sql`select 1`), 3000);
    database = "ok";
    try {
      // Demo data must never be served by a live installation: a shop flagged `demo` (written only by the demo seed)
      // on a server that is not the public demo makes the configuration invalid, so the deploy check fails loudly.
      if (!isDemoMode()) {
        const demo = await withTimeout(getDb().execute(sql`select 1 from shops where settings ->> 'demo' = 'true' limit 1`), 3000);
        if (demo.rows.length > 0) config = "invalid";
      }
    } catch {
      // The shops table is unreadable: the migrations check below reports the broken state.
    }
    try {
      const result = await withTimeout(getDb().execute<{ n: number; latest: string | null }>(sql`select count(*)::int as n, max(created_at)::text as latest from drizzle.__drizzle_migrations`), 3000);
      const row = result.rows[0];
      migrations = migrationVerdict({ count: row?.n ?? 0, latest: row?.latest == null ? null : Number(row.latest) }, { count: EXPECTED_COUNT, latest: EXPECTED_LATEST });
    } catch {
      migrations = "unknown"; // the runtime role must be able to read the migration list (db/ops/app-grants.sql): if it cannot, say so
    }
  } catch {
    log.error("health_db_down");
  }
  const ok = database === "ok" && migrations === "current" && config === "ok";
  return Response.json(
    { status: ok ? "ok" : "degraded", database, migrations, config, version: (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.APP_VERSION ?? "dev").slice(0, 12) },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
