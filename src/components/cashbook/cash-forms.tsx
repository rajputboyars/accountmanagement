"use client";

import { useActionState, useState } from "react";
import { closeDayAction, reconcileCashAction, recordCashMovementAction, recordExpenseAction, reopenDayAction, submitDrawerCountAction, voidExpenseAction, type CashFormState } from "@/app/(app)/cashbook/actions";
import { BankAccountSelect, type BankChoice } from "@/components/bank/bank-choice";
import { Field, FormAlert, FormSelect, selectClass, SubmitButton } from "@/components/catalog/form-bits";
import { useT } from "@/components/nexora/language-provider";
import { OwnerPinField } from "@/components/nexora/owner-pin-field";
import { Money } from "@/components/nexora/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DIFFERENCE_REASONS, drawerResult, EXPENSE_CATEGORIES } from "@/shared/cashbook";
import { expenseLabel } from "@/shared/i18n/expense-labels";
import { parseRupeesToPaise } from "@/shared/money";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `${Date.now()}${Math.random().toString(36).slice(2)}`);

/** A form that gets a fresh idempotency key and clears itself after each successful save. */
function useKeyedAction(action: (previous: CashFormState, formData: FormData) => Promise<CashFormState>) {
  const [idempotencyKey, setIdempotencyKey] = useState(newKey);
  const [state, formAction] = useActionState<CashFormState, FormData>(async (previous, formData) => {
    const result = await action(previous, formData);
    if (result.ok) setIdempotencyKey(newKey());
    return result;
  }, {});
  return { idempotencyKey, state, formAction };
}

export function ExpenseForm({ date, bankAccounts = [] }: { date: string; bankAccounts?: BankChoice[] }) {
  const t = useT();
  const [method, setMethod] = useState("cash");
  const { idempotencyKey, state, formAction } = useKeyedAction(recordExpenseAction);
  const values = state.ok ? {} : (state.values ?? {});
  const errors = state.fieldErrors ?? {};
  return (
    <form key={idempotencyKey} action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="businessDate" value={date} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2">
        <Field label={t("common.category")} error={errors.category}>
          <FormSelect name="category" defaultValue={values.category ?? "tea"}>
            {EXPENSE_CATEGORIES.map((category) => (
              <option key={category.key} value={category.key}>
                {expenseLabel(t, category)}
              </option>
            ))}
          </FormSelect>
        </Field>
        <Field label={t("common.amountRupees")} error={errors.amount}>
          <Input name="amount" defaultValue={values.amount} inputMode="decimal" placeholder={t("cashbook.amountExample")} className="h-11 tabular-nums" />
        </Field>
        <Field label={t("cashbook.paidBy")} error={errors.method}>
          <select name="method" value={method} onChange={(event) => setMethod(event.target.value)} className={selectClass}>
            <option value="cash">{t("cashbook.cashFromDrawer")}</option>
            <option value="upi">{t("common.upi")}</option>
            <option value="bank">{t("common.bank")}</option>
          </select>
        </Field>
        <Field label={<span>{t("cashbook.reference")} <span className="font-normal text-muted-foreground">{t("common.optional")}</span></span>} error={errors.reference}>
          <Input name="reference" defaultValue={values.reference} maxLength={40} className="h-11" />
        </Field>
      </div>
      {method === "bank" && bankAccounts.length > 1 ? <BankAccountSelect accounts={bankAccounts} error={errors.bankAccountId} /> : null}
      <Field label={<span>{t("cashbook.note")} <span className="font-normal text-muted-foreground">{t("cashbook.neededForOther")}</span></span>} error={errors.note}>
        <Input name="note" defaultValue={values.note} maxLength={200} placeholder={t("cashbook.noteExample")} className="h-11" />
      </Field>
      <FormAlert error={state.fieldErrors ? undefined : state.error} message={state.message} />
      <div>
        <SubmitButton variant="outline">{t("cashbook.addExpenseButton")}</SubmitButton>
      </div>
    </form>
  );
}

