import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

// Load .env with Node's built-in loader (no dotenv dependency). Real values never live in the repo.
if (existsSync(".env")) process.loadEnvFile(".env");

// Migrations run only as the schema owner role, from DATABASE_MIGRATION_URL. There is deliberately no
// fallback to DATABASE_URL or APP_DATABASE_URL: an unset value makes drizzle-kit fail instead of
// running DDL on whatever other connection happens to be configured.
const url = process.env.DATABASE_MIGRATION_URL ?? "";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/modules/*/schema.ts",
  out: "./db/migrations",
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
