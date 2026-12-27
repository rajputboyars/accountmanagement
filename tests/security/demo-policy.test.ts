import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { confirmOpeningBalances, createBankAccount, recordOpeningBalances, setBankAccountActive, setInputGstPolicy } from "@/modules/accounting";
import { remapImport } from "@/modules/imports";
import { ForbiddenError } from "@/server/errors";
import { createTestShop, signInAs, type TestShop } from "../helpers/factories";
import { setupTestDatabase } from "../helpers/test-db";

/**
 * Public-demo policy. The demo shares one synthetic owner, so configuration-level actions must be refused on the server.
 * Two checks: (1) behaviour: the actions refuse in demo mode and do not mention the demo outside it; (2) a fail-closed
 * inventory: every exported service function that takes a session and writes must either call `assertNotDemo` or be
 * named in DEMO_TRADING_ACTIONS below. A newly added mutation therefore fails this test until someone decides, in review,
 * whether the public demo may run it.
 */
const db = setupTestDatabase();
let shop: TestShop;
beforeAll(async () => {
  shop = await createTestShop(db, "Demo policy shop");
});
afterEach(() => vi.unstubAllEnvs());

const ID = "00000000-0000-0000-0000-000000000000";

describe("the demo refuses configuration-level actions on the server", () => {
  const calls: [string, (owner: Awaited<ReturnType<typeof signInAs>>["session"]) => Promise<unknown>][] = [
    ["add a bank account", (o) => createBankAccount(o, {})],
    ["switch a bank account on or off", (o) => setBankAccountActive(o, ID, false)],
    ["change the input GST policy", (o) => setInputGstPolicy(o, "claim_all")],
    ["enter opening balances", (o) => recordOpeningBalances(o, {})],
    ["confirm opening balances", (o) => confirmOpeningBalances(o)],
    ["re-map an import", (o) => remapImport(o, ID, {})],
  ];

  it.each(calls)("refuses to %s in the demo, whatever the role", async (_name, call) => {
    vi.stubEnv("DEMO_MODE", "true");
    const owner = (await signInAs(shop.users.owner)).session;
    await expect(call(owner)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(call(owner)).rejects.toThrow(/public demo/i);
  });

  it.each(calls)("does not use the demo refusal outside the demo (%s)", async (_name, call) => {
    vi.stubEnv("DEMO_MODE", "");
    const owner = (await signInAs(shop.users.owner)).session;
    const outcome = await call(owner).then(() => "ok", (error: Error) => error.message);
    expect(outcome).not.toMatch(/public demo/i);
  });
});

/** Writers the public demo may run: the trading, stock, cash, party and guidance workflows the sample shop is for. Reviewed 2026-12-27. */
const DEMO_TRADING_ACTIONS = new Set([
  "accounting/gaps.ts#valueOpeningStock",
  "accounting/opening.ts#recordDerivedOpening",
  "banking/import.ts#importStatement",
  "banking/matching.ts#confirmMatch",
  "banking/matching.ts#ignoreLine",
  "banking/matching.ts#postLine",
  "banking/matching.ts#restoreLine",
  "banking/matching.ts#undoMatch",
  "banking/reconcile.ts#finalizeReconciliation",
  "cashbook/service.ts#closeDay",
  "cashbook/service.ts#reconcileCash",
  "cashbook/service.ts#recordCashMovement",
  "cashbook/service.ts#recordExpense",
  "cashbook/service.ts#reopenDay",
  "cashbook/service.ts#reverseCashReconciliation",
  "cashbook/service.ts#submitDrawerCount",
  "cashbook/service.ts#voidExpense",
  "catalog/product-units.ts#addProductUnit",
  "catalog/product-units.ts#setProductUnitActive",
  "catalog/product-units.ts#updateProductUnitFactor",
  "catalog/products.ts#createProduct",
  "catalog/products.ts#getProduct",
  "catalog/products.ts#setProductActive",
  "catalog/products.ts#updateProduct",
  "catalog/units.ts#createUnit",
  "catalog/units.ts#setUnitActive",
  "identity/approvals.ts#decideApproval",
  "identity/approvals.ts#requestApproval",
  "identity/guidance.ts#confirmGuidedTaskSaved",
  "identity/guidance.ts#finishTip",
  "identity/guidance.ts#pauseGuidedTask",
  "identity/guidance.ts#setGuidedTaskStep",
  "identity/guidance.ts#skipGuidedTask",
  "identity/guidance.ts#startGuidedTask",
  "identity/language.ts#setUserLanguage",
  "identity/notifications.ts#markNotificationsRead",
  "identity/notifications.ts#setNotificationPreference",
  "identity/pin.ts#verifyOwnerPin",
  "inventory/adjustments.ts#recordAdjustment",
  "inventory/godowns.ts#transferStock",
  "inventory/opening.ts#recordOpeningStock",
  "inventory/stock.ts#rebuildStockCache",
  "parties/customers.ts#createCustomer",
  "parties/customers.ts#setCustomerCommunicationLanguage",
  "parties/customers.ts#updateCustomer",
  "payments/receipts.ts#recordCustomerReceipt",
  "payments/receipts.ts#reverseCustomerReceipt",
  "pricing/rules.ts#addCustomerRule",
  "pricing/rules.ts#addSlab",
  "pricing/rules.ts#setCustomerRuleActive",
  "pricing/rules.ts#setSlabActive",
  "pricing/rules.ts#updateCustomerRule",
  "pricing/rules.ts#updateSlabPrice",
  "purchasing/returns.ts#createPurchaseReturn",
  "purchasing/service.ts#cancelGoodsReceipt",
  "purchasing/service.ts#cancelPurchaseOrder",
  "purchasing/service.ts#closePurchaseOrder",
  "purchasing/service.ts#createProductForSupplier",
  "purchasing/service.ts#createPurchaseOrder",
  "purchasing/service.ts#createSupplier",
  "purchasing/service.ts#linkSupplierProducts",
  "purchasing/service.ts#paySupplier",
  "purchasing/service.ts#receiveGoods",
  "purchasing/service.ts#reverseSupplierPayment",
  "purchasing/service.ts#setSupplierActive",
  "purchasing/service.ts#supplierProductLinks",
  "purchasing/service.ts#updateSupplier",
  "reporting/accounts.ts#logReminder",
  "reporting/whatsapp.ts#queueOverdueReminders",
  "sales/invoices.ts#cancelInvoice",
  "sales/invoices.ts#correctInvoice",
  "sales/invoices.ts#createInvoice",
  "sales/orders.ts#cancelDeliveryChallan",
  "sales/orders.ts#cancelSalesOrder",
  "sales/orders.ts#closeSalesOrder",
  "sales/orders.ts#confirmSalesOrder",
  "sales/orders.ts#createDeliveryChallan",
  "sales/orders.ts#createSalesOrder",
  "sales/orders.ts#reserveOrderStock",
  "sales/returns.ts#createReturn",
]);

function sessionWriters(): { id: string; guarded: boolean }[] {
  const out: { id: string; guarded: boolean }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (path.endsWith(".ts") && !path.endsWith("schema.ts")) {
        const text = readFileSync(path, "utf8");
        const starts = [...text.matchAll(/^export (?:async )?function (\w+)/gm)];
        starts.forEach((match, i) => {
          const body = text.slice(match.index, i + 1 < starts.length ? starts[i + 1]!.index : text.length);
          if (!/^export async function \w+\s*(?:<[^>]*>)?\(\s*\w+\s*:\s*(?:Session|SessionContext|Pick<SessionContext)/.test(body)) return;
          if (!/withTransaction|\.insert\(|\.update\(|\.delete\(|withIdempotency/.test(body)) return;
          out.push({ id: `${path.replace(/\\/g, "/").replace("src/modules/", "")}#${match[1]}`, guarded: /assertNotDemo\(/.test(body) });
        });
      }
    }
  };
  walk(join("src", "modules"));
  return out;
}

describe("fail-closed inventory of mutations", () => {
  const writers = sessionWriters();

  it("finds the writers it is meant to classify", () => {
    expect(writers.length).toBeGreaterThan(90);
    expect(writers.filter((w) => w.guarded).length).toBeGreaterThanOrEqual(23);
  });

  it("every unguarded writer is explicitly classified as a demo trading action", () => {
    const unclassified = writers.filter((w) => !w.guarded && !DEMO_TRADING_ACTIONS.has(w.id)).map((w) => w.id);
    expect(unclassified, "new mutation: add assertNotDemo(...) or, if the sample shop may run it, name it in DEMO_TRADING_ACTIONS").toEqual([]);
  });

  it("the classified list holds no stale or now-guarded names", () => {
    const byId = new Map(writers.map((w) => [w.id, w]));
    const stale = [...DEMO_TRADING_ACTIONS].filter((id) => !byId.has(id) || byId.get(id)!.guarded);
    expect(stale).toEqual([]);
  });

  it("no configuration, staff, sign-in or accounting-switch action is on the trading list", () => {
    const forbidden = /^(add|update|set|revoke)Staff|OwnerPin$|Godown|updateBusiness|updateGst|updateInvoiceSettings|updateStaffLimits|OpeningBalances|BankAccount|InputGst|revokeMySession|revokeOtherSessions|activateBusinessAccounts|commitImport|previewImport|remapImport/;
    const offenders = [...DEMO_TRADING_ACTIONS].filter((id) => forbidden.test(id.split("#")[1]!) && !/verifyOwnerPin/.test(id));
    expect(offenders).toEqual([]);
  });
});