export function CashMovementForm({ date, bankAccounts = [] }: { date: string; bankAccounts?: BankChoice[] }) {
  const t = useT();
  const [kind, setKind] = useState("bank_deposit");
  const { idempotencyKey, state, formAction } = useKeyedAction(recordCashMovementAction);
  const values = state.ok ? {} : (state.values ?? {});
  const errors = state.fieldErrors ?? {};
  return (
    <form key={idempotencyKey} action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="businessDate" value={date} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2">
        <Field label={t("cashbook.whatHappened")} error={errors.kind}>
          <select name="kind" value={kind} onChange={(event) => setKind(event.target.value)} className={selectClass}>
            <option value="bank_deposit">{t("cashbook.movement.bankDeposit")}</option>
            <option value="bank_withdrawal">{t("cashbook.movement.bankWithdrawal")}</option>
            <option value="withdrawal">{t("cashbook.movement.withdrawal")}</option>
            <option value="float_added">{t("cashbook.line.added")}</option>
          </select>
        </Field>
        <Field label={t("common.amountRupees")} error={errors.amount}>
          <Input name="amount" defaultValue={values.amount} inputMode="decimal" className="h-11 tabular-nums" />
        </Field>
      </div>
      {(kind === "bank_deposit" || kind === "bank_withdrawal") && bankAccounts.length > 1 ? <BankAccountSelect accounts={bankAccounts} error={errors.bankAccountId} /> : null}
      <Field label={<span>{t("cashbook.note")} <span className="font-normal text-muted-foreground">{t("common.optional")}</span></span>} error={errors.note}>
        <Input name="note" defaultValue={values.note} maxLength={200} className="h-11" />
      </Field>
      <FormAlert error={state.fieldErrors ? undefined : state.error} message={state.message} />
      <div>
        <SubmitButton variant="outline">{t("cashbook.record")}</SubmitButton>
      </div>
    </form>
  );
}

export function VoidExpense({ expenseId }: { expenseId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<CashFormState, FormData>(voidExpenseAction, {});
  if (!open) {
    return (
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t("cashbook.void")}
      </Button>
    );
  }
  return (
    <form action={action} className="flex w-full flex-wrap items-end gap-2">
      <input type="hidden" name="expenseId" value={expenseId} />
      <Field label={t("cashbook.whyVoid")} error={state.error} className="flex-1">
        <Input name="reason" maxLength={200} className="h-11" />
      </Field>
      <SubmitButton variant="destructive">{t("cashbook.void")}</SubmitButton>
      <Button type="button" variant="ghost" size="touch" onClick={() => setOpen(false)}>
        {t("common.keep")}
      </Button>
    </form>
  );
}

const LABEL = { matches: "cashbook.drawerMatches", short: "cashbook.cashShort", extra: "cashbook.cashExtra" } as const;

/** Owner's day-end count. The difference shown here is only a preview; the server works it out again. */
export function CloseDayForm({ date, expectedPaise }: { date: string; expectedPaise: number }) {
  const t = useT();
  const [state, action] = useActionState<CashFormState, FormData>(closeDayAction, {});
  const [counted, setCounted] = useState(state.values?.counted ?? "");
  const [confirming, setConfirming] = useState(false);
  const countedPaise = parseRupeesToPaise(counted);
  const result = countedPaise === null ? null : drawerResult(expectedPaise, countedPaise);
  const errors = state.fieldErrors ?? {};
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="businessDate" value={date} />
      <Field help="closingCash" label={t("cashbook.countedField")} error={counted.trim() !== "" && countedPaise === null ? t("server.cashEnterCounted") : errors.counted}>
        <Input name="counted" value={counted} onChange={(event) => setCounted(event.target.value)} aria-invalid={counted.trim() !== "" && countedPaise === null ? true : undefined} inputMode="decimal" placeholder={t("cashbook.countedExample")} className="h-12 text-lg tabular-nums" />
      </Field>
      {result ? (
        <p className={`rounded-xl px-4 py-3 text-sm font-semibold ${result.label === "matches" ? "bg-success-soft text-success" : "bg-amber-soft text-amber-ink"}`}>
          {t(LABEL[result.label])}
          {result.differencePaise !== 0 ? (
            <>
              {" "}
              {result.differencePaise < 0 ? "−" : "+"}
              <Money paise={Math.abs(result.differencePaise)} withPaise />
            </>
          ) : null}
        </p>
      ) : null}
      {result && result.differencePaise !== 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2">
          <Field help="cashDifference" label={t("cashbook.differenceReason")} error={errors.reasonKey}>
            <FormSelect name="reasonKey" defaultValue={state.values?.reasonKey ?? ""}>
              <option value="" disabled>
                {t("common.choose")}
              </option>
              {DIFFERENCE_REASONS.map((reason) => (
                <option key={reason.key} value={reason.key}>
                  {t(`cashbook.reason.${reason.key}`)}
                </option>
              ))}
            </FormSelect>
          </Field>
          <Field label={<span>{t("cashbook.note")} <span className="font-normal text-muted-foreground">{t("cashbook.neededForOther")}</span></span>} error={errors.reasonNote}>
            <Input name="reasonNote" defaultValue={state.values?.reasonNote} maxLength={200} className="h-11" />
          </Field>
        </div>
      ) : null}
      <FormAlert error={state.fieldErrors ? undefined : state.error} message={state.message} />
      {confirming ? (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/50 p-3">
          <p className="text-sm text-foreground">{t("cashbook.closeConfirm")}</p>
          <div className="flex flex-wrap gap-2">
            <SubmitButton>{t("cashbook.closeYes")}</SubmitButton>
            <Button type="button" variant="ghost" size="touch" onClick={() => setConfirming(false)}>
              {t("cashbook.notYet")}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" size="touch" className="self-start" disabled={!result} onClick={() => setConfirming(true)}>
          {t("cashbook.closeDay")}
        </Button>
      )}
    </form>
  );
}

