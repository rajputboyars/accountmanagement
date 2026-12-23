import { z } from "zod";

/**
 * Environment validation. Each group is validated on first use (not at import), so pages that
 * never touch the database or auth still build and render. Values are never logged.
 */

const nodeEnv = z.enum(["development", "test", "production"]).default("development");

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
  })
  .superRefine((env, ctx) => {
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

/** True only on the public demo deployment (DEMO_MODE=true): shows a banner and sign-in codes on screen. */
export function isDemoMode(source: Record<string, string | undefined> = process.env): boolean {
  return source.DEMO_MODE === "true";
}
