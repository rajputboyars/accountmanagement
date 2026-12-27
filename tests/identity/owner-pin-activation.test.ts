import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { addStaffMember, setOwnerPin, verifyOwnerPin } from "@/modules/identity";
import { auditLog } from "@/modules/audit/schema";
import { sessions, users } from "@/modules/identity/schema";
import { runFirstTimeSetup } from "@/modules/settings";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { createTestShop, randomPhone, signInAs, type TestUser } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Founder decision D2: the owner approval PIN is mandatory before a NEW installation exists, set at the activation
 * boundary (first-run setup, one transaction). Existing installations are untouched: no migration, no lock-out.
 */
const db = setupTestDatabase();
const PIN = "4829";
const NEW_PIN = "7351";
const setupInput = (overrides: Record<string, unknown> = {}) => ({
  setupToken: process.env.SETUP_TOKEN!,
  shopName: "New Client Traders",
  stateCode: "08",
  ownerName: "New Owner",
  ownerPhone: randomPhone(),
  ownerPin: PIN,
  ...overrides,
});
const count = async (table: "shops" | "users") => Number((await db.owner.execute(sql.raw(`select count(*)::int as n from ${table}`))).rows[0]!.n);
let owner: TestUser;
let cashier: TestUser;

describe("new installation: the owner PIN cannot be skipped", () => {
  it("refuses setup with a missing, weak or malformed PIN and creates nothing", async () => {
    for (const ownerPin of [undefined, "", "1234", "1111", "9876", "12", "abcd", "1234567", "48 29"]) {
      await expect(runFirstTimeSetup(setupInput({ ownerPin }) as never), String(ownerPin)).rejects.toThrow();
    }
    expect(await count("shops")).toBe(0);
    expect(await count("users")).toBe(0);
  });

  it("creates the owner with an Argon2id PIN hash in the same transaction, and never records the PIN", async () => {
    const created = await runFirstTimeSetup(setupInput() as never);
    const [row] = await db.owner.select().from(users).where(eq(users.id, created.ownerId));
    expect(row!.pinHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(row!.pinHash).not.toContain(PIN);
    const audit = JSON.stringify(await db.owner.select().from(auditLog));
    expect(audit).not.toContain(PIN);
    expect(audit).not.toContain(row!.pinHash!);
    owner = { id: row!.id, phone: row!.phone, role: "owner", shopId: row!.shopId, name: row!.name };
  });

  it("makes irreversible owner steps fail closed from the first minute: missing, wrong and right PIN", async () => {
    const { session } = await signInAs(owner);
    const staff = { name: "First Hire", phone: randomPhone(), role: "cashier" };
    await expect(addStaffMember(session, staff)).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(addStaffMember(session, { ...staff, ownerPin: "0852" })).rejects.toThrow(/attempts left/);
    const member = await addStaffMember(session, { ...staff, ownerPin: PIN });
    cashier = { id: member.id, phone: staff.phone, role: "cashier", shopId: owner.shopId, name: staff.name };
  });

  it("rejects an incorrect PIN typed at a staff counter and accepts the right one", async () => {
    const { session } = await signInAs(cashier);
    await expect(verifyOwnerPin(session, "0852")).rejects.toBeInstanceOf(ValidationError);
    await expect(verifyOwnerPin(session, PIN)).resolves.toBe(true);
  });

  it("never lets a non-owner set or reset the owner PIN, and the stored hash is unchanged", async () => {
    const before = (await db.owner.select({ h: users.pinHash }).from(users).where(eq(users.id, owner.id)))[0]!.h;
    const { session } = await signInAs(cashier);
    await expect(setOwnerPin(session, NEW_PIN)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setOwnerPin(session, NEW_PIN, PIN)).rejects.toBeInstanceOf(ForbiddenError);
    const after = (await db.owner.select({ h: users.pinHash }).from(users).where(eq(users.id, owner.id)))[0]!.h;
    expect(after).toBe(before);
  });

  it("keeps recovery: a forgotten PIN can be replaced only right after a fresh sign-in, otherwise the current PIN is needed", async () => {
    const { session } = await signInAs(owner);
    // Sign-in just happened: the "forgot my PIN" window allows a reset without the old PIN.
    await setOwnerPin(session, NEW_PIN);
    await expect(verifyOwnerPin(session, NEW_PIN)).resolves.toBe(true);
    // Age the session beyond the window: now the current PIN is required, and a wrong one is refused.
    await db.owner.update(sessions).set({ createdAt: sql`now() - interval '1 hour'` }).where(eq(sessions.id, session.sessionId));
    await expect(setOwnerPin(session, PIN)).rejects.toMatchObject({ code: "PIN_REQUIRED" });
    await expect(setOwnerPin(session, PIN, "0852")).rejects.toThrow(/attempts left/);
    await setOwnerPin(session, PIN, NEW_PIN);
    await expect(verifyOwnerPin(session, PIN)).resolves.toBe(true);
  });

  it("setup cannot be run again to replace the owner or the PIN", async () => {
    await expect(runFirstTimeSetup(setupInput({ ownerPhone: randomPhone(), ownerPin: NEW_PIN }) as never)).rejects.toBeInstanceOf(ConflictError);
    expect(await count("shops")).toBe(1);
    expect((await db.owner.select({ h: users.pinHash }).from(users).where(and(eq(users.id, owner.id))))[0]!.h).toBeTruthy();
  });
});

describe("existing installation: nothing changes and nobody is locked out", () => {
  it("an owner who has no PIN keeps working, is asked for nothing, and may still set one", async () => {
    const legacy = await createTestShop(db, "Existing Shop"); // created without a PIN, as every pre-D2 install was
    const { session } = await signInAs(legacy.users.owner);
    const [row] = await db.owner.select({ h: users.pinHash }).from(users).where(eq(users.id, legacy.users.owner.id));
    expect(row!.h).toBeNull();
    await expect(addStaffMember(session, { name: "Legacy Hire", phone: randomPhone(), role: "cashier" })).resolves.toBeTruthy();
    await setOwnerPin(session, PIN);
    await expect(addStaffMember(session, { name: "Second", phone: randomPhone(), role: "cashier" })).rejects.toMatchObject({ code: "PIN_REQUIRED" });
  });
});
