/**
 * Receives Content Security Policy violation reports from browsers (the policy is report-only for now). No session
 * is needed: browsers send these without cookies. It accepts at most 8 KB, keeps only a few non-personal fields
 * (which rule, which kind of resource, the page PATH without its query) and writes one JSON line. It always answers
 * 204, never echoes anything, and a malformed report is dropped silently.
 */
import { readBoundedText } from "@/server/bounded-body";

const MAX_BYTES = 8 * 1024;

/** One log line per distinct violation per process per 10 minutes: a page load reports every un-nonced script of the
 * static shell (one report per script the policy does not allow), and the same ones repeat on every visit, so unfiltered they would flood the logs. */
const seen = new Map<string, number>();
const DEDUPE_MS = 10 * 60 * 1000;
const MAX_KEYS = 500;
function firstTime(key: string): boolean {
  const now = Date.now();
  const last = seen.get(key);
  if (last !== undefined && now - last < DEDUPE_MS) return false;
  if (seen.size >= MAX_KEYS) seen.clear();
  seen.set(key, now);
  return true;
}

const clip = (value: unknown, length = 160): string | null => (typeof value === "string" ? value.slice(0, length) : null);
const pathOf = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).pathname.slice(0, 160);
  } catch {
    return null;
  }
};
const originOf = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  if (["inline", "eval", "data", "blob", "self"].includes(value)) return value;
  try {
    return new URL(value).origin.slice(0, 160);
  } catch {
    return null;
  }
};

export async function POST(request: Request) {
  try {
    const text = await readBoundedText(request, MAX_BYTES);
    if (text !== null) {
      const parsed = JSON.parse(text) as unknown;
      const first = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown> | undefined;
      const report = (first?.["csp-report"] ?? first?.body ?? first) as Record<string, unknown> | undefined;
      if (report && typeof report === "object") {
        const entry = {
          level: "warn",
          event: "csp_violation",
          at: new Date().toISOString(),
          directive: clip(report["effective-directive"] ?? report.effectiveDirective ?? report["violated-directive"] ?? report.violatedDirective, 60),
          blocked: originOf(report["blocked-uri"] ?? report.blockedURL ?? report.blockedUri),
          page: pathOf(report["document-uri"] ?? report.documentURL ?? report.documentUri),
          disposition: clip(report.disposition, 20),
        };
        if (firstTime(`${entry.directive}|${entry.blocked}|${entry.page}`)) console.warn(JSON.stringify(entry));
      }
    }
  } catch {
    // Dropped: a bad report is not worth a log line.
  }
  return new Response(null, { status: 204 });
}
