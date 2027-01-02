-- Least-privilege grants for the application role `nexora_app`.
--
-- Run by the schema OWNER after every migration (npm run db:migrate does this; so does the release
-- workflow). It is idempotent and is the single source of truth for what the app may do:
--   * it first removes everything nexora_app currently holds in this database, then grants exactly
--     what is listed below, so a manual or legacy grant cannot survive a re-run;
--   * it only ever names nexora_app (nothing is granted to or revoked from PUBLIC or other roles);
--   * it does not create the role, change ownership, add role memberships or ALTER ROLE
--     (a non-superuser owner is refused even for a no-op ALTER ROLE ... NOSUPERUSER).
-- The role itself is created once, out of band, with LOGIN and a password and no other attribute.
--
-- A new table is invisible to the app until it is listed here AND in tests/db/app-grants-inventory.ts
-- (tests fail until both agree). There are deliberately no default privileges.

-- 1. Reset.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM nexora_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM nexora_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM nexora_app;
REVOKE ALL ON SCHEMA public FROM nexora_app;
REVOKE ALL ON SCHEMA drizzle FROM nexora_app;
REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM nexora_app;

-- 2. Schemas and the migration health check (/api/health compares applied vs expected migrations).
GRANT USAGE ON SCHEMA public  TO nexora_app;
GRANT USAGE ON SCHEMA drizzle TO nexora_app;
GRANT SELECT ON drizzle.__drizzle_migrations TO nexora_app;

-- 3. Insert-only tables: journals, audit and immutable documents. The append-only triggers
--    (migrations 0002, 0026, 0028-0033) additionally reject UPDATE/DELETE/TRUNCATE for every role.
GRANT SELECT, INSERT ON
  ledger_entries, stock_movements, audit_log, journals, journal_lines, accounting_gap_resolutions,
  stock_transfers, stock_transfer_lines, bank_statements, bank_reconciliations, drawer_counts,
  purchase_returns, purchase_return_lines, sales_order_lines, credit_notes, credit_note_lines,
  invoice_lines, goods_receipt_lines, purchase_order_lines, cash_movements, product_cost_history,
  stock_adjustments, role_permissions, categories, accounts, supplier_products
TO nexora_app;

-- 4. delivery_challan_lines is append-only, but billing locks rows with
--    `select ... for update of l` (src/modules/sales/challan-billing.ts). PostgreSQL requires UPDATE
--    on at least one column for any FOR UPDATE / FOR SHARE, so exactly one column is granted. Real
--    updates are still rejected by the delivery_challan_lines_append_only trigger.
GRANT SELECT, INSERT ON delivery_challan_lines TO nexora_app;
GRANT UPDATE (id) ON delivery_challan_lines TO nexora_app;

-- 5. Read/write tables. This includes the six ON CONFLICT DO UPDATE upsert targets, which need
--    SELECT + INSERT + UPDATE together: party_balances, stock_levels, notification_preferences,
--    user_guidance, stock_reservations, number_series.
GRANT SELECT, INSERT, UPDATE ON
  accounting_gaps, accounting_settings, bank_accounts, bank_match_groups, bank_match_lines, bank_match_items,
  bank_statement_lines, cash_reconciliations, expenses, day_closings, products, product_units, units,
  approvals, user_guidance, users, notifications, notification_preferences, otp_requests, sessions,
  import_jobs, import_rows, godowns, customers, suppliers, payments, customer_price_rules, price_slabs,
  purchase_orders, goods_receipts, whatsapp_messages, invoices, invoice_challan_links, sales_orders,
  delivery_challans, shops, number_series, idempotency_keys, party_balances, stock_levels, stock_reservations
TO nexora_app;

-- 6. DELETE only where the code deletes rows (reservation release, stock-cache rebuild).
GRANT DELETE ON stock_reservations, stock_levels TO nexora_app;

-- Not granted on purpose: devices, number_blocks (unused by the app), views v_stock and
-- v_party_balance (unused), every sequence (identity columns need no sequence privilege),
-- TRUNCATE, TRIGGER, REFERENCES, CREATE, and any privilege on the drizzle schema beyond item 2.
