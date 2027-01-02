"use server";

import { isOwnerPinSet } from "@/modules/identity";
import { getCurrentSession } from "@/server/auth";

/**
 * Whether the shop has an owner PIN, so a form knows to ask for it. This is only a convenience for the screen: the
 * services check the PIN themselves and refuse the action without it, whatever a form shows.
 */
export async function ownerPinRequiredAction(): Promise<boolean> {
  const session = await getCurrentSession();
  if (!session) return false;
  return isOwnerPinSet(session);
}
