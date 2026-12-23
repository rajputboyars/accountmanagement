import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { addStaffMember, listMySessions, revokeMySession, revokeOtherSessions, setOwnerPin, setStaffActive, updateStaffRole, validateSessionToken } from "@/modules/identity";
import { auditLog } from "@/modules/audit/schema";
import { sessions } from "@/modules/identity/schema";
import { createCustomer } from "@/modules/parties";
import { recordCustomerReceipt, reverseCustomerReceipt } from "@/modules/payments";
import { ConflictError, NotFoundError, RateLimitedError } from "@/server/errors";
import { randomPhone, createTestShop, signInAs, type TestShop } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Owner PIN step-up for irreversible actions, and "where am I signed in".
 * The PIN is enforced in the service, so a request that skips the form's PIN box is refused all the same.
 */
const db = setupTestDatabase();
const PIN = "2580";
const key = () => `k_${randomUUID().replace(/-/g, "")}`;
let shop: TestShop;
let other: TestShop;

beforeAll(async () => {
  shop = await createTestShop(db, "Pin Shop");
  other = await createTestShop(db, "Other Shop");
});

describe("owner PIN step-up on irreversible actions", () => {
  it("asks for nothing while the owner has not set a PIN", async () => {
    const { session } = await signInAs(shop.users.owner);
    const member = await addStaffMember(session, { name: "First Hire", phone: randomPhone(), role: "cashier" });
    await expect(updateStaffRole(session, member.id, "manager")).resolves.toBeTruthy();
  });

  it("requires the PIN once it is set: missing, wrong and right", async () => {
    const { session } = await signInAs(shop.users.owner);
    await setOwnerPin(session, PIN);
    const input = { name: "Second Hire", phone: randomPhone(), role: "cashier" };
    await expect(addStaffMember(session, input)).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(addStaffMember(session, { ...input, ownerPin: "0852" })).rejects.toThrow(/attempts left/);
    const member = await addStaffMember(session, { ...input, ownerPin: PIN });
    expect(member.name).toBe("Second Hire");
    await expect(setStaffActive(session, member.id, false)).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(setStaffActive(session, member.id, false, PIN)).resolves.toBeUndefined();
    await expect(updateStaffRole(session, member.id, "manager")).rejects.toMatchObject({ code: "PIN_REQUIRED" });
  });

  it("guards a money reversal on the server, whatever the form sends", async () => {
    const { session } = await signInAs(shop.users.owner);
    const { id: customerId } = await createCustomer(session, { name: "Pin Buyer", phone: randomPhone(), type: "retail", creditLimit: "100000" });
    const receipt = await recordCustomerReceipt(session, { idempotencyKey: key(), customerId, amount: "100", method: "cash" });
    await expect(reverseCustomerReceipt(session, receipt.id, { reason: "entered by mistake" })).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(reverseCustomerReceipt(session, receipt.id, { reason: "entered by mistake", ownerPin: 123456 })).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(reverseCustomerReceipt(session, receipt.id, { reason: "entered by mistake", ownerPin: PIN })).resolves.toBeUndefined();
  });

  it("locks after repeated wrong PINs, with the same lockout as every other PIN entry", async () => {
    const { session } = await signInAs(shop.users.owner);
    const member = await addStaffMember(session, { name: "Third Hire", phone: randomPhone(), role: "cashier", ownerPin: PIN });
    for (let i = 0; i < 6; i += 1) await updateStaffRole(session, member.id, "manager", "0852").catch(() => undefined);
    await expect(updateStaffRole(session, member.id, "manager", PIN)).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe("replacing the owner PIN", () => {
  it("needs the current PIN on an older session, and not just after signing in again", async () => {
    // The lockout above belongs to this shop's owner, so use a clean shop for these.
    const clean = await createTestShop(db, "Clean Shop");
    const { session } = await signInAs(clean.users.owner);
    await setOwnerPin(session, PIN);
    await db.owner.update(sessions).set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) }).where(eq(sessions.id, session.sessionId));
    await expect(setOwnerPin(session, "7391")).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(setOwnerPin(session, "7391", PIN)).resolves.toBeUndefined();
    const fresh = await signInAs(clean.users.owner);
    await expect(setOwnerPin(fresh.session, "6204")).resolves.toBeUndefined();
  });
});

describe("where I am signed in", () => {
  it("lists only my own live sessions, marks the current one, and never returns a token", async () => {
    const mine = await signInAs(other.users.owner);
    await signInAs(other.users.owner);
    await signInAs(other.users.cashier);
    const list = await listMySessions(mine.session);
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list.filter((row) => row.current)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(mine.token);
    expect(Object.keys(list[0]!).sort()).toEqual(["current", "expiresAt", "id", "signedInAt"]);
    const cashierRows = await db.owner.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, other.users.cashier.id));
    expect(list.some((row) => cashierRows.some((c) => c.id === row.id))).toBe(false);
  });

  it("ends one session at once: its token stops working, mine keeps working, and it is audited", async () => {
    const mine = await signInAs(other.users.owner);
    const elsewhere = await signInAs(other.users.owner);
    await expect(validateSessionToken(elsewhere.token)).resolves.not.toBeNull();
    await revokeMySession(mine.session, elsewhere.session.sessionId);
    await expect(validateSessionToken(elsewhere.token)).resolves.toBeNull();
    await expect(validateSessionToken(mine.token)).resolves.not.toBeNull();
    const audit = await db.owner.select().from(auditLog).where(and(eq(auditLog.action, "identity.session_revoked"), eq(auditLog.entityId, elsewhere.session.sessionId)));
    expect(audit).toHaveLength(1);
  });

  it("cannot end someone else's session, an unknown one, or the one in use", async () => {
    const mine = await signInAs(other.users.owner);
    const colleague = await signInAs(other.users.cashier);
    await expect(revokeMySession(mine.session, colleague.session.sessionId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(validateSessionToken(colleague.token)).resolves.not.toBeNull();
    await expect(revokeMySession(mine.session, randomUUID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(revokeMySession(mine.session, "not-an-id")).rejects.toBeInstanceOf(NotFoundError);
    await expect(revokeMySession(mine.session, mine.session.sessionId)).rejects.toBeInstanceOf(ConflictError);
    // another shop's owner cannot reach it either
    const stranger = await signInAs(shop.users.owner);
    await expect(revokeMySession(stranger.session, mine.session.sessionId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(validateSessionToken(mine.token)).resolves.not.toBeNull();
  });

  it("ends every other session and keeps the current one", async () => {
    const mine = await signInAs(other.users.owner);
    const a = await signInAs(other.users.owner);
    const b = await signInAs(other.users.owner);
    const colleague = await signInAs(other.users.manager);
    const result = await revokeOtherSessions(mine.session);
    expect(result.revoked).toBeGreaterThanOrEqual(2);
    await expect(validateSessionToken(a.token)).resolves.toBeNull();
    await expect(validateSessionToken(b.token)).resolves.toBeNull();
    await expect(validateSessionToken(mine.token)).resolves.not.toBeNull();
    await expect(validateSessionToken(colleague.token)).resolves.not.toBeNull();
    await expect(revokeOtherSessions(mine.session)).resolves.toEqual({ revoked: 0 });
  });
});
