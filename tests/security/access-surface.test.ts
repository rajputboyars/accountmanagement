import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { POST as cspReport } from "@/app/api/csp-report/route";
import { POST as whatsappWebhook } from "@/app/api/webhooks/whatsapp/route";
import { readBoundedText } from "@/server/bounded-body";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
const files = walk("src").filter((f) => /\.(ts|tsx)$/.test(f));
const rel = (f: string) => relative(".", f).replace(/\\/g, "/");
const text = (f: string) => readFileSync(f, "utf8");

/** The only server-action files that run before anyone is signed in. */
const PUBLIC_ACTION_FILES = ["src/app/(auth)/login/actions.ts", "src/app/(auth)/setup/actions.ts"];
/** Routes with no session: each authenticates itself (secret, signature) or reveals nothing. */
const PUBLIC_ROUTES = ["src/app/api/csp-report/route.ts", "src/app/api/health/route.ts", "src/app/api/jobs/whatsapp/route.ts", "src/app/api/ops/status/route.ts", "src/app/api/session/route.ts", "src/app/api/webhooks/whatsapp/route.ts"];

describe("access surface (source-level guards)", () => {
  it("every server-action file outside sign-in and setup resolves a session or permission on the server", () => {
    const actionFiles = files.filter((f) => /^\s*["']use server["']/m.test(text(f)));
    expect(actionFiles.length).toBeGreaterThan(15);
    const unguarded = actionFiles.map(rel).filter((f) => !PUBLIC_ACTION_FILES.includes(f) && !/requireSession|requireActionPermission|checkPagePermission|getCurrentSession|requirePermission|requireOwner/.test(text(f)));
    expect(unguarded).toEqual([]);
  });

  it("every API route is either on the reviewed public list or reads the session", () => {
    const routes = files.map(rel).filter((f) => f.startsWith("src/app/api/") && f.endsWith("/route.ts"));
    const unexpected = routes.filter((f) => !PUBLIC_ROUTES.includes(f) && !/getCurrentSession|requireSession/.test(text(f)));
    expect(unexpected).toEqual([]);
    // The two secret-protected routes fail closed.
    expect(text("src/app/api/jobs/whatsapp/route.ts")).toMatch(/secret\.length < 32/);
    expect(text("src/app/api/ops/status/route.ts")).toMatch(/secret\.length < 32/);
    expect(text("src/app/api/webhooks/whatsapp/route.ts")).toMatch(/verifyWebhookSignature/);
  });

  it("no browser-exposed environment variable exists, and client components read no environment", () => {
    for (const f of files) expect(text(f), rel(f)).not.toMatch(/NEXT_PUBLIC_/);
    expect(text("next.config.ts")).not.toMatch(/NEXT_PUBLIC_|\benv:\s*\{/);
    expect(readFileSync(".env.example", "utf8")).not.toMatch(/NEXT_PUBLIC_/);
    const clientFiles = files.filter((f) => /^\s*["']use client["']/m.test(text(f)));
    expect(clientFiles.length).toBeGreaterThan(20);
    const readsEnv = clientFiles.map(rel).filter((f) => /process\.env\.(?!NODE_ENV\b)/.test(text(f)));
    expect(readsEnv).toEqual([]);
  });

  it("nothing logs a secret-named variable", () => {
    const offenders = files.map(rel).filter((f) => /console\.\w+\([^)]*process\.env\.(OTP_PEPPER|SETUP_TOKEN|CRON_SECRET|MSG91_AUTH_KEY|APP_DATABASE_URL|WHATSAPP_ACCESS_TOKEN|WHATSAPP_APP_SECRET)/.test(text(f)));
    expect(offenders).toEqual([]);
  });
});

describe("bounded request bodies on unauthenticated routes", () => {
  const post = (body: BodyInit, headers: Record<string, string> = {}) => new Request("http://localhost/x", { method: "POST", body, headers });

  it("reads small bodies and refuses oversize ones without buffering them", async () => {
    expect(await readBoundedText(post("hello"), 10)).toBe("hello");
    expect(await readBoundedText(post("x".repeat(11)), 10)).toBeNull();
    expect(await readBoundedText(post("{}", { "content-length": "999999" }), 10)).toBeNull(); // declared size alone refuses
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1024)); if (pulled > 1000) controller.close(); } });
    const request = new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readBoundedText(request, 4096)).toBeNull();
    expect(pulled).toBeLessThan(20); // stopped reading long before the 1 MB the sender offered
  });

  it("the CSP report endpoint and the webhook stay safe with an oversize body", async () => {
    expect((await cspReport(post("x".repeat(9000)))).status).toBe(204);
    const huge = post("x".repeat(1_000_100), { "x-hub-signature-256": "sha256=00" });
    expect((await whatsappWebhook(huge)).status).toBe(403);
  });
});
