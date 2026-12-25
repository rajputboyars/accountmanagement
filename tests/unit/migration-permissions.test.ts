import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultPermissionRows } from "../../db/seed/permissions";

// Least privilege: no migration may switch an existing permission ON, and day closing stays owner-only by default.
describe("permission migrations never widen existing access", () => {
  it("no migration updates role_permissions to allowed = true", () => {
    const offenders = readdirSync("db/migrations")
      .filter((file) => file.endsWith(".sql"))
      .filter((file) => /UPDATE\s+"?role_permissions"?\s+SET\s+"?allowed"?\s*=\s*true/i.test(readFileSync(`db/migrations/${file}`, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("day.close defaults to the owner only", () => {
    const rows = defaultPermissionRows().filter((row) => row.permission === "day.close");
    expect(rows.filter((row) => row.allowed).map((row) => row.role)).toEqual(["owner"]);
  });
});
