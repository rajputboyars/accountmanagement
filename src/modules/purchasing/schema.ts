import { sql } from "drizzle-orm";
import { char, check, date, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { products } from "../catalog/schema";
import { users } from "../identity/schema";
import { godowns } from "../inventory/schema";
import { suppliers } from "../parties/schema";
import { payments } from "../payments/schema";
import { shops } from "../settings/schema";
import { createdAt, id, oneOf, paise, quantity } from "../../server/schema-helpers";

/** Owned by the purchasing module: purchase orders and goods receipts. */

export const PURCHASE_ORDER_STATUSES = ["ordered", "partially_received", "received", "closed", "cancelled"] as const;
export const GOODS_RECEIPT_STATUSES = ["received", "cancelled"] as const;

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    fy: char("fy", { length: 5 }).notNull(),
    number: varchar("number", { length: 16 }).notNull(),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
    orderDate: date("order_date", { mode: "string" }).notNull(),
    status: text("status").$type<(typeof PURCHASE_ORDER_STATUSES)[number]>().notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("purchase_orders_shop_fy_number_key").on(t.shopId, t.fy, t.number),
    index("purchase_orders_supplier_idx").on(t.supplierId, t.orderDate),
    check("purchase_orders_status_check", oneOf(t.status, PURCHASE_ORDER_STATUSES)),
  ],
);