export function ReopenDayForm({ date }: { date: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<CashFormState, FormData>(reopenDayAction, {});
  if (!open) {
    return (
      <Button type="button" variant="outline" size="touch" className="self-start" onClick={() => setOpen(true)}>
        {t("cashbook.reopenDay")}
      </Button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="businessDate" value={date} />
      <Field label={t("cashbook.whyReopen")} error={state.error}>
        <Input name="reason" maxLength={200} className="h-11" />
      </Field>
      <OwnerPinField />
      <div className="flex flex-wrap gap-2">
        <SubmitButton variant="outline">{t("cashbook.reopen")}</SubmitButton>
        <Button type="button" variant="ghost" size="touch" onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

/** Anyone who counts the drawer (a cashier, a manager) sends the amount; the person who closes the day sees it. */
export function DrawerCountForm({ date }: { date: string }) {
  const t = useT();
  const { idempotencyKey, state, formAction } = useKeyedAction(submitDrawerCountAction);
  const errors = state.fieldErrors ?? {};
  return (
    <form key={idempotencyKey} action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="businessDate" value={date} />
      <Field label={t("cashbook.countedField")} error={errors.counted}>
        <Input name="counted" defaultValue={state.ok ? "" : state.values?.counted} inputMode="decimal" placeholder={t("cashbook.countedExample")} className="h-11 tabular-nums" />
      </Field>
      <Field label={<span>{t("cashbook.note")} <span className="font-normal text-muted-foreground">{t("common.optional")}</span></span>} error={errors.note}>
        <Input name="note" defaultValue={state.ok ? "" : state.values?.note} maxLength={200} className="h-11" />
      </Field>
      <FormAlert error={state.fieldErrors ? undefined : state.error} message={state.message} />
      <div>
        <SubmitButton variant="outline">{t("cashbook.sendCount")}</SubmitButton>
      </div>
    </form>
  );
}

/** The owner confirms what the drawer really holds when the books and the cashbook did not agree from before. */
export function ReconcileCashForm() {
  const t = useT();
  const { idempotencyKey, state, formAction } = useKeyedAction(reconcileCashAction);
  const errors = state.fieldErrors ?? {};
  return (
    <form key={idempotencyKey} action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("cashbook.countedField")} error={errors.counted}>
          <Input name="counted" defaultValue={state.values?.counted} inputMode="decimal" placeholder={t("cashbook.countedExample")} className="h-11 tabular-nums" />
        </Field>
        <Field label={t("common.reason")} error={errors.reason}>
          <Input name="reason" defaultValue={state.values?.reason} maxLength={200} className="h-11" />
        </Field>
      </div>
      <FormAlert error={state.fieldErrors ? undefined : state.error} message={state.message} />
      <div>
        <SubmitButton>{t("cashbook.confirmCash")}</SubmitButton>
      </div>
    </form>
  );
}
