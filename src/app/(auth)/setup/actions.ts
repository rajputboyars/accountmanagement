"use server";

import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { runFirstTimeSetup, SETUP_DONE_PATH } from "@/modules/settings";
import { toActionError } from "@/server/action-result";
import { clientIpFromRequest } from "@/server/client-ip";

export type SetupState = {
  error?: string;
  /** Echoed back so the form keeps what was typed. The setup token is never echoed. */
  values?: { shopName: string; stateCode: string; gstin: string; ownerName: string; ownerPhone: string };
};

export async function setupAction(_previous: SetupState, formData: FormData): Promise<SetupState> {
  const field = (name: string) => String(formData.get(name) ?? "").trim();
  const values = {
    shopName: field("shopName"),
    stateCode: field("stateCode"),
    gstin: field("gstin"),
    ownerName: field("ownerName"),
    ownerPhone: field("ownerPhone").replace(/\D/g, "").slice(-10),
  };
  // The PIN is never echoed back and never logged; a mismatch stops before anything is created.
  const ownerPin = String(formData.get("ownerPin") ?? "");
  if (ownerPin !== String(formData.get("confirmPin") ?? "")) return { error: "The two PIN entries do not match.", values };
  try {
    await runFirstTimeSetup({ ...values, ownerPin, setupToken: String(formData.get("setupToken") ?? ""), ip: clientIpFromRequest(await headers()) ?? null });
  } catch (error) {
    unstable_rethrow(error);
    return { error: (await toActionError(error)).error, values };
  }
  redirect(SETUP_DONE_PATH);
}
