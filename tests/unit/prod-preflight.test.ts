import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GRANTS_INVENTORY } from "../db/app-grants-inventory";

/**
 * The Production preflight must fail closed and never print a secret. These run the real script with fake settings:
 * every case is refused BEFORE any database connection is attempted, so nothing here touches a network or a database.
 */
const SECRET = "Zx9-very-secret-password-4471";
const base = {
  PREFLIGHT_TARGET: "production",
  PREFLIGHT_EXPECTED_ENDPOINT: "ep-example-prod-12345678",
  PREFLIGHT_CONFIRM: "ep-example-prod-12345678",
  APP_DATABASE_URL: `postgresql://nexora_app:${SECRET}@ep-example-prod-12345678-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`,
  DATABASE_MIGRATION_URL: `postgresql://owner_role:${SECRET}2@ep-example-prod-12345678.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`,
};
const run = (env: Record<string, string>) => {
  const result = spawnSync(process.execPath, ["scripts/prod-preflight.mjs"], { env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8", timeout: 20000 });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
};

describe("production preflight script", () => {
  it("refuses to run without a target, a confirmation or the connections", () => {
    for (const missing of ["PREFLIGHT_TARGET", "PREFLIGHT_EXPECTED_ENDPOINT", "PREFLIGHT_CONFIRM", "APP_DATABASE_URL", "DATABASE_MIGRATION_URL"]) {
      const env: Record<string, string> = { ...base };
      delete env[missing];
      const { code, output } = run(env);
      expect(code, missing).toBe(1);
      expect(output, missing).toContain(missing);
      expect(output).not.toContain(SECRET);
    }
  });

  it("refuses a confirmation that does not repeat the endpoint, and a rehearsal pointed at Production", () => {
    expect(run({ ...base, PREFLIGHT_CONFIRM: "ep-something-else-1" }).code).toBe(1);
    const rehearsal = run({ ...base, PREFLIGHT_TARGET: "rehearsal", PREFLIGHT_PRODUCTION_ENDPOINT: base.PREFLIGHT_EXPECTED_ENDPOINT });
    expect(rehearsal.code).toBe(1);
    expect(rehearsal.output).toMatch(/must not target the Production endpoint/);
    expect(run({ ...base, PREFLIGHT_TARGET: "rehearsal" }).output).toContain("PREFLIGHT_PRODUCTION_ENDPOINT");
  });

  it("stops before connecting when a connection is on the wrong endpoint, uses the wrong role or is not separate", () => {
    const wrongHost = run({ ...base, APP_DATABASE_URL: base.APP_DATABASE_URL.replace("ep-example-prod-12345678", "ep-another-project-99999999") });
    expect(wrongHost.code).toBe(1);
    expect(wrongHost.output).toMatch(/FAIL  runtime connection is on the expected endpoint/);
    expect(wrongHost.output).toMatch(/no database connection was attempted/);

    const lookalike = run({ ...base, DATABASE_MIGRATION_URL: base.DATABASE_MIGRATION_URL.replace("ap-southeast-1.aws.neon.tech", "evil.example.com") });
    expect(lookalike.code).toBe(1);
    expect(lookalike.output).toMatch(/FAIL  migration connection is on the expected endpoint/);

    const owner = run({ ...base, APP_DATABASE_URL: base.APP_DATABASE_URL.replace("nexora_app", "owner_role") });
    expect(owner.output).toMatch(/FAIL  runtime role is nexora_app/);
    expect(owner.output).toMatch(/FAIL  runtime and migration roles differ/);

    const same = run({ ...base, DATABASE_MIGRATION_URL: base.APP_DATABASE_URL });
    expect(same.output).toMatch(/FAIL  runtime and migration passwords differ/);
    expect(same.output).toMatch(/FAIL  migration connection is direct/);
    for (const result of [wrongHost, owner, same]) {
      expect(result.code).toBe(1);
      expect(result.output).not.toContain(SECRET);
      expect(result.output).not.toMatch(/neon\.tech|postgres(ql)?:\/\//);
    }
  });

  it("is read-only by construction and can read the approved grant matrix it compares against", () => {
    const source = readFileSync("scripts/prod-preflight.mjs", "utf8");
    expect(source).toContain('begin read only');
    // Every SQL statement the script sends is a SELECT, or the transaction control around them.
    const statements = [...source.matchAll(/\bq\(\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(statements.length).toBeGreaterThan(15);
    for (const statement of statements) expect(statement, statement).toMatch(/^select /i);
    expect([...source.matchAll(/\.query\("([^"]+)"/g)].map((m) => m[1]).every((sql) => ["begin read only", "rollback"].includes(sql!))).toBe(true);
    expect(source).not.toMatch(/console\.(log|error)\([^)]*(\.raw|password|\.host)/);
    // The script parses the inventory file with a regex: keep that format stable.
    const body = /GRANTS_INVENTORY: Record<string, string> = \{([\s\S]*?)\n\};/.exec(readFileSync("tests/db/app-grants-inventory.ts", "utf8"))![1]!;
    expect([...body.matchAll(/^\s+(\w+): "([SIUD]+)",/gm)].length).toBe(Object.keys(GRANTS_INVENTORY).length);
  });
});
