import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { outboxHealth } from "@/modules/reporting";
import { getDb } from "@/server/db";
import { getAuthEnv, isDemoMode } from "@/server/env";
import { log } from "@/server/log";

/**
 * Detailed operations status for the client's own monitor: GET /api/ops/status with `Authorization: Bearer $CRON_SECRET`
 * (the same secret as the scheduled jobs; without it configured the route is disabled). Unlike /api/health (public, up or down
 * only) it reports database latency, the background reminder queue and which optional integrations are switched on. Counts and
 * names only: never a phone number, message, customer, secret or connection detail.
 *
 * `status` is "ok", or "attention" with a `problems` list a human can act on (queue stuck, messages failing, database slow).
 */
const timed = async <T>(work: Promise<T>, ms: number): Promise<T> =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET ?? "";
  const given = Buffer.from((request.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
  const expected = Buffer.from(secret);
  if (secret.length < 32 || given.length !== expected.length || !timingSafeEqual(given, expected)) return new Response("Forbidden", { status: 403 });

  const problems: string[] = [];
  let databaseMs: number | null = null;
  try {
    const started = Date.now();
    await timed(getDb().execute(sql`select 1`), 3000);
    databaseMs = Date.now() - started;
    if (databaseMs > 1000) problems.push("Database answers slowly (over 1 second).");
  } catch {
    problems.push("Database is not answering.");
  }

  let queue: Awaited<ReturnType<typeof outboxHealth>> | null = null;
  if (databaseMs !== null) {
    try {
      queue = await timed(outboxHealth(), 3000);
      if (queue.oldestQueuedMinutes > 30) problems.push(`Reminder messages have waited ${queue.oldestQueuedMinutes} minutes: is the scheduler calling /api/jobs/whatsapp every minute?`);
      if (queue.stuckSending > 0) problems.push(`${queue.stuckSending} reminder message(s) were interrupted mid-send and are marked failed (not resent).`);
      if (queue.failedLastDay > 0) problems.push(`${queue.failedLastDay} reminder message(s) failed in the last day: check the WhatsApp provider settings.`);
    } catch {
      problems.push("The reminder queue could not be read.");
    }
  }

  let authConfig = true;
  try {
    getAuthEnv();
  } catch {
    authConfig = false;
    problems.push("Sign-in settings are invalid for this environment.");
  }

  const status = problems.length === 0 ? "ok" : "attention";
  if (status === "attention") log.warn("ops_status_attention", { problems: problems.length });
  return Response.json(
    {
      status,
      problems,
      databaseMs,
      queue,
      integrations: { sms: process.env.SMS_PROVIDER ?? null, whatsapp: process.env.WHATSAPP_PROVIDER?.trim() || "none", demo: isDemoMode() },
      signInConfigValid: authConfig,
      version: (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.APP_VERSION ?? "dev").slice(0, 12),
    },
    { status: 200, headers: { "cache-control": "no-store" } },
  );
}
