import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { assertStartupEnv, getAuthEnv, isDemoMode, resolveAppEnv, startupEnvProblems } from "@/server/env";
import { securityHeaders } from "@/server/security-headers";

// Synthetic values only.
const secret = (n: number) => "Xk9mQ2vL7pR4tW8yB3nJ6cF1hD5gS0aZ".repeat(2).slice(0, n);
const db = "postgresql://nexora_app:synthetic-pass@db.internal:5432/nexora";
const live = { NODE_ENV: "production", APP_DATABASE_URL: db, OTP_PEPPER: secret(40), SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: secret(24), MSG91_TEMPLATE_ID: "tpl1" };
const demo = { NODE_ENV: "production", APP_DATABASE_URL: db, OTP_PEPPER: secret(40), SMS_PROVIDER: "demo", DEMO_MODE: "true" };
const problems = (source: Record<string, string>) => startupEnvProblems(source as NodeJS.ProcessEnv).join("\n");

describe("environment classes", () => {
  it("derives the class strictly when APP_ENV is missing", () => {
    expect(resolveAppEnv({ NODE_ENV: "production" })).toBe("production");
    expect(resolveAppEnv({ NODE_ENV: "production", DEMO_MODE: "true" })).toBe("demo");
    expect(resolveAppEnv({ NODE_ENV: "development" })).toBe("development");
    expect(resolveAppEnv({ NODE_ENV: "test" })).toBe("test");
    expect(resolveAppEnv({ NODE_ENV: "production", APP_ENV: "staging" })).toBe("staging");
    expect(resolveAppEnv({ NODE_ENV: "production", APP_ENV: "bogus" })).toBe("production"); // an unknown label never relaxes the rules
  });

  it("accepts a complete production, staging and demo configuration (the demo as deployed has no APP_ENV)", () => {
    expect(problems(live)).toBe("");
    expect(problems({ ...live, APP_ENV: "production" })).toBe("");
    expect(problems({ ...live, APP_ENV: "staging" })).toBe("");
    expect(problems(demo)).toBe("");
    expect(problems({ ...demo, APP_ENV: "demo" })).toBe("");
  });

  it("keeps demo behaviour out of staging and production, whatever else is set", () => {
    for (const appEnv of ["production", "staging"]) {
      expect(problems({ ...live, APP_ENV: appEnv, DEMO_MODE: "true" })).toMatch(/DEMO_MODE=true is not allowed/);
      expect(problems({ ...demo, APP_ENV: appEnv })).toMatch(/requires SMS_PROVIDER=msg91/);
      expect(problems({ ...live, APP_ENV: appEnv, SMS_PROVIDER: "console" })).toMatch(/SMS_PROVIDER/);
      expect(problems({ ...live, APP_ENV: appEnv, SEED_ALLOW: "true" })).toMatch(/SEED_ALLOW and DEMO_SEED/);
      expect(problems({ ...live, APP_ENV: appEnv, DEMO_SEED: "true" })).toMatch(/SEED_ALLOW and DEMO_SEED/);
    }
    expect(problems({ ...live, APP_ENV: "production", SEED_ALLOW: "false", DEMO_SEED: "" })).toBe(""); // an explicit off value is fine
    // An unlabelled production server without DEMO_MODE is a production server.
    expect(problems({ ...live, SMS_PROVIDER: "demo" })).toMatch(/requires SMS_PROVIDER=msg91/);
  });

  it("never mixes the demo with a real SMS provider, and a demo label needs DEMO_MODE", () => {
    expect(problems({ ...demo, SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: secret(24), MSG91_TEMPLATE_ID: "t" })).toMatch(/DEMO_MODE=true needs SMS_PROVIDER=demo/);
    expect(problems({ ...live, APP_ENV: "demo" })).toMatch(/APP_ENV=demo needs DEMO_MODE=true/);
    expect(problems({ ...live, APP_ENV: "nonsense" })).toMatch(/APP_ENV must be one of/);
  });

  it("makes isDemoMode false for staging and production even if DEMO_MODE leaks in", () => {
    expect(isDemoMode({ NODE_ENV: "production", DEMO_MODE: "true" })).toBe(true); // the live demo
    expect(isDemoMode({ NODE_ENV: "production", DEMO_MODE: "true", APP_ENV: "demo" })).toBe(true);
    expect(isDemoMode({ NODE_ENV: "production", DEMO_MODE: "true", APP_ENV: "production" })).toBe(false);
    expect(isDemoMode({ NODE_ENV: "production", DEMO_MODE: "true", APP_ENV: "staging" })).toBe(false);
    expect(isDemoMode({ NODE_ENV: "production", APP_ENV: "demo" })).toBe(false);
    expect(isDemoMode({ NODE_ENV: "production" })).toBe(false);
  });

  it("requires a strong CRON_SECRET when one is set and treats an empty one as unset", () => {
    expect(problems({ ...live, CRON_SECRET: "short" })).toMatch(/CRON_SECRET must be at least 32/);
    expect(problems({ ...live, CRON_SECRET: "" })).toBe("");
    expect(getAuthEnv({ ...live, CRON_SECRET: secret(40) } as NodeJS.ProcessEnv).CRON_SECRET).toHaveLength(40);
  });
});

