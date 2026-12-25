import { assertNotDemo } from "@/server/demo-guard";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { recordAudit } from "@/modules/audit";
import { getDb, withTransaction } from "@/server/db";
import { ConflictError, NotFoundError } from "@/server/errors";
import { sessions } from "./schema";
import type { SessionContext } from "./sessions";

/**
 * "Where am I signed in": a person's own live sessions. Every query is scoped to the signed-in user taken from the
 * validated session, never from the request, so nobody can list or end another person's sessions through here.
 * Only when a sign-in started and when it ends are shown. No token, token hash, IP address or browser detail is
 * stored for this screen or returned from it.
 */
export type ActiveSession = {
  id: string;
  signedInAt: Date;
  expiresAt: Date;
  /** The session making this request. It is ended with Sign out, not from this list. */
  current: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listMySessions(session: SessionContext): Promise<ActiveSession[]> {
  const rows = await getDb()
    .select({ id: sessions.id, signedInAt: sessions.createdAt, expiresAt: sessions.expiresAt })
    .from(sessions)
    .where(and(eq(sessions.userId, session.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)))
    .orderBy(desc(sessions.createdAt))
    .limit(50);
  return rows.map((row) => ({ ...row, current: row.id === session.sessionId }));
}

/** Ends one of my other sessions at once: its next request finds it revoked and is sent to sign-in. */
export async function revokeMySession(session: SessionContext, sessionId: string): Promise<void> {
  assertNotDemo("Ending other sign-ins");
  if (!UUID.test(sessionId)) throw new NotFoundError("That sign-in was not found.");
  if (sessionId === session.sessionId) throw new ConflictError("CURRENT_SESSION", "This is the sign-in you are using now. Use Sign out to end it.");
  await withTransaction(async (tx) => {
    const ended = await tx
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, session.userId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    if (ended.length !== 1) throw new NotFoundError("That sign-in was not found, or it has already ended.");
    await recordAudit(tx, { shopId: session.shopId, userId: session.userId, role: session.role }, { action: "identity.session_revoked", entityType: "session", entityId: sessionId });
  });
}

/** Ends every live session of mine except the one I am using. */
export async function revokeOtherSessions(session: SessionContext): Promise<{ revoked: number }> {
  assertNotDemo("Ending other sign-ins");
  return withTransaction(async (tx) => {
    const ended = await tx
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(sessions.userId, session.userId), ne(sessions.id, session.sessionId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    if (ended.length > 0) {
      await recordAudit(tx, { shopId: session.shopId, userId: session.userId, role: session.role }, { action: "identity.other_sessions_revoked", entityType: "user", entityId: session.userId, after: { revokedSessions: ended.length } });
    }
    return { revoked: ended.length };
  });
}
