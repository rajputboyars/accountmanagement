/**
 * Compares the migrations applied to the database with the ones a build ships (kept out of the route file: Next.js
 * allows only HTTP handlers to be exported from a route). Drizzle records each migration's journal timestamp as
 * `created_at`, so the newest one identifies the exact migration, not just how many there are.
 */
export type MigrationVerdict = "current" | "pending" | "ahead" | "unknown";

export function migrationVerdict(applied: { count: number; latest: number | null }, expected: { count: number; latest: number }): MigrationVerdict {
  if (applied.latest === null || !Number.isFinite(applied.latest) || applied.count <= 0) return "unknown";
  if (applied.count === expected.count && applied.latest === expected.latest) return "current";
  if (applied.latest > expected.latest || applied.count > expected.count) return "ahead";
  if (applied.latest < expected.latest || applied.count < expected.count) return "pending";
  return "unknown";
}
