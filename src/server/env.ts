import { z } from "zod";

/**
 * Environment validation. Each group is validated on first use (not at import), so pages that
 * never touch the database or auth still build and render. Values are never logged.
 */

const nodeEnv = z.enum(["development", "test", "production"]).default("development");

/**
 * The kind of installation this process is. Set APP_ENV explicitly on every deployment; the Docker client install
 * hard-codes `production`. When it is missing it is derived, and the derivation is strict: DEMO_MODE=true means demo,
 * any other NODE_ENV=production process is treated as production, so an unlabelled server can never run demo behaviour.
 *   development / test : a developer machine or the test suite (console sign-in codes allowed outside NODE_ENV=production)
 *   demo               : the public sample-data demo (DEMO_MODE=true, SMS_PROVIDER=demo, never real shop data)
 *   staging            : a rehearsal server on synthetic data, real-provider rules (no demo, no console codes)
 *   production         : a client's live installation (no demo, no console codes, no seed switches)
 */
export const APP_ENVS = ["development", "test", "demo", "staging", "production"] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export function resolveAppEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  const explicit = source.APP_ENV?.trim();
  if (explicit && (APP_ENVS as readonly string[]).includes(explicit)) return explicit as AppEnv;
  if (source.DEMO_MODE === "true") return "demo";
  if (source.NODE_ENV === "production") return "production";
  return source.NODE_ENV === "test" ? "test" : "development";
}

const postgresUrl = z
  .string({ error: "APP_DATABASE_URL is not set. The app connects only through APP_DATABASE_URL (the least-privilege nexora_app role). See .env.example." })
  .min(1, "APP_DATABASE_URL is empty.")
  .refine((value) => /^postgres(ql)?:\/\//.test(value), "APP_DATABASE_URL must start with postgres:// or postgresql://");

/**
 * Role names that must never serve application traffic: schema owners and superusers. The runtime
 * role is `nexora_app`; DDL and migrations use DATABASE_MIGRATION_URL from CI only.
 */
const OWNER_LIKE_USER = /(^|[^a-z0-9])(owner|admin|administrator|superuser|root|postgres|neondb_owner)([^a-z0-9]|$)/i;

export function databaseUser(url: string): string {
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return "";
  }
}

export function isOwnerLikeUser(user: string): boolean {
  return user === "" || OWNER_LIKE_USER.test(user);
}

const dbEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    // Runtime connection. Deliberately NOT DATABASE_URL: that name is managed by the Neon integration and holds the owner role.
    APP_DATABASE_URL: postgresUrl,
    // Only read to prove the runtime never uses the owner connection.
    DATABASE_MIGRATION_URL: z.string().optional(),
    DATABASE_URL_UNPOOLED: z.string().optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  })
  .superRefine((env, ctx) => {
    const user = databaseUser(env.APP_DATABASE_URL);
    if (isOwnerLikeUser(user)) {
      ctx.addIssue({ code: "custom", path: ["APP_DATABASE_URL"], message: "APP_DATABASE_URL must use the restricted application role (nexora_app), not an owner, admin or superuser role." });
    }
    for (const other of [env.DATABASE_MIGRATION_URL, env.DATABASE_URL_UNPOOLED]) {
      if (other && databaseUser(other) === user) {
        ctx.addIssue({ code: "custom", path: ["APP_DATABASE_URL"], message: "APP_DATABASE_URL uses the same role as the migration connection. The runtime must use its own restricted role." });
      }
    }
  });

const authEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    APP_ENV: z
      .string()
      .trim()
      .optional()
      .transform((value) => value || undefined)
      .refine((value) => value === undefined || (APP_ENVS as readonly string[]).includes(value), `APP_ENV must be one of: ${APP_ENVS.join(", ")}.`)
      .transform((value) => value as AppEnv | undefined),
    OTP_PEPPER: z
      .string({ error: "OTP_PEPPER is not set. Generate one with: npm run secret" })
      .min(32, "OTP_PEPPER must be at least 32 characters (use npm run secret)."),
    // Optional: when absent, first-run setup is disabled (never open by default).
    SETUP_TOKEN: z
      .string()
      .min(32, "SETUP_TOKEN must be at least 32 characters (use npm run secret).")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    SESSION_COOKIE_NAME: z
      .string()
      .regex(/^[a-z_]{3,32}$/, "SESSION_COOKIE_NAME may only use lowercase letters and _")
      .default("nx_session"),
    SMS_PROVIDER: z.enum(["console", "msg91", "demo"]).default("console"),
    // Public demo only: sign-in codes are shown on screen. Never use with real shop data.
    DEMO_MODE: z.enum(["true", "false", ""]).optional().transform((value) => value === "true"),
    // MSG91 (DLT-registered OTP template). Required when SMS_PROVIDER=msg91.
    MSG91_AUTH_KEY: z.string().trim().optional(),
    MSG91_TEMPLATE_ID: z.string().trim().optional(),
    MSG91_OTP_VARIABLE: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,30}$/, "MSG91_OTP_VARIABLE must be a template variable name.").default("otp"),
    // Optional integrations: when set they must be strong, so a placeholder can never guard a public endpoint.
    CRON_SECRET: z.string().min(32, "CRON_SECRET must be at least 32 characters (use npm run secret).").optional().or(z.literal("").transform(() => undefined)),
    // WhatsApp reminders (optional). Empty or "none" means manual sharing only; "meta" needs the credentials below.
    WHATSAPP_PROVIDER: z.string().trim().optional(),
    WHATSAPP_ACCESS_TOKEN: z.string().trim().optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().trim().optional(),
    WHATSAPP_APP_SECRET: z.string().trim().optional(),
    WHATSAPP_VERIFY_TOKEN: z.string().trim().optional(),
    // Switches that load synthetic data; never allowed on a staging or production installation.
    SEED_ALLOW: z.string().optional(),
    DEMO_SEED: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    const appEnv = env.APP_ENV ?? resolveAppEnv({ NODE_ENV: env.NODE_ENV, DEMO_MODE: env.DEMO_MODE ? "true" : undefined });
    const live = appEnv === "staging" || appEnv === "production";
    if (live && env.DEMO_MODE) {
      ctx.addIssue({ code: "custom", path: ["DEMO_MODE"], message: `DEMO_MODE=true is not allowed when APP_ENV=${appEnv}. The demo shows sign-in codes on screen and shares one synthetic owner.` });
    }
    if (live && env.SMS_PROVIDER !== "msg91") {
      ctx.addIssue({ code: "custom", path: ["SMS_PROVIDER"], message: `APP_ENV=${appEnv} requires SMS_PROVIDER=msg91 (demo and console providers are for the demo and development only).` });
    }
    const switchedOn = (value: string | undefined) => /^(true|1|yes|on)$/i.test(value?.trim() ?? "");
    if (live && (switchedOn(env.SEED_ALLOW) || switchedOn(env.DEMO_SEED))) {
      ctx.addIssue({ code: "custom", path: ["SEED_ALLOW"], message: `SEED_ALLOW and DEMO_SEED load synthetic data and must not be switched on when APP_ENV=${appEnv}.` });
    }
    const whatsapp = env.WHATSAPP_PROVIDER ?? "";
    if (whatsapp && whatsapp !== "none" && whatsapp !== "meta") {
      ctx.addIssue({ code: "custom", path: ["WHATSAPP_PROVIDER"], message: 'WHATSAPP_PROVIDER must be empty, "none" or "meta".' });
    }
    if (whatsapp === "meta") {
      if (!env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) ctx.addIssue({ code: "custom", path: ["WHATSAPP_PROVIDER"], message: "WHATSAPP_PROVIDER=meta needs WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID." });
      if (env.DEMO_MODE || appEnv === "demo") ctx.addIssue({ code: "custom", path: ["WHATSAPP_PROVIDER"], message: "The public demo must never send real WhatsApp messages: leave WHATSAPP_PROVIDER empty." });
    }
    for (const name of ["WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"] as const) {
      const value = env[name];
      if (value && value.length < 16) ctx.addIssue({ code: "custom", path: [name], message: `${name} must be at least 16 characters when set.` });
    }
    if (appEnv === "demo" && !env.DEMO_MODE) {
      ctx.addIssue({ code: "custom", path: ["APP_ENV"], message: "APP_ENV=demo needs DEMO_MODE=true." });
    }
    if (env.DEMO_MODE && env.SMS_PROVIDER !== "demo") {
      ctx.addIssue({ code: "custom", path: ["DEMO_MODE"], message: "DEMO_MODE=true needs SMS_PROVIDER=demo. A demo must never be able to send real SMS or sign real users in." });
    }
    if (env.NODE_ENV === "production" && env.SMS_PROVIDER === "console") {
      ctx.addIssue({ code: "custom", path: ["SMS_PROVIDER"], message: "The console OTP provider is not allowed in production." });
    }
    if (env.SMS_PROVIDER === "demo" && !env.DEMO_MODE) {
      ctx.addIssue({ code: "custom", path: ["SMS_PROVIDER"], message: "SMS_PROVIDER=demo needs DEMO_MODE=true (public demo with sample data only)." });
    }
    if (env.SMS_PROVIDER === "msg91") {
      if (!env.MSG91_AUTH_KEY || env.MSG91_AUTH_KEY.length < 16) ctx.addIssue({ code: "custom", path: ["MSG91_AUTH_KEY"], message: "MSG91_AUTH_KEY is not set." });
      if (!env.MSG91_TEMPLATE_ID) ctx.addIssue({ code: "custom", path: ["MSG91_TEMPLATE_ID"], message: "MSG91_TEMPLATE_ID (the DLT-approved OTP template) is not set." });
    }
  });

