"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { useT } from "@/components/nexora/language-provider";
import { OwnerPinField } from "@/components/nexora/owner-pin-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addStaffAction, revokeOtherSessionsAction, revokeSessionAction, revokeStaffAccessAction, setPinAction, setStaffActiveAction, updateStaffRoleAction, type FormState } from "./actions";

const fieldClass = "flex flex-col gap-2 text-sm font-medium text-foreground";

function Submit({ children, variant = "default" }: { children: React.ReactNode; variant?: "default" | "outline" }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="touch" variant={variant} disabled={pending}>
      {pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
      {children}
    </Button>
  );
}

function FormMessage({ state }: { state: FormState }) {
  if (state.error) {
    return (
      <p role="alert" className="flex gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {state.error}
      </p>
    );
  }
  if (state.message) {
    return (
      <p role="status" className="flex gap-2 rounded-xl bg-success-soft px-4 py-3 text-sm text-success">
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {state.message}
      </p>
    );
  }
  return null;
}

export function AddStaffForm() {
  const t = useT();
  const [state, action] = useActionState(addStaffAction, {});
  return (
    <form key={state.nonce} action={action} className="grid gap-4 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto] sm:items-end">
      <label className={fieldClass}>
        {t("common.name")}
        <Input name="name" required maxLength={80} autoComplete="off" className="h-11" />
      </label>
      <label className={fieldClass}>
        {t("settings.mobileNumber")}
        <Input name="phone" required type="tel" inputMode="numeric" maxLength={10} className="h-11" />
      </label>
      <label className={fieldClass}>
        {t("settings.role")}
        <select name="role" defaultValue="cashier" className="h-11 rounded-lg border border-input bg-background px-3 text-sm text-foreground">
          <option value="cashier">{t("role.cashier")}</option>
          <option value="inventory">{t("settings.roleInventoryStaff")}</option>
          <option value="manager">{t("role.manager")}</option>
        </select>
      </label>
      <Submit>{t("settings.addPersonButton")}</Submit>
      <div className="sm:col-span-4 empty:hidden">
        <OwnerPinField />
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function StaffActiveToggle({ userId, active, name }: { userId: string; active: boolean; name: string }) {
  const t = useT();
  const [state, action] = useActionState(setStaffActiveAction, {});
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <OwnerPinField reveal={Boolean(state.error)} />
      <Submit variant="outline">{t(active ? "settings.deactivate" : "settings.reactivate")}<span className="sr-only"> {name}</span></Submit>
      {state.error ? (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

export function StaffRoleForm({ userId, currentRole, name }: { userId: string; currentRole: string; name: string }) {
  const t = useT();
  const [state, action] = useActionState(updateStaffRoleAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="userId" value={userId} />
      <div className="flex items-center gap-1.5">
        <select
          name="role"
          defaultValue={currentRole}
          aria-label={t("settings.changeRoleFor", { name })}
          className="h-9 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground"
        >
          <option value="cashier">{t("role.cashier")}</option>
          <option value="inventory">{t("role.inventory")}</option>
          <option value="manager">{t("role.manager")}</option>
        </select>
        <Submit variant="outline">{t("settings.change")}<span className="sr-only"> {t("settings.roleFor", { name })}</span></Submit>
      </div>
      <OwnerPinField reveal={Boolean(state.error)} />
      {state.error ? <span role="alert" className="text-xs text-danger">{state.error}</span> : null}
      {state.message ? <span role="status" className="text-xs text-success">{state.message}</span> : null}
    </form>
  );
}

export function RevokeAccessButton({ userId, name }: { userId: string; name: string }) {
  const t = useT();
  const [state, action] = useActionState(revokeStaffAccessAction, {});
  return (
    <form action={action} className="inline-flex flex-col items-end gap-1">
      <input type="hidden" name="userId" value={userId} />
      <Submit variant="outline">{t("settings.signOutPerson")}<span className="sr-only"> {name}</span></Submit>
      {state.error ? <span role="alert" className="text-xs text-danger">{state.error}</span> : null}
      {state.message ? <span role="status" className="text-xs text-success">{state.message}</span> : null}
    </form>
  );
}

export function PinForm({ pinSet }: { pinSet: boolean }) {
  const t = useT();
  const [state, action] = useActionState(setPinAction, {});
  return (
    <form key={state.nonce} action={action} className={pinSet ? "grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" : "grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"}>
      {pinSet ? (
        <label className={fieldClass}>
          {t("settings.currentPin")}
          <Input name="currentPin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} className="h-11 tracking-widest" />
        </label>
      ) : null}
      <label className={fieldClass}>
        {t(pinSet ? "settings.newPin" : "settings.pinField")}
        <Input name="pin" type="password" inputMode="numeric" autoComplete="new-password" minLength={4} maxLength={6} required className="h-11 tracking-widest" />
      </label>
      <label className={fieldClass}>
        {t("settings.typeAgain")}
        <Input name="confirmPin" type="password" inputMode="numeric" autoComplete="new-password" minLength={4} maxLength={6} required className="h-11 tracking-widest" />
      </label>
      <Submit>{t(pinSet ? "settings.changePin" : "settings.setPin")}</Submit>
      <div className="sm:col-span-4 flex flex-col gap-2">
        {pinSet ? <p className="text-xs text-muted-foreground">{t("settings.currentPinHelp")}</p> : null}
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export type SessionRow = { id: string; current: boolean; signedInAt: string; expiresAt: string };

/** My live sign-ins. The one in use is marked and cannot be ended here; the others end at once, server-side. */
export function SessionList({ sessions }: { sessions: SessionRow[] }) {
  const t = useT();
  const [state, action] = useActionState(revokeSessionAction, {});
  const [bulkState, bulkAction] = useActionState(revokeOtherSessionsAction, {});
  const others = sessions.filter((row) => !row.current);
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
        {sessions.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5 text-sm">
              <span className="font-medium text-foreground">
                {t("sessions.signedInAt", { when: row.signedInAt })}
                {row.current ? <Badge variant="success" className="ml-2 align-middle">{t("sessions.thisOne")}</Badge> : null}
              </span>
              <span className="text-muted-foreground">{t("sessions.until", { when: row.expiresAt })}</span>
            </div>
            {row.current ? null : (
              <form action={action}>
                <input type="hidden" name="sessionId" value={row.id} />
                <Submit variant="outline">{t("sessions.end")}</Submit>
              </form>
            )}
          </li>
        ))}
      </ul>
      {others.length === 0 ? <p className="text-sm text-muted-foreground">{t("sessions.noOthers")}</p> : (
        <form action={bulkAction}>
          <Submit variant="outline">{t("sessions.endOthers")}</Submit>
        </form>
      )}
      <FormMessage state={state.error || state.message ? state : bulkState} />
    </div>
  );
}
