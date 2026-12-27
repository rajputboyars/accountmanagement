/**
 * Structured application logging: one JSON line per event on stdout/stderr, collected by the host (Docker, journald, any
 * shipper). Secrets and customer data never reach a log line: values under sensitive keys are replaced, phone numbers are
 * masked, free text is cut short, and only primitives are kept. Logging can never fail a request.
 *
 *   log.info("backup_checked", { ageHours: 3 })     log.error("otp_delivery_failed", { phone, provider })
 */
type Level = "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const SENSITIVE_KEY = /pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|auth[-_]?key|pepper|otp|(^|[-_])(code|pin)$|(sign[-_]?in|verification|auth|access|security)[-_]?code|signature|credential|database[-_]?url|connection|dsn|session/i;
const PHONE_KEY = /phone|mobile|msisdn|whatsapp/i;
const MAX_TEXT = 200;

export function maskPhoneValue(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length < 6 ? "***" : `${"*".repeat(Math.max(digits.length - 4, 0))}${digits.slice(-4)}`;
}

/** Connection strings and bearer values that slipped into free text are cut out. */
export function scrubText(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"']+/gi, "[url]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .slice(0, MAX_TEXT);
}

export function redactFields(fields: Fields): Fields {
  const out: Fields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (SENSITIVE_KEY.test(key)) out[key] = "[redacted]";
    else if (PHONE_KEY.test(key)) out[key] = typeof value === "string" ? maskPhoneValue(value) : "[redacted]";
    else if (typeof value === "string") out[key] = scrubText(value);
    else if (typeof value === "number" || typeof value === "boolean" || value === null) out[key] = value;
    else out[key] = "[object]"; // nested values could hold anything: log the flat fields you need
  }
  return out;
}

function emit(level: Level, event: string, fields: Fields = {}) {
  try {
    const line = JSON.stringify({ level, event, at: new Date().toISOString(), build: (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.APP_VERSION ?? "dev").slice(0, 12), ...redactFields(fields) });
    (level === "error" ? console.error : level === "warn" ? console.warn : console.info)(line);
  } catch {
    // never let the logger itself fail a request
  }
}

export const log = {
  info: (event: string, fields?: Fields) => emit("info", event, fields),
  warn: (event: string, fields?: Fields) => emit("warn", event, fields),
  error: (event: string, fields?: Fields) => emit("error", event, fields),
};
