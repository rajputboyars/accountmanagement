import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Guards the release order: verify -> migrate -> deploy, with no migration inside the Vercel build and
 * no second path to Production. These read the files as text (no YAML dependency).
 */
const workflow = readFileSync(".github/workflows/release.yml", "utf8").replace(/\r\n/g, "\n"); // checkouts may use CRLF
const jobBlock = (name: string) => {
  const match = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z]+:\\n|(?![\\s\\S]))`, "m").exec(workflow);
  if (!match) throw new Error(`job ${name} not found`);
  return match[1]!;
};

describe("release pipeline", () => {
  it("builds on Vercel without running migrations or seeds", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { buildCommand: string; git?: { deploymentEnabled?: Record<string, boolean> } };
    expect(vercel.buildCommand).toBe("npm run build");
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).toBe("next build");
    expect(pkg.scripts["build:deploy"]).toBeUndefined();
    expect(existsSync("scripts/migrate-on-deploy.mjs")).toBe(false);
  });

  it("turns off Vercel's own Git deployment of master, so the workflow is the only Production path", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { git?: { deploymentEnabled?: Record<string, boolean> } };
    expect(vercel.git?.deploymentEnabled?.master).toBe(false);
  });

  it("orders verify, then migrate, then deploy, each only on master", () => {
    expect(jobBlock("verify")).not.toMatch(/^\s+needs:/m);
    expect(jobBlock("migrate")).toMatch(/^\s+needs: verify$/m);
    expect(jobBlock("deploy")).toMatch(/^\s+needs: migrate$/m);
    for (const job of ["verify", "migrate", "deploy"]) expect(jobBlock(job)).toContain("if: github.ref == 'refs/heads/master'");
  });

  it("serialises runs so two releases can never migrate or deploy at once", () => {
    expect(workflow).toMatch(/^concurrency:\n  group: production-release\n  cancel-in-progress: false$/m);
  });

  it("uses least-privilege permissions and a protected environment, with no risky triggers", () => {
    expect(workflow).toMatch(/^permissions:\n  contents: read$/m);
    expect(workflow).not.toMatch(/pull_request_target|pull_request:/);
    expect(workflow).not.toMatch(/write-all|contents: write|id-token: write/);
    expect(jobBlock("migrate")).toContain("environment: production");
    expect(jobBlock("deploy")).toContain("environment: production");
    expect(jobBlock("verify")).not.toMatch(/secrets\./);
  });

  it("gives the owner connection only to the migrate job, from a secret, never echoed", () => {
    expect(workflow.match(/DATABASE_MIGRATION_URL/g)!.length).toBeGreaterThan(0);
    expect(jobBlock("deploy")).not.toContain("DATABASE_MIGRATION_URL");
    expect(jobBlock("verify")).not.toContain("DATABASE_MIGRATION_URL");
    for (const match of workflow.matchAll(/DATABASE_MIGRATION_URL: (.+)/g)) expect(match[1]).toBe("${{ secrets.DATABASE_MIGRATION_URL }}");
    expect(workflow).not.toMatch(/echo .*(DATABASE|TOKEN)/i);
    expect(workflow).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("migrates and applies grants through the same npm script, and seeds only for the public demo", () => {
    const migrate = jobBlock("migrate");
    expect(migrate).toContain("run: npm run db:migrate");
    expect(migrate).toMatch(/if: vars\.DEMO_MODE == 'true' && vars\.DEMO_SEED == 'true'/);
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["db:migrate"]).toBe("drizzle-kit migrate && node --env-file-if-exists=.env scripts/apply-app-grants.mjs");
  });

  it("deploys a prebuilt output, pinned CLI, from the same commit", () => {
    const deploy = jobBlock("deploy");
    expect(deploy).toContain("deploy --prebuilt --prod");
    expect(workflow).toMatch(/VERCEL_CLI_VERSION: "\d+\.\d+\.\d+"/);
    expect(deploy).toContain("actions/checkout@v4");
  });
});
