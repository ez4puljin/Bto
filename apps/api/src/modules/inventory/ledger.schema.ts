import type { MovementType, StockDocType } from '@tugeel/shared/inventory';
import {
  bigint,
  boolean,
  date,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { cost, factor, money, qty } from '../../common/db/types';

// The ledger, the valuation history and the stock snapshots (docs/architecture.md §5.3; ADR-0007,
// ADR-0033, ADR-0034). Their DDL is hand-written in migration 0006_inventory_ledger (append-only
// guards, CHECKs, monthly partitions); these Drizzle objects only type the queries of
// stock-posting.service.ts. The schema aggregator does not export this file, so drizzle-kit never
// sees these tables, and ESLint G2 keeps `stockLedger` and `stockValuationAdjustments` inside
// stock-posting.service.ts.

const ref = (name: string) => bigint(name, { mode: 'number' });

/** Every stock movement, append-only; one row per (document line, movement type, leg). */
export const stockLedger = pgTable('stock_ledger', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull(),
  effectiveDate: date('effective_date', { mode: 'string' }).notNull(),
  warehouseId: ref('warehouse_id').notNull(),
  binId: ref('bin_id').notNull(),
  productId: ref('product_id').notNull(),
  lotId: ref('lot_id'),
  qtyBase: qty('qty_base').notNull(),
  unitCost: cost('unit_cost').notNull(),
  movementType: text('movement_type').$type<MovementType>().notNull(),
  docType: text('doc_type').$type<StockDocType>().notNull(),
  docId: ref('doc_id').notNull(),
  docLineId: ref('doc_line_id').notNull(),
  leg: smallint('leg').notNull(),
  enteredQty: qty('entered_qty').notNull(),
  productUnitId: ref('product_unit_id').notNull(),
  factorSnapshot: factor('factor_snapshot').notNull(),
  createdBy: ref('created_by'),
});

/** Costing versions of goods-receipt lines and their effect on the average (ADR-0033). */
export const stockValuationAdjustments = pgTable('stock_valuation_adjustments', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  postedAt: timestamp('posted_at', { withTimezone: true }).notNull(),
  effectiveDate: date('effective_date', { mode: 'string' }).notNull(),
  warehouseId: ref('warehouse_id').notNull(),
  productId: ref('product_id').notNull(),
  lotId: ref('lot_id'),
  docType: text('doc_type').$type<StockDocType>().notNull(),
  docId: ref('doc_id').notNull(),
  docLineId: ref('doc_line_id').notNull(),
  version: integer('version').notNull(),
  qtyBase: qty('qty_base').notNull(),
  freeGoods: boolean('free_goods').notNull(),
  amount: money('amount').notNull(),
  /** What was typed, VAT included as on the delivery note (ADR-0078); NULL before 0028. */
  docAmount: money('doc_amount'),
  /** The line's share of the delivery note's discount at this version (ADR-0099 #4); NULL before 0038. */
  discountAmount: money('discount_amount'),
  valueBefore: money('value_before').notNull(),
  valueDelta: money('value_delta').notNull(),
  onHandAt: qty('on_hand_at').notNull(),
  absorbed: money('absorbed').notNull(),
  variance: money('variance').notNull(),
  avgBefore: cost('avg_before').notNull(),
  avgAfter: cost('avg_after').notNull(),
  createdBy: ref('created_by'),
});

/** Non-zero warehouse balances per Ulaanbaatar day, written by the reconciliation (D9). */
export const stockSnapshotDaily = pgTable('stock_snapshot_daily', {
  snapshotDate: date('snapshot_date', { mode: 'string' }).notNull(),
  warehouseId: ref('warehouse_id').notNull(),
  productId: ref('product_id').notNull(),
  lotId: ref('lot_id'),
  onHand: qty('on_hand').notNull(),
  sellableOnHand: qty('sellable_on_hand').notNull(),
  reserved: qty('reserved').notNull(),
  avgCost: cost('avg_cost').notNull(),
});

/** Bin balances on the first day of each month (D9; written from delivery 2's schedule). */
export const stockSnapshotBinMonthly = pgTable('stock_snapshot_bin_monthly', {
  snapshotDate: date('snapshot_date', { mode: 'string' }).notNull(),
  warehouseId: ref('warehouse_id').notNull(),
  binId: ref('bin_id').notNull(),
  productId: ref('product_id').notNull(),
  lotId: ref('lot_id'),
  onHand: qty('on_hand').notNull(),
});

/** FIFO cost layers (ADR-0268): what is left of each inbound movement in a warehouse, at its cost. */
export const stockCostLayers = pgTable('stock_cost_layers', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  warehouseId: ref('warehouse_id').notNull(),
  productId: ref('product_id').notNull(),
  lotId: ref('lot_id'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  sourceDocType: text('source_doc_type').notNull(),
  sourceDocId: ref('source_doc_id').notNull(),
  sourceDocLineId: ref('source_doc_line_id').notNull(),
  unitCost: cost('unit_cost').notNull(),
  qtyIn: qty('qty_in').notNull(),
  qtyLeft: qty('qty_left').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** The FIFO changeover's value per warehouse (ADR-0268), booked once by the api's start. */
export const stockFifoChangeover = pgTable('stock_fifo_changeover', {
  warehouseId: ref('warehouse_id').primaryKey(),
  valueBefore: money('value_before').notNull(),
  valueAfter: money('value_after').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  bookedAt: timestamp('booked_at', { withTimezone: true }),
});
