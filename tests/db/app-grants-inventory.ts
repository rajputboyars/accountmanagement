/**
 * The explicit, reviewed list of what the application role (nexora_app) may do on every table.
 * It is deliberately written out by hand and compared against db/ops/app-grants.sql by
 * tests/db/app-privileges.test.ts: adding a table (or a privilege) means editing BOTH files, so a
 * grant can never appear by accident, and a new table is closed to the app until someone decides.
 *
 * Letters: S select, I insert, U update, D delete. TRUNCATE, TRIGGER and REFERENCES are never granted.
 */
export const GRANTS_INVENTORY: Record<string, string> = {
  // Insert-only (journals, audit, immutable documents). Append-only triggers also protect most of them.
  ledger_entries: "SI",
  stock_movements: "SI",
  audit_log: "SI",
  journals: "SI",
  journal_lines: "SI",
  accounting_gap_resolutions: "SI",
  stock_transfers: "SI",
  stock_transfer_lines: "SI",
  bank_statements: "SI",
  bank_reconciliations: "SI",
  drawer_counts: "SI",
  purchase_returns: "SI",
  purchase_return_lines: "SI",
  sales_order_lines: "SI",
  credit_notes: "SI",
  credit_note_lines: "SI",
  invoice_lines: "SI",
  goods_receipt_lines: "SI",
  purchase_order_lines: "SI",
  cash_movements: "SI",
  product_cost_history: "SI",
  stock_adjustments: "SI",
  role_permissions: "SI",
  categories: "SI",
  accounts: "SI",
  supplier_products: "SI",
  // Insert-only plus ONE column UPDATE so `select ... for update of l` works (see COLUMN_UPDATES).
  delivery_challan_lines: "SI",
  // Read/write. The six upsert (ON CONFLICT DO UPDATE) targets are marked in UPSERT_TABLES.
  accounting_gaps: "SIU",
  accounting_settings: "SIU",
  bank_accounts: "SIU",
  bank_match_groups: "SIU",
  bank_match_lines: "SIU",
  bank_match_items: "SIU",
  bank_statement_lines: "SIU",
  cash_reconciliations: "SIU",
  expenses: "SIU",
  day_closings: "SIU",
  products: "SIU",
  product_units: "SIU",
  units: "SIU",
  approvals: "SIU",
  user_guidance: "SIU",
  users: "SIU",
  notifications: "SIU",
  notification_preferences: "SIU",
  otp_requests: "SIU",
  sessions: "SIU",
  import_jobs: "SIU",
  import_rows: "SIU",
  godowns: "SIU",
  customers: "SIU",
  suppliers: "SIU",
  payments: "SIU",
  customer_price_rules: "SIU",
  price_slabs: "SIU",
  purchase_orders: "SIU",
  goods_receipts: "SIU",
  whatsapp_messages: "SIU",
  invoices: "SIU",
  invoice_challan_links: "SIU",
  sales_orders: "SIU",
  delivery_challans: "SIU",
  shops: "SIU",
  number_series: "SIU",
  idempotency_keys: "SIU",
  party_balances: "SIU",
  stock_levels: "SIUD",
  stock_reservations: "SIUD",
};

/** Tables that exist but the application must not touch at all. */
export const NO_ACCESS_TABLES = ["devices", "number_blocks"] as const;

/** Column-level UPDATE grants (table-level UPDATE is NOT granted on these). */
export const COLUMN_UPDATES: Record<string, string[]> = { delivery_challan_lines: ["id"] };

/** ON CONFLICT DO UPDATE targets in the application code: need SELECT + INSERT + UPDATE together. */
export const UPSERT_TABLES = ["party_balances", "stock_levels", "notification_preferences", "user_guidance", "stock_reservations", "number_series"] as const;

/** Tables protected by append-only / immutability triggers (rows can never be changed through SQL). */
export const APPEND_ONLY_TABLES = [
  "ledger_entries", "stock_movements", "audit_log", "journals", "journal_lines", "accounting_gap_resolutions",
  "stock_transfers", "stock_transfer_lines", "bank_statements", "bank_reconciliations", "purchase_returns",
  "purchase_return_lines", "sales_order_lines", "delivery_challan_lines",
] as const;

/** Tables present in the database that the inventory does not decide about (a new table nobody granted). */
export function uncoveredTables(databaseTables: string[]): string[] {
  const known = new Set<string>([...Object.keys(GRANTS_INVENTORY), ...NO_ACCESS_TABLES]);
  return databaseTables.filter((table) => !known.has(table)).sort();
}

/** Inventory entries whose table no longer exists (a removed table left in the list). */
export function staleInventoryTables(databaseTables: string[]): string[] {
  const present = new Set(databaseTables);
  return [...Object.keys(GRANTS_INVENTORY), ...NO_ACCESS_TABLES].filter((table) => !present.has(table)).sort();
}
