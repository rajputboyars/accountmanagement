import { afterEach, describe, expect, it, vi } from "vitest";
import { Msg91OtpSender } from "@/modules/identity/otp-provider";

// Provider failures must not leak the auth key, template, code or provider text to logs or callers.
const config = { authKey: "AUTHKEY-synthetic-0000000000", templateId: "TEMPLATE-synthetic", otpVariable: "otp" };
afterEach(() => vi.restoreAllMocks());

describe("MSG91 failure handling", () => {
  it("logs only the status and masked phone, and throws a generic message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fail = (async () => new Response(JSON.stringify({ type: "error", message: "invalid authkey AUTHKEY-synthetic-0000000000" }), { status: 401 })) as unknown as typeof fetch;
    const error = await new Msg91OtpSender(config, fail).send({ phone: "9876543210", code: "482913" }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const text = `${(error as Error).message} ${spy.mock.calls.flat().join(" ")}`;
    for (const secret of ["AUTHKEY", "TEMPLATE", "482913", "invalid authkey", "9876543210"]) expect(text).not.toContain(secret);
  });

  it("turns a network failure or timeout into a generic, retryable message", async () => {
    const down = (async () => { throw new Error("connect ECONNREFUSED 1.2.3.4:443 authkey=AUTHKEY-synthetic-0000000000"); }) as unknown as typeof fetch;
    const error = await new Msg91OtpSender(config, down).send({ phone: "9876543210", code: "482913" }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/could not be reached/);
    expect((error as Error).message).not.toContain("AUTHKEY");
  });
});
