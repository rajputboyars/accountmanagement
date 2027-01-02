import { connection } from "next/server";
import { getCurrentSession } from "@/server/auth";

/**
 * Tells the browser whether its sign-in is still valid (GET /api/session → { active }). Used after a form submission
 * fails, to tell "the session ended" apart from "the network is down". Reveals nothing about who is signed in.
 */
export async function GET() {
  await connection();
  const active = Boolean(await getCurrentSession());
  return Response.json({ active }, { headers: { "cache-control": "no-store" } });
}
