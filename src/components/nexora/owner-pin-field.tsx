"use client";

import { useEffect, useState } from "react";
import { ownerPinRequiredAction } from "@/app/(app)/owner-pin-status";
import { Field } from "@/components/catalog/form-bits";
import { useT } from "@/components/nexora/language-provider";
import { Input } from "@/components/ui/input";

/**
 * The owner PIN box for irreversible actions (cancel a bill, reverse a payment, reopen a day, change staff).
 * It appears only when a PIN has been set, so a shop that has not set one sees nothing extra. The server checks the
 * PIN on every such action whether or not this box is on screen.
 */
/** `reveal={false}` keeps the box hidden for now (a row of small buttons asks for the PIN only after the first try). */
export function OwnerPinField({ name = "ownerPin", label, error, reveal = true }: { name?: string; label?: string; error?: string; reveal?: boolean }) {
  const t = useT();
  const [required, setRequired] = useState(false);
  useEffect(() => {
    let alive = true;
    ownerPinRequiredAction().then((value) => alive && setRequired(value)).catch(() => undefined);
    return () => {
      alive = false;
    };
    // Asked again when the box is revealed: a PIN set on this same page (without a reload) must still be requested.
  }, [reveal]);
  if (!required || !reveal) return null;
  return (
    <Field label={label ?? t("pin.ownerPin")} hint={t("pin.ownerPinHint")} error={error}>
      <Input name={name} type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,6}" maxLength={6} className="h-11 max-w-40 tracking-widest" />
    </Field>
  );
}
