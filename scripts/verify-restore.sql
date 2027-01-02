-- Post-restore reconciliation. Run as the database owner against the RESTORED database:
--   psql "$DATABASE_MIGRATION_URL" -v ON_ERROR_STOP=1 -f scripts/verify-restore.sql
-- Read-only. Raises an error (non-zero exit) when the books do not reconcile; prints counts only, never row contents.
DO $$
DECLARE
  unbalanced int; party_mismatch int; party_missing int; stock_mismatch int; stock_missing int;
  migrations int; audit_rows int; journals_n int; ledger_n int; problems text := '';
BEGIN
  SELECT count(*) INTO unbalanced FROM (SELECT journal_id FROM journal_lines GROUP BY journal_id HAVING sum(debit_paise) <> sum(credit_paise)) x;
  SELECT count(*) INTO party_mismatch FROM party_balances pb
    LEFT JOIN (SELECT shop_id, party_type, party_id, sum(debit_paise - credit_paise) t FROM ledger_entries GROUP BY 1, 2, 3) le
      ON le.shop_id = pb.shop_id AND le.party_type = pb.party_type AND le.party_id = pb.party_id
    WHERE pb.balance_paise <> coalesce(le.t, 0);
  SELECT count(*) INTO party_missing FROM (SELECT shop_id, party_type, party_id FROM ledger_entries GROUP BY 1, 2, 3 HAVING sum(debit_paise - credit_paise) <> 0) le
    LEFT JOIN party_balances pb ON pb.shop_id = le.shop_id AND pb.party_type = le.party_type AND pb.party_id = le.party_id WHERE pb.party_id IS NULL;
  SELECT count(*) INTO stock_mismatch FROM stock_levels sl
    LEFT JOIN (SELECT shop_id, product_id, godown_id, sum(qty_base) t FROM stock_movements GROUP BY 1, 2, 3) sm
      ON sm.shop_id = sl.shop_id AND sm.product_id = sl.product_id AND sm.godown_id = sl.godown_id
    WHERE sl.qty_base <> coalesce(sm.t, 0);
  SELECT count(*) INTO stock_missing FROM (SELECT shop_id, product_id, godown_id FROM stock_movements GROUP BY 1, 2, 3 HAVING sum(qty_base) <> 0) sm
    LEFT JOIN stock_levels sl ON sl.shop_id = sm.shop_id AND sl.product_id = sm.product_id AND sl.godown_id = sm.godown_id WHERE sl.product_id IS NULL;
  SELECT count(*) INTO migrations FROM drizzle.__drizzle_migrations;
  SELECT count(*) INTO audit_rows FROM audit_log;
  SELECT count(*) INTO journals_n FROM journals;
  SELECT count(*) INTO ledger_n FROM ledger_entries;
  IF unbalanced > 0 THEN problems := problems || format(' unbalanced_journals=%s', unbalanced); END IF;
  IF party_mismatch > 0 THEN problems := problems || format(' party_balance_mismatches=%s', party_mismatch); END IF;
  IF party_missing > 0 THEN problems := problems || format(' party_balances_missing=%s', party_missing); END IF;
  IF stock_mismatch > 0 THEN problems := problems || format(' stock_level_mismatches=%s', stock_mismatch); END IF;
  IF stock_missing > 0 THEN problems := problems || format(' stock_levels_missing=%s', stock_missing); END IF;
  IF migrations = 0 THEN problems := problems || ' no_migration_history'; END IF;
  RAISE NOTICE 'restore check: migrations=% journals=% ledger_entries=% audit_rows=%', migrations, journals_n, ledger_n, audit_rows;
  IF problems <> '' THEN RAISE EXCEPTION 'RESTORE CHECK FAILED:%', problems; END IF;
  RAISE NOTICE 'RESTORE CHECK PASSED: journals balance, party balances equal the ledger, stock equals movements';
END $$;