export type DbEnv = z.infer<typeof dbEnvSchema>;
export type AuthEnv = z.infer<typeof authEnvSchema>;

function parse<T>(schema: z.ZodType<T>, source: NodeJS.ProcessEnv, label: string): T {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `- ${issue.path.join(".") || "env"}: ${issue.message}`).join("\n");
    throw new Error(`Invalid ${label} environment:\n${problems}`);
  }
  return parsed.data;
}

export function getDbEnv(source: NodeJS.ProcessEnv = process.env): DbEnv {
  return parse(dbEnvSchema, source, "database");
}

export function getAuthEnv(source: NodeJS.ProcessEnv = process.env): AuthEnv {
  return parse(authEnvSchema, source, "authentication");
}

/** Host part of a connection string, for safety checks. Never returns credentials. */
export function databaseHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function isLocalDatabase(url: string): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(databaseHost(url));
}

/**
 * True only on the public demo deployment (DEMO_MODE=true): shows a banner and sign-in codes on screen. Defence in
 * depth: a staging or production installation (APP_ENV, or an unlabelled NODE_ENV=production server without DEMO_MODE)
 * is never a demo, even if DEMO_MODE=true leaks into its environment. That misconfiguration also fails startup and
 * /api/health (see assertStartupEnv).
 */
export function isDemoMode(source: Record<string, string | undefined> = process.env): boolean {
  if (source.DEMO_MODE !== "true") return false;
  const appEnv = resolveAppEnv(source);
  return appEnv === "demo" || appEnv === "development" || appEnv === "test";
}

/**
 * Everything the running server needs, checked in one go. Returns variable names and reasons only, never values.
 * Called once at server start (src/instrumentation.ts) so a wrong installation stops with a clear list instead of
 * failing at the first sign-in.
 */
export function startupEnvProblems(source: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  for (const [label, schema] of [["database", dbEnvSchema], ["authentication", authEnvSchema]] as const) {
    const parsed = schema.safeParse(source);
    if (!parsed.success) for (const issue of parsed.error.issues) problems.push(`${label}: ${issue.path.join(".") || "env"}: ${issue.message}`);
  }
  return problems;
}

export function assertStartupEnv(source: NodeJS.ProcessEnv = process.env): void {
  const problems = startupEnvProblems(source);
  if (problems.length) throw new Error(`Nexora cannot start: the environment is not valid for APP_ENV=${resolveAppEnv(source)}.\n${problems.map((p) => `- ${p}`).join("\n")}\nSee docs/environments.md.`);
}