export const purchaseOrderLines = pgTable(
  "purchase_order_lines",
  {
    id: id(),
    purchaseOrderId: uuid("purchase_order_id").notNull().references(() => purchaseOrders.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    unit: text("unit").notNull(),
    factor: numeric("factor", { precision: 12, scale: 3 }).notNull().default("1"),
    qtyOrdered: quantity("qty_ordered").notNull(),
    costPaisePerUnit: paise("cost_paise_per_unit").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("purchase_order_lines_product_id_idx").on(t.productId),
    index("purchase_order_lines_order_idx").on(t.purchaseOrderId),
    check("purchase_order_lines_qty_check", sql`${t.qtyOrdered} > 0`),
    check("purchase_order_lines_cost_check", sql`${t.costPaisePerUnit} > 0`),
  ],
);

export const goodsReceipts = pgTable(
  "goods_receipts",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    fy: char("fy", { length: 5 }).notNull(),
    number: varchar("number", { length: 16 }).notNull(),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
    supplierBillNo: varchar("supplier_bill_no", { length: 30 }),
    supplierBillDate: date("supplier_bill_date", { mode: "string" }),
    receivedDate: date("received_date", { mode: "string" }).notNull(),
    taxablePaise: paise("taxable_paise").notNull(),
    gstPaise: paise("gst_paise").notNull().default(0),
    totalPaise: paise("total_paise").notNull(),
    status: text("status").$type<(typeof GOODS_RECEIPT_STATUSES)[number]>().notNull().default("received"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by").references(() => users.id),
    cancelReason: text("cancel_reason"),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("goods_receipts_shop_fy_number_key").on(t.shopId, t.fy, t.number),
    // A supplier's bill can be entered once; a cancelled receipt frees its bill number for re-entry.
    uniqueIndex("goods_receipts_supplier_bill_active_key")
      .on(t.supplierId, t.supplierBillNo)
      .where(sql`${t.supplierBillNo} is not null and ${t.status} <> 'cancelled'`),
    index("goods_receipts_supplier_idx").on(t.supplierId, t.receivedDate),
    index("goods_receipts_purchase_order_idx").on(t.purchaseOrderId),
    check("goods_receipts_status_check", oneOf(t.status, GOODS_RECEIPT_STATUSES)),
    check("goods_receipts_total_check", sql`${t.totalPaise} = ${t.taxablePaise} + ${t.gstPaise}`),
  ],
);

export const goodsReceiptLines = pgTable(
  "goods_receipt_lines",
  {
    id: id(),
    goodsReceiptId: uuid("goods_receipt_id").notNull().references(() => goodsReceipts.id),
    purchaseOrderLineId: uuid("purchase_order_line_id").references(() => purchaseOrderLines.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    /** As entered: unit, its per-product factor, quantity in that unit and cost per that unit. */
    unit: text("unit"),
    factor: numeric("factor", { precision: 12, scale: 3 }).notNull().default("1"),
    qty: quantity("qty"),
    costPaisePerUnit: paise("cost_paise_per_unit"),
    qtyBase: quantity("qty_base").notNull(),
    unitCostPaise: paise("unit_cost_paise").notNull(), // per base unit (value ÷ base qty, half-up)
    linePaise: paise("line_paise").notNull(), // value before GST
    gstRateBp: integer("gst_rate_bp").notNull().default(0),
    gstPaise: paise("gst_paise").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index("goods_receipt_lines_product_id_idx").on(t.productId),
    check("goods_receipt_lines_qty_check", sql`${t.qtyBase} > 0`),
    check("goods_receipt_lines_gst_rate_check", sql`${t.gstRateBp} in (0, 10, 25, 150, 300, 500, 1200, 1800, 2800, 4000)`), // STATUTORY_GST_RATES_BP
    index("goods_receipt_lines_receipt_idx").on(t.goodsReceiptId),
    index("goods_receipt_lines_po_line_idx").on(t.purchaseOrderLineId),
  ],
);

/**
 * Which products a supplier supplies (many to many). It only narrows what the purchase screens
 * offer; stock, cost and ledger never read it. Filled by quick-add, "link existing product" and,
 * for existing shops, a backfill from past orders and receipts.
 */
export const supplierProducts = pgTable(
  "supplier_products",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("supplier_products_supplier_product_key").on(t.supplierId, t.productId),
    index("supplier_products_shop_supplier_idx").on(t.shopId, t.supplierId),
    index("supplier_products_product_idx").on(t.productId),
  ],
);

export const PURCHASE_RETURN_SETTLEMENTS = ["credit", "refund"] as const;
export const REFUND_METHODS = ["cash", "upi", "bank", "cheque"] as const;

/**
 * Goods sent back to a supplier from an existing receipt. The document is also the supplier's debit note (DN number).
 * Lines keep the receipt line's own unit, factor, cost and GST, so nothing is repriced. Append-only: a return is never edited.
 */
export const purchaseReturns = pgTable(
  "purchase_returns",
  {
    id: id(),
    shopId: uuid("shop_id").notNull().references(() => shops.id),
    fy: char("fy", { length: 5 }).notNull(),
    number: varchar("number", { length: 16 }).notNull(),
    goodsReceiptId: uuid("goods_receipt_id").notNull().references(() => goodsReceipts.id),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
    godownId: uuid("godown_id").notNull().references(() => godowns.id),
    returnDate: date("return_date", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    settlement: text("settlement").$type<(typeof PURCHASE_RETURN_SETTLEMENTS)[number]>().notNull(),
    refundMethod: text("refund_method").$type<(typeof REFUND_METHODS)[number]>(),
    /** The money received from the supplier, an incoming payment, when the return is refunded. */
    refundPaymentId: uuid("refund_payment_id").references(() => payments.id),
    taxablePaise: paise("taxable_paise").notNull(),
    gstPaise: paise("gst_paise").notNull().default(0),
    totalPaise: paise("total_paise").notNull(),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique("purchase_returns_shop_fy_number_key").on(t.shopId, t.fy, t.number),
    index("purchase_returns_receipt_idx").on(t.goodsReceiptId),
    index("purchase_returns_supplier_idx").on(t.supplierId, t.returnDate),
    check("purchase_returns_settlement_check", oneOf(t.settlement, PURCHASE_RETURN_SETTLEMENTS)),
    check("purchase_returns_refund_check", sql`(${t.settlement} = 'refund') = (${t.refundMethod} is not null and ${t.refundPaymentId} is not null)`),
    check("purchase_returns_total_check", sql`${t.totalPaise} = ${t.taxablePaise} + ${t.gstPaise} and ${t.totalPaise} > 0`),
  ],
);

export const purchaseReturnLines = pgTable(
  "purchase_return_lines",
  {
    id: id(),
    purchaseReturnId: uuid("purchase_return_id").notNull().references(() => purchaseReturns.id),
    receiptLineId: uuid("receipt_line_id").notNull().references(() => goodsReceiptLines.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    /** As entered, with the receipt line's factor. */
    unit: text("unit").notNull(),
    factor: numeric("factor", { precision: 12, scale: 3 }).notNull(),
    qty: quantity("qty").notNull(),
    qtyBase: quantity("qty_base").notNull(),
    unitCostPaise: paise("unit_cost_paise").notNull(),
    taxablePaise: paise("taxable_paise").notNull(),
    gstRateBp: integer("gst_rate_bp").notNull().default(0),
    gstPaise: paise("gst_paise").notNull().default(0),
  },
  (t) => [
    index("purchase_return_lines_product_id_idx").on(t.productId),
    unique("purchase_return_lines_line_key").on(t.purchaseReturnId, t.receiptLineId),
    index("purchase_return_lines_receipt_line_idx").on(t.receiptLineId),
    check("purchase_return_lines_qty_check", sql`${t.qtyBase} > 0 and ${t.qty} > 0`),
  ],
);
