import { describe, expect, it } from "vitest";
import { migrationVerdict } from "@/server/migration-health";

const shipped = { count: 35, latest: 1_790_000_000_000 };

describe("migration verdict for /api/health", () => {
  it("is current only when the applied list matches what the build ships", () => {
    expect(migrationVerdict({ count: 35, latest: 1_790_000_000_000 }, shipped)).toBe("current");
  });
  it("is pending when the database lacks a shipped migration", () => {
    expect(migrationVerdict({ count: 34, latest: 1_780_000_000_000 }, shipped)).toBe("pending");
    expect(migrationVerdict({ count: 35, latest: 1_780_000_000_000 }, shipped)).toBe("pending");
  });
  it("is ahead when the database has migrations this build does not know", () => {
    expect(migrationVerdict({ count: 36, latest: 1_800_000_000_000 }, shipped)).toBe("ahead");
    expect(migrationVerdict({ count: 36, latest: 1_790_000_000_000 }, shipped)).toBe("ahead");
  });
  it("is never healthy when the state is missing or unreadable", () => {
    for (const applied of [{ count: 0, latest: null }, { count: 5, latest: null }, { count: 0, latest: 1 }, { count: 35, latest: Number.NaN }]) {
      expect(migrationVerdict(applied, shipped)).toBe("unknown");
    }
  });
});
