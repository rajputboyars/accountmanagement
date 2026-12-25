"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { redirect, unstable_rethrow } from "next/navigation";
import { requestSignInCode, SignInError, signInWithCode, signOut, startDemoSession, type SignInFailure } from "@/modules/identity";
import { isDemoMode } from "@/server/env";
import { toActionError } from "@/server/action-result";
import { clientIpFrom, trustedProxyHops } from "@/server/client-ip";
import { clearSessionCookie, homePathForRole, readSessionToken, setSessionCookie } from "@/server/auth";

export type LoginState = {
  step: "phone" | "code";
  phone: string;
  /** Epoch ms when "Send again" becomes available. */
  resendAt?: number;
  notice?: string;
  error?: string;
  reason?: SignInFailure | "rate_limited" | "validation" | "unavailable";
};

export type DemoState = { error?: string };

const digits = (value: FormDataEntryValue | null) => String(value ?? "").replace(/\D/g, "");

export async function loginAction(previous: LoginState, formData: FormData): Promise<LoginState> {
  // The public demo has one way in (exploreDemoAction). Phone and code sign-in is off there: it would let a visitor pick which
  // sample user to become, and no SMS is ever sent.
  if (isDemoMode()) return { ...previous, error: "Sign-in by code is switched off in the demo. Use Explore the demo.", reason: "unavailable" };
  const intent = formData.get("intent");
  const phone = digits(formData.get("phone")).slice(-10) || previous.phone;

  if (intent === "change-number") return { step: "phone", phone };

  if (intent === "request") {
    try {
      // Counted from the right of x-forwarded-for (a client can forge the left side); hashed before use. See src/server/client-ip.ts.
      const requestHeaders = await headers();
      const forwarded = clientIpFrom(requestHeaders.get("x-forwarded-for"), requestHeaders.get("x-real-ip"), trustedProxyHops());
      const { resendAfterSeconds, demoCode } = await requestSignInCode({ phone, ip: forwarded }, { defer: (task) => after(task) });
      return {
        step: "code",
        phone,
        resendAt: Date.now() + resendAfterSeconds * 1000,
        notice: demoCode
          ? `Demo: your code is ${demoCode}. (A real shop gets it by SMS.)`
          : "If this number belongs to a staff account, we've sent a 6-digit code. It works for 5 minutes.",
      };
    } catch (error) {
      unstable_rethrow(error);
      const failure = await toActionError(error);
      const retryAfter = Number(failure.details?.retryAfterSeconds ?? 0);
      return {
        ...previous,
        phone,
        error: failure.error,
        reason: failure.code === "RATE_LIMITED" ? "rate_limited" : failure.code === "CONFIGURATION" ? "unavailable" : "validation",
        resendAt: retryAfter ? Date.now() + retryAfter * 1000 : previous.resendAt,
      };
    }
  }

  if (intent === "verify") {
    let destination: string;
    try {
      const result = await signInWithCode({ phone, code: digits(formData.get("code")) });
      // Never reuse a pre-existing session: revoke whatever cookie came in, then set the new token.
      await signOut(await readSessionToken());
      await setSessionCookie(result.token, result.expiresAt);
      destination = homePathForRole(result.user.role);
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof SignInError) return { ...previous, step: "code", phone, error: error.message, reason: error.reason, notice: undefined };
      return { ...previous, step: "code", phone, error: (await toActionError(error)).error, reason: "validation", notice: undefined };
    }
    redirect(destination);
  }

  return previous;
}

/** Public demo only. Takes nothing from the browser: the server picks the one synthetic demo identity. */
export async function exploreDemoAction(_previous: DemoState, _formData: FormData): Promise<DemoState> {
  void _formData;
  try {
    const requestHeaders = await headers();
    const forwarded = clientIpFrom(requestHeaders.get("x-forwarded-for"), requestHeaders.get("x-real-ip"), trustedProxyHops());
    const result = await startDemoSession({ ip: forwarded });
    await signOut(await readSessionToken());
    await setSessionCookie(result.token, result.expiresAt);
  } catch (error) {
    unstable_rethrow(error);
    return { error: (await toActionError(error)).error };
  }
  redirect(homePathForRole("owner"));
}

export async function signOutAction(): Promise<void> {
  await signOut(await readSessionToken());
  await clearSessionCookie();
  redirect("/login");
}
