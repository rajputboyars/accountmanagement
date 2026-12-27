import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getReminderProvider } from "@/modules/reporting";
import { startupEnvProblems } from "@/server/env";

const base = { NODE_ENV: "production", APP_DATABASE_URL: "postgresql://nexora_app:synthetic@db.internal:5432/nexora", OTP_PEPPER: "Xk9mQ2vL7pR4tW8yB3nJ6cF1hD5gS0aZXk9m", SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "k".repeat(24), MSG91_TEMPLATE_ID: "tpl" };
const meta = { WHATSAPP_PROVIDER: "meta", WHATSAPP_ACCESS_TOKEN: "t".repeat(30), WHATSAPP_PHONE_NUMBER_ID: "123456789" };
const problems = (extra: Record<string, string>) => startupEnvProblems({ ...base, ...extra } as NodeJS.ProcessEnv).join("\n");

describe("integration configuration is checked at start, per environment", () => {
  it("WhatsApp: empty or none is fine; meta needs its credentials; anything else is refused; webhook secrets must be long", () => {
    expect(problems({})).toBe("");
    expect(problems({ WHATSAPP_PROVIDER: "none" })).toBe("");
    expect(problems(meta)).toBe("");
    expect(problems({ WHATSAPP_PROVIDER: "meta" })).toMatch(/needs WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID/);
    expect(problems({ WHATSAPP_PROVIDER: "twilio" })).toMatch(/must be empty, "none" or "meta"/);
    expect(problems({ ...meta, WHATSAPP_APP_SECRET: "short" })).toMatch(/WHATSAPP_APP_SECRET must be at least 16/);
    expect(problems({ ...meta, WHATSAPP_VERIFY_TOKEN: "short" })).toMatch(/WHATSAPP_VERIFY_TOKEN must be at least 16/);
    expect(problems({ ...meta, WHATSAPP_APP_SECRET: "s".repeat(32), WHATSAPP_VERIFY_TOKEN: "v".repeat(24) })).toBe("");
  });

  it("the public demo can never send real WhatsApp messages or real SMS", () => {
    const demo = { ...base, SMS_PROVIDER: "demo", DEMO_MODE: "true", MSG91_AUTH_KEY: "", MSG91_TEMPLATE_ID: "" };
    expect(startupEnvProblems(demo as NodeJS.ProcessEnv)).toEqual([]);
    expect(startupEnvProblems({ ...demo, ...meta } as NodeJS.ProcessEnv).join("\n")).toMatch(/public demo must never send real WhatsApp/);
    expect(startupEnvProblems({ ...demo, SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "k".repeat(24), MSG91_TEMPLATE_ID: "t" } as NodeJS.ProcessEnv).join("\n")).toMatch(/DEMO_MODE=true needs SMS_PROVIDER=demo/);
    // Even if the setting slipped through, the provider is switched off at run time.
    expect(getReminderProvider({ NODE_ENV: "production", DEMO_MODE: "true", ...meta } as NodeJS.ProcessEnv)).toBeNull();
    expect(getReminderProvider({ NODE_ENV: "production", ...meta } as NodeJS.ProcessEnv)).not.toBeNull();
  });
});

describe("O1 scope: no payment-provider integration exists (PAY-006 is O2 only)", () => {
  it("has no payment gateway code, route, dependency or webhook", () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]));
    const gateway = /razorpay|paytm|cashfree|phonepe|stripe|juspay|payu\b|billdesk|instamojo|ccavenue/i;
    const offenders = walk("src").filter((f) => /\.(ts|tsx)$/.test(f) && gateway.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
    expect(readFileSync("package.json", "utf8")).not.toMatch(gateway);
    expect(walk("src/app/api").map((f) => f.replace(/\\/g, "/")).filter((f) => /webhooks\//.test(f))).toEqual(["src/app/api/webhooks/whatsapp/route.ts"]);
  });
});
