import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import { sql } from 'drizzle-orm';
import type { Client } from 'pg';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { systemActor } from '../../src/modules/identity';
import {
  type Movement,
  type PostedDocType,
  StockPostingService,
} from '../../src/modules/inventory';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, unitOf } from '../harness/catalog';
import { login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi } from '../harness/inventory';

const actor = systemActor('fifo-test');

/**
 * FIFO cost (ADR-0268): an outbound movement takes the oldest layers and is costed at what it took;
 * a receipt's costing reprices what is left of its own layers, the rest is a variance; bin moves
 * touch no layer; the changeover's difference is booked once.
 */
describe('FIFO costing (ADR-0268)', () => {
  let app: NestExpressApplication;
  let db: Db;
  let posting: StockPostingService;
  let sqlApp: Client;
  let warehouseId: number;
  let supplierId: number;
  const shelves: number[] = [];
  let lineNo = 9_000_000;
  let product: { id: number; base: number };

  const one = async (text: string, params: unknown[] = []) => {
    const { rows } = await sqlApp.query<{ id: string }>(text, params);
    return Number.parseInt(rows[0]?.id ?? '0', 10);
  };
  const STATUSES: Partial<Record<PostedDocType, [string, string]>> = {
    GR: ['DRAFT', 'POSTED'],
    BM: ['DRAFT', 'POSTED'],
    ADJ: ['SUBMITTED', 'POSTED'],
  };
  const header = (docType: 'GR' | 'BM' | 'ADJ') => {
    switch (docType) {
      case 'GR':
        return one(
          `INSERT INTO goods_receipts (supplier_id, status) VALUES ($1, 'DRAFT') RETURNING id`,
          [supplierId],
        );
      case 'BM':
        return one(
          `INSERT INTO bin_moves (warehouse_id, status) VALUES ($1, 'DRAFT') RETURNING id`,
          [warehouseId],
        );
      case 'ADJ':
        return one(
          `INSERT INTO adjustments (warehouse_id, reason, status) VALUES ($1, 'SURPLUS', 'SUBMITTED') RETURNING id`,
          [warehouseId],
        );
    }
  };
  const move = (
    docType: PostedDocType,
    docId: number,
    qty: number,
    rest: Partial<Movement> = {},
  ): Movement => {
    lineNo += 1;
    const amount = new Decimal(qty);
    return {
      docType,
      docId,
      docLineId: lineNo,
      movementType: 'ADJUSTMENT',
      leg: 1,
      warehouseId,
      binId: shelves[0] ?? 0,
      productId: product.id,
      qtyBase: amount,
      enteredQty: amount.abs(),
      productUnitId: product.base,
      factorSnapshot: new Decimal(1),
      ...rest,
    };
  };
  const post = (docType: 'GR' | 'BM' | 'ADJ', docId: number, movements: Movement[]) => {
    const [expectedStatus, nextStatus] = STATUSES[docType] ?? ['', ''];
    return inTransaction(db, (tx) =>
      posting.post(tx, actor, {
        docs: [{ docType, docId, expectedStatus, nextStatus }],
        movements,
      }),
    );
  };
  const avg = async () => {
    const { rows } = await sqlApp.query<{ on_hand: string; avg_cost: string }>(
      `SELECT on_hand, avg_cost FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2`,
      [warehouseId, product.id],
    );
    return rows[0];
  };
  const layers = async () => {
    const { rows } = await sqlApp.query<{
      source_doc_type: string;
      unit_cost: string;
      qty_left: string;
    }>(
      `SELECT source_doc_type, unit_cost, qty_left FROM stock_cost_layers
        WHERE warehouse_id = $1 AND product_id = $2 AND qty_left > 0 ORDER BY received_at, id`,
      [warehouseId, product.id],
    );
    return rows.map((row) => [row.source_doc_type, row.unit_cost, row.qty_left]);
  };
  const lastCost = async (docId: number) => {
    const { rows } = await sqlApp.query<{ unit_cost: string }>(
      `SELECT unit_cost FROM stock_ledger WHERE doc_type = 'ADJ' AND doc_id = $1 AND product_id = $2
        ORDER BY id DESC LIMIT 1`,
      [docId, product.id],
    );
    return rows[0]?.unit_cost;
  };
  const cost = (receiptId: number, lineId: number, version: number, amount: number) =>
    inTransaction(db, async (tx) => {
      await tx.execute(sql`SELECT 1 FROM goods_receipts WHERE id = ${receiptId} FOR UPDATE`);
      return posting.revalue(tx, actor, {
        docId: receiptId,
        version,
        lines: [
          {
            docLineId: lineId,
            warehouseId,
            productId: product.id,
            qtyBase: new Decimal(10),
            amount: new Decimal(amount),
            freeGoods: false,
          },
        ],
      });
    });

  beforeAll(async () => {
    app = await createHttpApp();
    db = app.get<Db>(DB);
    posting = app.get(StockPostingService);
    sqlApp = await connectAs('app');
    const admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    const catalog = catalogApi(app, admin);
    warehouseId = (await inventory.warehouse('FIFO1')).id;
    for (const code of ['F-01-01', 'F-01-02']) {
      shelves.push((await inventory.bin(warehouseId, code)).id);
    }
    const category = await catalog.category('Сүү');
    const pcs = await catalog.uomId('PCS');
    const created = await catalog.product({
      sku: '880001',
      name: 'Сүү FIFO',
      categoryId: category,
      baseUomId: pcs,
      units: [],
    });
    product = { id: created.id, base: unitOf(created, 'PCS').id };
    supplierId = await one(
      `INSERT INTO suppliers (code, name, name_key, search_text, search_phonetic, search_version)
       VALUES ('880099', 'Фифо', 'фифо', ' фифо', ' fifo', 1) RETURNING id`,
    );
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sqlApp.end();
    await app.close();
  });

  it('sells the oldest stock first and reprices only what is left of a receipt', async () => {
    const opening = await header('ADJ');
    await post('ADJ', opening, [move('ADJ', opening, 10, { unitCost: new Decimal(1000) })]);
    const receiptId = await header('GR');
    lineNo += 1;
    const receiptLine = lineNo;
    await post('GR', receiptId, [
      move('GR', receiptId, 10, { docLineId: receiptLine, movementType: 'RECEIPT' }),
    ]);
    // The receipt goes in at the average (provisional) until it is costed.
    expect(await layers()).toEqual([
      ['ADJ', '1000.0000', '10.000'],
      ['GR', '1000.0000', '10.000'],
    ]);
    const first = await cost(receiptId, receiptLine, 1, 16000);
    expect(first[0]?.absorbed.toFixed()).toBe('6000');
    expect(first[0]?.variance.toFixed()).toBe('0');
    expect(await avg()).toEqual({ on_hand: '20.000', avg_cost: '1300.0000' });

    // 12 leave: the 10 of the opening stock at 1,000 and 2 of the receipt at 1,600.
    const out = await header('ADJ');
    await post('ADJ', out, [move('ADJ', out, -12)]);
    expect(await lastCost(out)).toBe('1100.0000');
    expect(await layers()).toEqual([['GR', '1600.0000', '8.000']]);
    expect(await avg()).toEqual({ on_hand: '8.000', avg_cost: '1600.0000' });

    // Costed again at 1,800: the 8 left take 1,600, the 2 gone are the variance.
    const second = await cost(receiptId, receiptLine, 2, 18000);
    expect(second[0]?.absorbed.toFixed()).toBe('1600');
    expect(second[0]?.variance.toFixed()).toBe('400');
    expect(await layers()).toEqual([['GR', '1800.0000', '8.000']]);
    expect(await avg()).toEqual({ on_hand: '8.000', avg_cost: '1800.0000' });
  });

  it('moves stock between shelves without touching the layers', async () => {
    const moveId = await header('BM');
    await post('BM', moveId, [
      move('BM', moveId, -3, { movementType: 'BIN_MOVE_OUT', leg: 1 }),
      move('BM', moveId, 3, {
        docLineId: lineNo,
        movementType: 'BIN_MOVE_IN',
        leg: 2,
        binId: shelves[1] ?? 0,
      }),
    ]);
    expect(await layers()).toEqual([['GR', '1800.0000', '8.000']]);
    expect(await avg()).toEqual({ on_hand: '8.000', avg_cost: '1800.0000' });
  });

  it('lays a new receipt behind the older one', async () => {
    const receiptId = await header('GR');
    await post('GR', receiptId, [
      move('GR', receiptId, 2, { movementType: 'RECEIPT', unitCost: new Decimal(2000) }),
    ]);
    const out = await header('ADJ');
    await post('ADJ', out, [move('ADJ', out, -3, { binId: shelves[1] ?? 0 })]);
    // 3 left the second shelf: all from the older receipt at 1,800.
    expect(await lastCost(out)).toBe('1800.0000');
    expect(await layers()).toEqual([
      ['GR', '1800.0000', '5.000'],
      ['GR', '2000.0000', '2.000'],
    ]);
  });

  it('books the changeover once', async () => {
    await sqlApp.query(
      `INSERT INTO stock_fifo_changeover (warehouse_id, value_before, value_after) VALUES ($1, 1000, 1200)
       ON CONFLICT (warehouse_id) DO UPDATE SET value_before = 1000, value_after = 1200, booked_at = NULL`,
      [warehouseId],
    );
    expect(await posting.bookFifoChangeover(actor)).toBe(true);
    expect(await posting.bookFifoChangeover(actor)).toBe(false);
    const { rows } = await sqlApp.query<{ booked: boolean }>(
      `SELECT booked_at IS NOT NULL AS booked FROM stock_fifo_changeover WHERE warehouse_id = $1`,
      [warehouseId],
    );
    expect(rows[0]?.booked).toBe(true);
  });
});
