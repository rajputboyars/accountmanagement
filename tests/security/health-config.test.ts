import { afterEach, describe, expect, it, vi } from "vitest";
import { setupTestDatabase } from "../helpers/test-db";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const db = setupTestDatabase();
void db;
afterEach(() => vi.unstubAllEnvs());

/** A bad sign-in/SMS setting must fail the deploy health check, not wait for the first sign-in. */
describe("/api/health sign-in configuration", () => {
  const call = async () => {
    const { GET } = await import("@/app/api/health/route");
    const response = await GET();
    return { status: response.status, body: (await response.json()) as Record<string, string> };
  };
  const pepper = "p".repeat(40);

  it("is 503 with config invalid when production has the console provider, or msg91 without its key", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OTP_PEPPER", pepper);
    vi.stubEnv("SMS_PROVIDER", "console");
    expect(await call()).toMatchObject({ status: 503, body: { status: "degraded", config: "invalid" } });
    vi.stubEnv("SMS_PROVIDER", "msg91");
    vi.stubEnv("MSG91_AUTH_KEY", "");
    const result = await call();
    expect(result).toMatchObject({ status: 503, body: { config: "invalid" } });
    expect(JSON.stringify(result.body)).not.toMatch(/MSG91|key|template/i); // no reason is revealed
  });

  it("is healthy with a complete msg91 setting", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OTP_PEPPER", pepper);
    vi.stubEnv("SMS_PROVIDER", "msg91");
    vi.stubEnv("MSG91_AUTH_KEY", "k".repeat(24));
    vi.stubEnv("MSG91_TEMPLATE_ID", "tpl-synthetic");
    expect(await call()).toMatchObject({ status: 200, body: { status: "ok", config: "ok", database: "ok", migrations: "current" } });
  });
});
