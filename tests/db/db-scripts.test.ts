import { spawnSync } from "node:child_process";
import { Pool } from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * The owner-only scripts, run for real against disposable databases: the grants applier and the demo
 * seed. Both must read only DATABASE_MIGRATION_URL, fail loudly, never print credentials, and the seed
 * must be idempotent.
 */
const db = setupTestDatabase();
const pg = inject("pg");
const ownerUrl = (name: string) => `postgres://nexora_owner:${pg.ownerPassword}@${pg.host}:${pg.port}/${name}`;
const secrets = [pg.ownerPassword, pg.appPassword];

function run(command: string[], env: Record<string, string>) {
  const result = spawnSync(process.execPath, command, {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 120_000,
    env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", NODE_ENV: "test", ...env },
  });
  const output = `${result.stdout}${result.stderr}`;
  for (const secret of secrets) expect(output, "a credential was printed").not.toContain(secret);
  return { status: result.status, output };
}
const grants = (env: Record<string, string>) => run(["scripts/apply-app-grants.mjs"], env);
const seed = (env: Record<string, string>) => run(["--import", "tsx", "db/seed/sample-shop.ts"], env);

const extraPools: Pool[] = [];
afterAll(async () => {
  for (const pool of extraPools) await pool.end();
});

describe("scripts/apply-app-grants.mjs", () => {
  it("applies and verifies the grants as the owner, repeatedly", () => {
    const env = { DATABASE_MIGRATION_URL: ownerUrl(db.name) };
    for (let i = 0; i < 2; i += 1) {
      const result = grants(env);
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain("Grants applied and verified.");
    }
  });

  it("has no fallback: refuses without DATABASE_MIGRATION_URL even when other connections are set", () => {
    const result = grants({ DATABASE_URL: ownerUrl(db.name), APP_DATABASE_URL: ownerUrl(db.name), DATABASE_URL_UNPOOLED: ownerUrl(db.name) });
    expect(result.status).toBe(1);
    expect(result.output).toContain("DATABASE_MIGRATION_URL is not set");
  });

  it("refuses to run as the application role", () => {
    const result = grants({ DATABASE_MIGRATION_URL: `postgres://nexora_app:${pg.appPassword}@${pg.host}:${pg.port}/${db.name}` });
    expect(result.status).toBe(1);
    expect(result.output).toContain("must be applied by the schema owner");
  });

  it("fails and changes nothing when the schema is not migrated (transaction rolled back)", async () => {
    const empty = `empty_${Date.now().toString(36)}`;
    const admin = new Pool({ connectionString: ownerUrl("postgres"), max: 1 });
    extraPools.push(admin);
    await admin.query(`CREATE DATABASE ${empty}`);
    try {
      const result = grants({ DATABASE_MIGRATION_URL: ownerUrl(empty) });
      expect(result.status).toBe(1);
      expect(result.output).toContain("[grants] Failed:");
      const probe = new Pool({ connectionString: ownerUrl(empty), max: 1 });
      try {
        // The script's first statements ran, then failed; the explicit transaction must have rolled all of it back.
        const acl = await probe.query("select coalesce(nspacl::text, '') as acl from pg_namespace where nspname = 'public'");
        expect(acl.rows[0].acl).not.toContain("nexora_app");
      } finally {
        await probe.end();
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${empty}`).catch(() => undefined);
    }
  });
});

describe("db/seed/sample-shop.ts (public demo seed)", () => {
  const counts = async () => {
    const rows = await Promise.all(
      ["shops", "users", "products", "customers", "suppliers", "ledger_entries", "stock_movements", "audit_log", "party_balances", "stock_levels", "role_permissions"].map(async (table) => [table, Number((await db.ownerPool.query(`select count(*)::int as n from ${table}`)).rows[0].n)] as const),
    );
    return Object.fromEntries(rows);
  };

  it("loads the sample shop once and is idempotent on a second run", async () => {
    const env = { DATABASE_MIGRATION_URL: ownerUrl(db.name), SEED_ALLOW: "true" };
    const first = seed(env);
    expect(first.status, first.output).toBe(0);
    const afterFirst = await counts();
    expect(afterFirst.shops).toBe(1);
    expect(afterFirst.products).toBeGreaterThan(0);
    expect(afterFirst.ledger_entries).toBeGreaterThan(0);
    const second = seed(env);
    expect(second.status, second.output).toBe(0);
    expect(await counts()).toEqual(afterFirst);
  });

  it("leaves the cache tables equal to their journals after seeding (stock and balances)", async () => {
    const stock = await db.ownerPool.query("select count(*)::int as n from (select product_id, godown_id, sum(qty_base) q from stock_movements group by 1, 2) m left join stock_levels l using (product_id, godown_id) where l.qty_base is distinct from m.q");
    expect(stock.rows[0].n).toBe(0);
    const balances = await db.ownerPool.query("select count(*)::int as n from (select party_type, party_id, sum(debit_paise - credit_paise) b from ledger_entries group by 1, 2) m left join party_balances p using (party_type, party_id) where p.balance_paise is distinct from m.b");
    expect(balances.rows[0].n).toBe(0);
  });

  it("has no fallback: refuses without DATABASE_MIGRATION_URL even when APP/DATABASE URLs are set", () => {
    const result = seed({ DATABASE_URL: ownerUrl(db.name), APP_DATABASE_URL: ownerUrl(db.name), SEED_ALLOW: "true" });
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("DATABASE_MIGRATION_URL is not set");
  });

  it("refuses without SEED_ALLOW outside demo mode, and in NODE_ENV=production", () => {
    const base = { DATABASE_MIGRATION_URL: ownerUrl(db.name) };
    const noAllow = seed(base);
    expect(noAllow.status).not.toBe(0);
    expect(noAllow.output).toContain("SEED_ALLOW");
    const production = seed({ ...base, SEED_ALLOW: "true", NODE_ENV: "production" });
    expect(production.status).not.toBe(0);
    expect(production.output).toContain("NODE_ENV is production");
  });

  it("fails with a non-zero exit when the database cannot be seeded (schema missing)", async () => {
    const empty = `seedempty_${Date.now().toString(36)}`;
    const admin = new Pool({ connectionString: ownerUrl("postgres"), max: 1 });
    extraPools.push(admin);
    await admin.query(`CREATE DATABASE ${empty}`);
    try {
      const result = seed({ DATABASE_MIGRATION_URL: ownerUrl(empty), SEED_ALLOW: "true" });
      expect(result.status).not.toBe(0);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${empty}`).catch(() => undefined);
    }
  });
});
