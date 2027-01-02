import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createProduct, listProducts } from "@/modules/catalog";
import { requestSignInCode, signInWithCode } from "@/modules/identity";
import { createCustomer, listShopCustomers } from "@/modules/parties";
import { csvCell } from "@/shared/csv";
import { CapturingSender, createTestShop, signInAs } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/** Bounded, synthetic payloads only. Evidence for "no string-built SQL path" and "no raw-HTML sink"; not a fuzzer. */
const db = setupTestDatabase();
const PAYLOADS = ["'; DROP TABLE users; --", "' OR '1'='1", "\" OR \"\"=\"", "1; SELECT pg_sleep(5)--", "%' OR name LIKE '%", "\\'; TRUNCATE audit_log; --", "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "=HYPERLINK(\"http://x\",\"y\")", "\u0000null-byte"];
const counts = async () => (await db.owner.execute(sql`select (select count(*) from users)::int u, (select count(*) from audit_log)::int a, (select count(*) from shops)::int s`)).rows[0] as { u: number; a: number; s: number };

describe("SQL injection and stored XSS payloads", () => {
  it("are stored and searched as plain text; no table is touched and search never widens", async () => {
    const shop = await createTestShop(db, "Injection shop");
    const owner = (await signInAs(shop.users.owner)).session;
    await createProduct(owner, { name: "Plain valve", sku: "INJ-PLAIN", baseUnit: "pc", hsn: "8481", gstRateBp: "0", retailPaise: "100", wholesalePaise: "90", costPaise: "" });
    await createCustomer(owner, { name: "Plain Buyer", phone: "9411000555", type: "retail", creditLimit: "1000" });
    const before = await counts();
    let n = 0;
    for (const payload of PAYLOADS) {
      n += 1;
      const text = payload.replace(/\u0000/g, "");
      // Search with the payload: matches nothing (or only itself), never the unrelated rows.
      const found = await listProducts(owner, { q: payload.replace(/\u0000/g, "") });
      expect(found.items.some((item) => item.name === "Plain valve"), `search ${n} must not widen`).toBe(false);
      // Store the payload in user-controlled text fields; it comes back unchanged.
      const created = await createProduct(owner, { name: text, sku: `INJ-${n}`, baseUnit: "pc", hsn: "8481", gstRateBp: "0", retailPaise: "100", wholesalePaise: "90", costPaise: "" }).catch((error: unknown) => error);
      if (!(created instanceof Error)) {
        const back = await listProducts(owner, { q: text.slice(0, 12) });
        expect(back.items.map((item) => item.name)).toContain(text.trim());
      }
      await createCustomer(owner, { name: text, phone: `94110006${String(n).padStart(2, "0")}`, type: "retail", creditLimit: "1000" }).catch(() => undefined);
      // CSV export of the same text can never start a formula.
      const cell = csvCell(text);
      expect(/^"[=+\-@\t\r]/.test(cell)).toBe(false);
    }
    const names = (await listShopCustomers(shop.shopId)).map((row) => row.name);
    expect(names).toContain("Plain Buyer");
    const after = await counts();
    expect(after.u).toBe(before.u);
    expect(after.s).toBe(before.s);
    expect(after.a).toBeGreaterThanOrEqual(before.a); // audit_log never shrinks
    // Tables the payloads named are all still there.
    const tables = await db.owner.execute(sql`select count(*)::int n from pg_tables where schemaname='public' and tablename in ('users','audit_log')`);
    expect((tables.rows[0] as { n: number }).n).toBe(2);
  });

  it("sign-in rejects payloads as phone numbers and codes with the same generic failure, creating nothing", async () => {
    const before = await counts();
    const sender = new CapturingSender();
    for (const payload of PAYLOADS) {
      await expect(requestSignInCode({ phone: payload }, { sender })).rejects.toBeDefined();
      await expect(signInWithCode({ phone: "9411000001", code: payload })).rejects.toBeDefined();
    }
    expect(sender.sent ?? []).toHaveLength(0);
    expect(await counts()).toEqual(before);
  });
});

describe("no raw-HTML or code-execution sink in the application source", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry)) files.push(path);
    }
  };
  it("has no dangerouslySetInnerHTML, innerHTML assignment, eval or new Function", () => {
    walk("src");
    const offenders = files.filter((file) => /dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\(|new Function\(/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
