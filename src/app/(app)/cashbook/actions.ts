"use server";

import { getT, localizeServerMessage } from "@/server/i18n";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { closeDay, reconcileCash, recordCashMovement, recordExpense, reopenDay, submitDrawerCount, voidExpense } from "@/modules/cashbook";
import { toActionError } from "@/server/action-result";
import { requireSession } from "@/server/auth";

/** Cashbook actions. The session decides shop and user; the cashbook service locks the day and audits. */

export type CashFormState = { ok?: boolean; message?: string; error?: string; code?: string; fieldErrors?: Record<string, string>; values?: Record<string, string> };

const text = (formData: FormData, name: string) => String(formData.get(name) ?? "");

async function failure(error: unknown, values?: Record<string, string>): Promise<CashFormState> {
  if (error instanceof ZodError) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !fieldErrors[key]) fieldErrors[key] = await localizeServerMessage(issue.message);
    }
    return { error: await localizeServerMessage(error.issues[0]?.message ?? "Please check the form."), fieldErrors, values };
  }
  const result = await toActionError(error);
  return { error: result.error, code: result.code, fieldErrors: result.details?.fieldErrors as Record<string, string> | undefined, values };
}

export async function recordExpenseAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  const values = { idempotencyKey: text(formData, "idempotencyKey"), businessDate: text(formData, "businessDate"), category: text(formData, "category"), amount: text(formData, "amount"), method: text(formData, "method"), note: text(formData, "note"), reference: text(formData, "reference"), bankAccountId: text(formData, "bankAccountId") };
  try {
    await recordExpense(await requireSession(), values);
  } catch (error) {
    unstable_rethrow(error);
    return failure(error, values);
  }
  revalidatePath("/cashbook");
  return { ok: true, message: (await getT())("cashbook.expenseRecorded") };
}

export async function recordCashMovementAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  const values = { idempotencyKey: text(formData, "idempotencyKey"), businessDate: text(formData, "businessDate"), kind: text(formData, "kind"), amount: text(formData, "amount"), bankAccountId: text(formData, "bankAccountId"), note: text(formData, "note") };
  try {
    await recordCashMovement(await requireSession(), values);
  } catch (error) {
    unstable_rethrow(error);
    return failure(error, values);
  }
  revalidatePath("/cashbook");
  return { ok: true, message: (await getT())("cashbook.movementRecorded") };
}

export async function voidExpenseAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  try {
    await voidExpense(await requireSession(), text(formData, "expenseId"), { reason: text(formData, "reason") });
  } catch (error) {
    unstable_rethrow(error);
    return failure(error);
  }
  revalidatePath("/cashbook");
  return { ok: true };
}

export async function closeDayAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  const values = { businessDate: text(formData, "businessDate"), counted: text(formData, "counted"), reasonKey: text(formData, "reasonKey"), reasonNote: text(formData, "reasonNote") };
  try {
    await closeDay(await requireSession(), values);
  } catch (error) {
    unstable_rethrow(error);
    return failure(error, values);
  }
  revalidatePath("/cashbook");
  return { ok: true, message: (await getT())("cashbook.dayClosedMessage") };
}

export async function reopenDayAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  try {
    await reopenDay(await requireSession(), text(formData, "businessDate"), { reason: text(formData, "reason"), ownerPin: text(formData, "ownerPin") });
  } catch (error) {
    unstable_rethrow(error);
    return failure(error);
  }
  revalidatePath("/cashbook");
  return { ok: true, message: (await getT())("cashbook.dayReopened") };
}

export async function submitDrawerCountAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  const values = { idempotencyKey: text(formData, "idempotencyKey"), businessDate: text(formData, "businessDate"), counted: text(formData, "counted"), note: text(formData, "note") };
  try {
    await submitDrawerCount(await requireSession(), values);
  } catch (error) {
    unstable_rethrow(error);
    return failure(error, values);
  }
  revalidatePath("/cashbook");
  return { ok: true, message: (await getT())("cashbook.countSent") };
}

export async function reconcileCashAction(_previous: CashFormState, formData: FormData): Promise<CashFormState> {
  const values = { idempotencyKey: text(formData, "idempotencyKey"), counted: text(formData, "counted"), reason: text(formData, "reason") };
  try {
    await reconcileCash(await requireSession(), values);
  } catch (error) {
    unstable_rethrow(error);
    return failure(error, values);
  }
  revalidatePath("/cashbook");
  revalidatePath("/dashboard");
  return { ok: true, message: (await getT())("cashbook.reconciled") };
}
