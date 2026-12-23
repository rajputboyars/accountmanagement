import { afterEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/server/db";
import { databaseUser, getDbEnv, isOwnerLikeUser } from "@/server/env";

const app = "postgres://nexora_app:pw@db.example.com:5432/nexora";
const owner = "postgres://nexora_owner:pw@db.example.com:5432/nexora";

describe("runtime database connection fails closed", () => {
  it.each(["production", "development", "test"] as const)("%s: APP_DATABASE_URL is required and no owner connection is used instead", (NODE_ENV) => {
    expect(() => getDbEnv({ NODE_ENV })).toThrow(/APP_DATABASE_URL is not set/);
    expect(() => getDbEnv({ NODE_ENV, DATABASE_URL: owner })).toThrow(/APP_DATABASE_URL/);
    expect(() => getDbEnv({ NODE_ENV, DATABASE_URL_UNPOOLED: owner })).toThrow(/APP_DATABASE_URL/);
    expect(() => getDbEnv({ NODE_ENV, DATABASE_MIGRATION_URL: owner })).toThrow(/APP_DATABASE_URL/);
    expect(() => getDbEnv({ NODE_ENV, APP_DATABASE_URL: "" })).toThrow(/APP_DATABASE_URL/);
  });

  it("accepts the restricted application role and ignores DATABASE_URL", () => {
    const env = getDbEnv({ NODE_ENV: "production", APP_DATABASE_URL: app, DATABASE_URL: owner, DATABASE_MIGRATION_URL: owner });
    expect(env.APP_DATABASE_URL).toBe(app);
    expect(Object.keys(env)).not.toContain("DATABASE_URL");
  });

  it.each([
    ["neondb_owner"],
    ["nexora_owner"],
    ["postgres"],
    ["admin"],
    ["root"],
    ["app_owner"],
    ["NEXORA-OWNER"],
    ["superuser"],
  ])("rejects the owner-like runtime user %s", (user) => {
    const url = `postgres://${user}:pw@db.example.com/nexora`;
    expect(() => getDbEnv({ NODE_ENV: "production", APP_DATABASE_URL: url })).toThrow(/restricted application role/);
  });

  it("rejects a URL with no user, and a runtime role equal to the migration role", () => {
    expect(() => getDbEnv({ NODE_ENV: "production", APP_DATABASE_URL: "postgres://db.example.com/nexora" })).toThrow(/restricted application role/);
    expect(() => getDbEnv({ NODE_ENV: "production", APP_DATABASE_URL: app, DATABASE_MIGRATION_URL: "postgres://nexora_app:other@db.example.com/nexora" })).toThrow(/same role as the migration/);
    expect(() => getDbEnv({ NODE_ENV: "production", APP_DATABASE_URL: app, DATABASE_URL_UNPOOLED: "postgres://nexora_app:other@db.example.com/nexora" })).toThrow(/same role as the migration/);
  });

  it("classifies users by name only, decoding URL escapes", () => {
    expect(databaseUser("postgres://nexora_app:p%40ss@h/db")).toBe("nexora_app");
    expect(databaseUser("postgres://neondb%5Fowner:x@h/db")).toBe("neondb_owner");
    expect(isOwnerLikeUser("nexora_app")).toBe(false);
    expect(isOwnerLikeUser("nexora_app_readonly")).toBe(false);
    expect(isOwnerLikeUser("neondb_owner")).toBe(true);
  });
});

describe("getDb never opens a connection without APP_DATABASE_URL", () => {
  const saved = { ...process.env };
  afterEach(async () => {
    await closeDb();
    process.env = { ...saved };
  });

  it("throws, and does not fall back to DATABASE_URL, DATABASE_URL_UNPOOLED or DATABASE_MIGRATION_URL", () => {
    delete process.env.APP_DATABASE_URL;
    process.env.DATABASE_URL = owner;
    process.env.DATABASE_URL_UNPOOLED = owner;
    process.env.DATABASE_MIGRATION_URL = owner;
    expect(() => getDb()).toThrow(/APP_DATABASE_URL/);
  });

  it("throws for an owner role even when it is the only URL set", () => {
    process.env.APP_DATABASE_URL = owner;
    expect(() => getDb()).toThrow(/restricted application role/);
  });
});
