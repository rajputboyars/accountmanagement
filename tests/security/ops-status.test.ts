import { afterEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createCustomer } from "@/modules/parties";
import { createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const db = setupTestDatabase();
afterEach(() => vi.unstubAllEnvs());

const secret = "c".repeat(40);
const call = async (auth?: string) => {
  const { GET } = await import("@/app/api/ops/status/route");
  const response = await GET(new Request("http://localhost/api/ops/status", { headers: auth ? { authorization: auth } : {} }));
  return { status: response.status, text: await response.text() };
};
const production = () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("OTP_PEPPER", "p".repeat(40));
  vi.stubEnv("SMS_PROVIDER", "msg91");
  vi.stubEnv("MSG91_AUTH_KEY", "k".repeat(24));
  vi.stubEnv("MSG91_TEMPLATE_ID", "tpl-synthetic");
};

describe("/api/ops/status: detailed status behind the scheduler secret", () => {
  it("is closed without the secret, with a wrong one, or when the secret is too short", async () => {
    vi.stubEnv("CRON_SECRET", secret);
    expect((await call()).status).toBe(403);
    expect((await call("Bearer wrong")).status).toBe(403);
    expect((await call(`Bearer ${"c".repeat(39)}`)).status).toBe(403);
    vi.stubEnv("CRON_SECRET", "short");
    expect((await call("Bearer short")).status).toBe(403);
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(403);
  });

  it("reports ok with an empty queue, then names the problem when a reminder is stuck, and never leaks values", async () => {
    production();
    vi.stubEnv("CRON_SECRET", secret);
    const healthy = await call(`Bearer ${secret}`);
    expect(healthy.status).toBe(200);
    expect(JSON.parse(healthy.text)).toMatchObject({ status: "ok", problems: [], queue: { queued: 0, stuckSending: 0, failedLastDay: 0 }, integrations: { sms: "msg91", whatsapp: "none", demo: false } });
    expect(healthy.text).not.toContain(secret);
    expect(healthy.text).not.toMatch(/k{24}|p{40}|postgres/i);

    // Reminders that have waited an hour with no scheduler running, one interrupted mid-send, one failed today.
    const shop = await createTestShop(db, "Ops status");
    const session = (await signInAs(shop.users.owner)).session;
    const customerId = (await createCustomer(session, { name: "Customer Ops", phone: "9300000011", type: "retail", creditLimit: "1000" })).id;
    const insert = (status: string, key: string, age: string) =>
      db.owner.execute(sql`insert into whatsapp_messages (id, shop_id, customer_id, phone, purpose, body, dedupe_key, status, created_by, created_at, updated_at)
        values (gen_random_uuid(), ${shop.shopId}, ${customerId}, '919300000011', 'dues_reminder', 'synthetic', ${key}, ${status}, ${shop.users.owner.id}, now() - ${age}::interval, now() - ${age}::interval)`);
    await insert("queued", "k1", "1 hour");
    await insert("sending", "k2", "30 minutes");
    await insert("failed", "k3", "1 hour");
    const sick = await call(`Bearer ${secret}`);
    const body = JSON.parse(sick.text) as { status: string; problems: string[]; queue: Record<string, number> };
    expect(sick.status).toBe(200);
    expect(body).toMatchObject({ status: "attention", queue: { queued: 1, stuckSending: 1, failedLastDay: 1 } });
    expect(body.queue.oldestQueuedMinutes).toBeGreaterThanOrEqual(59);
    expect(body.problems.join(" ")).toMatch(/scheduler/);
    expect(sick.text).not.toMatch(/9300000011|synthetic|Customer Ops/); // counts only: no phone, text or name
  });
});
