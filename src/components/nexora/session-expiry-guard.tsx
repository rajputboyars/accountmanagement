"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";

export const SESSION_ENDED_EVENT = "nexora:session-ended";

/** After a failed submission: asks the server whether the sign-in is gone. If it is, shows the session-ended notice. */
export async function reportIfSessionEnded(): Promise<boolean> {
  try {
    const response = await fetch("/api/session", { cache: "no-store", credentials: "same-origin" });
    const body = (await response.json()) as { active?: boolean };
    if (body.active === false) {
      window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
      return true;
    }
  } catch {
    // The probe itself could not reach the server, so the caller shows its normal "could not reach" message.
  }
  return false;
}

const REDIRECT_AFTER_MS = 6000;

/**
 * Watches the session's fixed end time. When it passes (or a failed submission finds the session gone) it explains
 * what happened and sends the visitor to sign in, instead of leaving a form that fails with a vague network message.
 */
export function SessionExpiryGuard({ expiresAt, title, body, action }: { expiresAt: number; title: string; body: string; action: string }) {
  const [ended, setEnded] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const check = () => {
      if (Date.now() >= expiresAt) setEnded(true);
    };
    check();
    const timer = window.setInterval(check, 10_000);
    const onEnded = () => setEnded(true);
    window.addEventListener(SESSION_ENDED_EVENT, onEnded);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(SESSION_ENDED_EVENT, onEnded);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [expiresAt]);

  useEffect(() => {
    if (!ended) return;
    const timer = window.setTimeout(() => router.replace("/login"), REDIRECT_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [ended, router]);

  if (!ended) return null;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-foreground/40 p-4" role="alertdialog" aria-modal="true" aria-labelledby="session-ended-title" aria-describedby="session-ended-body">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border bg-card p-6 shadow-xl">
        <h2 id="session-ended-title" className="text-lg font-semibold text-foreground">{title}</h2>
        <p id="session-ended-body" className="text-sm text-muted-foreground">{body}</p>
        <Button size="touch" onClick={() => router.replace("/login")}>
          <LogIn aria-hidden="true" />
          {action}
        </Button>
      </div>
    </div>
  );
}
