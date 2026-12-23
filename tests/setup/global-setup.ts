import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import type { TestProject } from "vitest/node";

export type TestPg = { host: string; port: number; ownerPassword: string; appPassword: string };

declare module "vitest" {
  export interface ProvidedContext {
    pg: TestPg;
  }
}

/**
 * Starts a throwaway PostgreSQL container (credentials random per run, never written to disk) and
 * builds the template database in the same order as a real release:
 *   1. the schema owner (nexora_owner) applies the real migrations while NO nexora_app role exists;
 *   2. the restricted nexora_app role is created (LOGIN only, no attributes);
 *   3. the owner applies db/ops/app-grants.sql, the same file `npm run db:migrate` applies.
 * There are NO default privileges and no test-only grants: a table or privilege the grants file does
 * not give the app is denied here exactly as in production. Never add a broad grant to make a test
 * pass; fix db/ops/app-grants.sql and tests/db/app-grants-inventory.ts instead.
 * PG_IMAGE overrides the image (production runs PostgreSQL 18; the default stays 16 for speed).
 */
export default async function setup(project: TestProject) {
  const ownerPassword = randomBytes(18).toString("hex");
  const appPassword = randomBytes(18).toString("hex");

  let container: StartedPostgreSqlContainer;
  try {
    container = await new PostgreSqlContainer(process.env.PG_IMAGE ?? "postgres:16-alpine")
      .withDatabase("nexora_template")
      .withUsername("nexora_owner")
      .withPassword(ownerPassword)
      .start();
  } catch (error) {
    throw new Error(
      `Could not start the test PostgreSQL container. Is Docker Desktop running?\n${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const host = container.getHost();
  const port = container.getPort();
  const pool = new Pool({ connectionString: `postgres://nexora_owner:${ownerPassword}@${host}:${port}/nexora_template`, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "db/migrations" });
    await pool.query(`CREATE ROLE nexora_app LOGIN PASSWORD '${appPassword}'`);
    await pool.query(readFileSync("db/ops/app-grants.sql", "utf8"));
  } finally {
    await pool.end();
  }

  project.provide("pg", { host, port, ownerPassword, appPassword });

  return async () => {
    await container.stop();
  };
}
