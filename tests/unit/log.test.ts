import { afterEach, describe, expect, it, vi } from "vitest";
import { log, maskPhoneValue, redactFields, scrubText } from "@/server/log";

afterEach(() => vi.restoreAllMocks());

describe("structured log: secrets and customer data never reach a line", () => {
  it("redacts sensitive keys, masks phones and keeps only flat facts", () => {
    const out = redactFields({
      authorization: "Bearer abc.def", OTP_PEPPER: "x", cronSecret: "y", databaseUrl: "postgresql://u:p@h/db", otpCode: "123456", sessionToken: "t", apiKey: "k",
      phone: "+919876543210", customerMobile: "9876543210", status: 502, ok: true, nothing: null, undef: undefined, nested: { password: "p" },
    });
    expect(out).toEqual({
      authorization: "[redacted]", OTP_PEPPER: "[redacted]", cronSecret: "[redacted]", databaseUrl: "[redacted]", otpCode: "[redacted]", sessionToken: "[redacted]", apiKey: "[redacted]",
      phone: "********3210", customerMobile: "******3210", status: 502, ok: true, nothing: null, nested: "[object]",
    });
    expect(maskPhoneValue("12")).toBe("***");
  });

  it("cuts connection strings and bearer values out of free text, and shortens it", () => {
    expect(scrubText("failed for postgresql://nexora_app:s3cret@db:5432/nexora twice")).toBe("failed for [url] twice");
    expect(scrubText("sent Bearer abcDEF123.xyz now")).toBe("sent Bearer [redacted] now");
    expect(scrubText("x".repeat(500))).toHaveLength(200);
  });

  it("writes one JSON line per event with level, event, time and build, and never throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    log.error("otp_delivery_failed", { provider: "msg91", phone: "9876543210", token: "secret-value" });
    log.info("backup_checked", { ageHours: 3 });
    const line = JSON.parse(error.mock.calls[0]![0] as string) as Record<string, unknown>;
    expect(line).toMatchObject({ level: "error", event: "otp_delivery_failed", provider: "msg91", phone: "******3210", token: "[redacted]" });
    expect(typeof line.at).toBe("string");
    expect(JSON.stringify(line)).not.toContain("secret-value");
    expect(JSON.parse(info.mock.calls[0]![0] as string)).toMatchObject({ level: "info", event: "backup_checked", ageHours: 3 });
    error.mockImplementation(() => { throw new Error("stdout closed"); });
    expect(() => log.error("x")).not.toThrow();
  });
});

describe("redaction keeps diagnostic fields that only look sensitive", () => {
  it("keeps pgCode, statusCode and mapping, but still redacts code, pin and sign-in or verification codes", () => {
    const out = redactFields({ pgCode: "57P01", statusCode: 500, mapping: "x", code: "123456", pin: "1234", signInCode: "1", verificationCode: "2", otpCode: "3", accessCode: "4" });
    expect(out).toMatchObject({ pgCode: "57P01", statusCode: 500, mapping: "x", code: "[redacted]", pin: "[redacted]", signInCode: "[redacted]", verificationCode: "[redacted]", otpCode: "[redacted]", accessCode: "[redacted]" });
  });
});