describe("startup validation", () => {
  it("reports names and reasons only, never values, and refuses the owner role", () => {
    const text = problems({ ...live, OTP_PEPPER: "tooshort-SECRETVALUE", APP_DATABASE_URL: "postgresql://neondb_owner:OWNERPASSWORD@h/db" });
    expect(text).toMatch(/OTP_PEPPER/);
    expect(text).toMatch(/APP_DATABASE_URL must use the restricted application role/);
    for (const value of ["SECRETVALUE", "OWNERPASSWORD"]) expect(text).not.toContain(value);
  });

  it("stops the server at start in production, with the reasons and a pointer to the guide", () => {
    expect(() => assertStartupEnv({ ...live, DEMO_MODE: "true", APP_ENV: "production" } as NodeJS.ProcessEnv)).toThrow(/cannot start.*APP_ENV=production[\s\S]*DEMO_MODE[\s\S]*docs\/environments\.md/);
    expect(() => assertStartupEnv(live as NodeJS.ProcessEnv)).not.toThrow();
  });
});

describe("instrumentation register()", () => {
  afterEach(() => vi.unstubAllEnvs());
  const stub = (values: Record<string, string>) => { for (const [k, v] of Object.entries(values)) vi.stubEnv(k, v); };

  it("refuses to boot a production server with an invalid environment", async () => {
    stub({ NEXT_RUNTIME: "nodejs", NODE_ENV: "production", NEXT_PHASE: "phase-production-server", APP_DATABASE_URL: db, OTP_PEPPER: secret(40), SMS_PROVIDER: "console" });
    await expect(register()).rejects.toThrow(/cannot start/);
  });

  it("boots a valid production server, and does not run during the build, in development or on the edge runtime", async () => {
    stub({ NEXT_RUNTIME: "nodejs", NEXT_PHASE: "phase-production-server", ...live });
    await expect(register()).resolves.toBeUndefined();
    stub({ NEXT_PHASE: "phase-production-build", SMS_PROVIDER: "console" });
    await expect(register()).resolves.toBeUndefined();
    stub({ NEXT_PHASE: "phase-production-server", NEXT_RUNTIME: "edge" });
    await expect(register()).resolves.toBeUndefined();
    stub({ NEXT_RUNTIME: "nodejs", NODE_ENV: "development" });
    await expect(register()).resolves.toBeUndefined();
  });
});

describe("templates and packaging", () => {
  const fill = (file: string) => {
    const env: Record<string, string> = {};
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (m) env[m[1]!] = m[2]!.replace(/REPLACE_WITH_[A-Z_0-9]*|REPLACE/g, secret(40)).replace(/HOST/, "db.internal");
    }
    return env;
  };

  it("the staging and demo templates become valid once their placeholders are replaced, and hold no real secret", () => {
    for (const file of ["deploy/env.staging.example", "deploy/env.demo.example"]) {
      const env = fill(file);
      expect(startupEnvProblems(env as NodeJS.ProcessEnv), file).toEqual([]);
      expect(readFileSync(file, "utf8")).not.toMatch(/postgres(ql)?:\/\/[^:\s]+:(?!REPLACE)[^@\s]+@/); // every password is a placeholder
    }
    expect(fill("deploy/env.staging.example").APP_ENV).toBe("staging");
    expect(fill("deploy/env.demo.example").APP_ENV).toBe("demo");
  });

  it("the Compose file fixes the client install to production and never passes demo or seed switches", () => {
    const compose = readFileSync("deploy/docker-compose.client.yml", "utf8");
    expect(compose).toMatch(/APP_ENV: production/);
    expect(compose).not.toMatch(/DEMO_MODE|DEMO_SEED|SEED_ALLOW|DATABASE_MIGRATION_URL: .*\n\s+(NODE_ENV|APP_ENV)/);
    expect(compose.slice(compose.indexOf("  app:"), compose.indexOf("  proxy:"))).not.toMatch(/MIGRATION_URL|nexora_owner/);
  });

  it("the root template is safe: console provider for development, no real value", () => {
    const text = readFileSync(".env.example", "utf8");
    expect(text).toMatch(/^SMS_PROVIDER=console$/m);
    expect(text).not.toMatch(/^DEMO_MODE=true/m);
    expect(text).not.toMatch(/placeholder, not implemented/);
  });
});

describe("security headers", () => {
  it("pins the response headers; HSTS only in production", () => {
    const prod = Object.fromEntries(securityHeaders(true).map((h) => [h.key, h.value]));
    expect(prod).toMatchObject({
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    expect(prod["Content-Security-Policy"]).toMatch(/frame-ancestors 'none'/);
    expect(prod["Permissions-Policy"]).toMatch(/camera=\(\)/);
    expect(prod["Strict-Transport-Security"]).toMatch(/max-age=31536000/);
    expect(securityHeaders(false).some((h) => h.key === "Strict-Transport-Security")).toBe(false);
    expect(readFileSync("next.config.ts", "utf8")).toMatch(/securityHeaders\(/);
  });
});
