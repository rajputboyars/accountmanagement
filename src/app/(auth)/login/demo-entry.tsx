"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { CircleAlert, FlaskConical, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { exploreDemoAction, type DemoState } from "./actions";

function StartButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="touch" className="w-full" disabled={pending}>
      {pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <FlaskConical aria-hidden="true" />}
      Explore the demo
    </Button>
  );
}

/** The whole sign-in screen of the public demo: no phone number, no code, nothing to type. */
export function DemoEntry() {
  const [state, formAction] = useActionState<DemoState, FormData>(exploreDemoAction, {});
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">Try Nexora</h2>
        <p className="text-muted-foreground">
          A live demonstration of the shop software, with made-up sample data. Open it and look around: make bills, take payments, check stock and reports.
        </p>
      </div>
      <form action={formAction} className="flex flex-col gap-4">
        {state.error ? (
          <p role="alert" className="flex gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{state.error}</span>
          </p>
        ) : null}
        <StartButton />
      </form>
      <div className="rounded-xl border border-dashed border-amber/60 bg-amber-soft px-4 py-3 text-xs text-amber-ink">
        <p className="font-semibold">This is a demonstration, not a real shop.</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>Everything here is sample data. Please do not type real customer or business details.</li>
          <li>Everyone who opens the demo sees the same sample shop, and the data is reset from time to time.</li>
          <li>The demo does not send SMS. A real shop signs in with its own mobile number and a one-time code sent by SMS.</li>
          <li>Staff, approval PIN and Business Accounts settings are switched off here.</li>
        </ul>
      </div>
    </div>
  );
}
