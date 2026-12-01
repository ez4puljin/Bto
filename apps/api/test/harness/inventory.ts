import { randomInt } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { SYSTEM_ROLE_PERMISSIONS, type SystemRole } from '@tugeel/shared/auth';
import type { AuthContext } from '../../src/modules/identity';
import { ReceiptsService, StockPostingService } from '../../src/modules/inventory';
import { idempotency } from './catalog';
import { bearer } from './identity';

export interface BinJson {
  id: number;
  warehouseId: number;
  code: string;
  name: string | null;
  type: string;
  sellable: boolean;
  status: 'ACTIVE' | 'COUNTING';
  isSystem: boolean;
  archivedAt: string | null;
}

export interface WarehouseJson {
  id: number;
  code: string;
  name: string;
  kind: string;
  /** The branch `warehouse()` made for it. */
  branchId: number;
}

/** HTTP helpers for inventory tests, acting as the user behind `token` (an admin by default). */
export function inventoryApi(app: NestExpressApplication, token: string) {
  const http = () => request(app.getHttpServer());
  const auth = bearer(token);
  let branchId: number | undefined;

  async function branch(): Promise<number> {
    if (branchId !== undefined) return branchId;
    const response = await http()
      .post('/api/v1/branches')
      .set(auth)
      .send({
        code: `B${Date.now().toString(36).toUpperCase()}${randomInt(1000, 9999)}`,
        name: 'Төв салбар',
      })
      .expect(201);
    branchId = (response.body as { id: number }).id;
    return branchId;
  }

  return {
    http,
    auth,
    async warehouse(
      code: string,
      kind: 'WHOLESALE' | 'STORE' = 'WHOLESALE',
    ): Promise<WarehouseJson> {
      // Resolve the branch first: a supertest request listens until it ends, and a nested one would
      // close the shared server under it.
      const branchId = await branch();
      const response = await http()
        .post('/api/v1/warehouses')
        .set(auth)
        .send({ code, name: `Агуулах ${code}`, kind, branchId })
        .expect(201);
      return response.body as WarehouseJson;
    },
    async bins(warehouseId: number, query: Record<string, string> = {}): Promise<BinJson[]> {
      const response = await http()
        .get('/api/v1/bins')
        .query({ warehouseId, limit: 200, ...query })
        .set(auth)
        .expect(200);
      return (response.body as { data: BinJson[] }).data;
    },
    async bin(warehouseId: number, code: string, type = 'STORAGE'): Promise<BinJson> {
      const response = await http()
        .post('/api/v1/bins')
        .set(auth)
        .send({ warehouseId, code, type })
        .expect(201);
      return response.body as BinJson;
    },
    async systemBin(warehouseId: number, type: string): Promise<BinJson> {
      const found = (await this.bins(warehouseId, { type })).find((bin) => bin.isSystem);
      if (!found) throw new Error(`no ${type} bin in warehouse ${warehouseId}`);
      return found;
    },
    async setHome(productId: number, warehouseId: number | null): Promise<void> {
      await http()
        .put('/api/v1/product-locations/home')
        .set(auth)
        .send({ productId, warehouseId })
        .expect(200);
    },
    /**
     * Makes `warehouseId` the product's home and `binId` its fixed shelf there: where a goods
     * receipt puts the product's lines (ADR-0099 #1; a receipt no longer names a shelf).
     */
    async homeShelf(productId: number, warehouseId: number, binId: number): Promise<void> {
      await this.setHome(productId, warehouseId);
      await http()
        .put('/api/v1/product-locations')
        .set(auth)
        .send({ warehouseId, productId, defaultBinId: binId })
        .expect(200);
    },
  };
}

/**
 * Types a draft receipt's delivery-note totals from its own lines (ADR-0115: the pieces exactly,
 * the amount its typed payable unless `amount` is given) and confirms it as the user behind
 * `token` — the keepers' step, which posts it once every warehouse is confirmed. Every line must be
 * checked (lines typed by hand are). Asserts `status` (200) and returns the response.
 */
export async function postReceipt(
  app: NestExpressApplication,
  token: string,
  receiptId: number,
  options: { status?: number; amount?: string; qty?: string } = {},
): Promise<request.Response> {
  const http = () => request(app.getHttpServer());
  const draft = await app.get(ReceiptsService).get(receiptId);
  if (draft.status === 'DRAFT') {
    await http()
      .patch(`/api/v1/receipts/${receiptId}`)
      .set(bearer(token))
      .send({
        noteTotalQty: options.qty ?? draft.totals.qtyBase.toFixed(),
        noteTotalAmount: options.amount ?? draft.totals.netTotal.toFixed(2),
      })
      .expect(200);
  }
  return http()
    .post(`/api/v1/receipts/${receiptId}/post`)
    .set(bearer(token))
    .set(idempotency())
    .expect(options.status ?? 200);
}

/**
 * The accountant's price check at the prices typed on the draft (ADR-0115: what the keepers'
 * posting used to cost at once): every arrived line at its typed amount, or as free goods. Asserts
 * `status` (200) and returns the response.
 */
export async function costReceiptAsTyped(
  app: NestExpressApplication,
  token: string,
  receiptId: number,
  options: { status?: number; noteTotalAmount?: string } = {},
): Promise<request.Response> {
  const receipt = await app.get(ReceiptsService).get(receiptId);
  return request(app.getHttpServer())
    .put(`/api/v1/receipts/${receiptId}/costs`)
    .set(bearer(token))
    .set(idempotency())
    .send({
      costingVersion: receipt.costingVersion,
      ...(options.noteTotalAmount === undefined
        ? {}
        : { noteTotalAmount: options.noteTotalAmount }),
      lines: receipt.lines
        .filter((line) => !line.qtyBase.isZero())
        .map((line) =>
          line.freeGoods
            ? { lineId: line.id, freeGoods: true }
            : { lineId: line.id, amount: (line.docAmount ?? line.qtyBase.times(0)).toFixed(2) },
        ),
    })
    .expect(options.status ?? 200);
}

/**
 * Posts a goods issue the ADR-0117 way as one user who holds both rights (an admin, no scope): the
 * accountant's send, then the keeper's confirmation of every warehouse. Asserts  (200) on
 * the confirmation and returns its response.
 */
export async function postIssue(
  app: NestExpressApplication,
  token: string,
  issueId: number,
  options: { status?: number } = {},
): Promise<request.Response> {
  const http = () => request(app.getHttpServer());
  const sent = await http()
    .post(`/api/v1/issues/${issueId}/send`)
    .set(bearer(token))
    .set(idempotency())
    .expect(200);
  // The keeper ticks every line before confirming (ISSUE_LINES_UNCHECKED otherwise).
  for (const line of (sent.body as { lines: { id: number }[] }).lines) {
    await http()
      .patch(`/api/v1/issue-lines/${line.id}/check`)
      .set(bearer(token))
      .send({ checked: true })
      .expect(200);
  }
  return http()
    .post(`/api/v1/issues/${issueId}/confirm`)
    .set(bearer(token))
    .set(idempotency())
    .expect(options.status ?? 200);
}

/**
 * Test data written straight into the ledger and its caches also moves the FIFO cost layers
 * (ADR-0268), as StockPostingService would: units out leave the oldest layers, units in lay a new
 * one at the row's cost.
 */
export async function shiftLayers(
  sql: { query: (text: string, params: unknown[]) => Promise<unknown> },
  warehouseId: number,
  productId: number,
  qty: number,
  unitCost = 1000,
): Promise<void> {
  if (qty > 0) {
    await sql.query(
      `INSERT INTO stock_cost_layers (warehouse_id, product_id, received_at, source_doc_type, source_doc_id,
         source_doc_line_id, unit_cost, qty_in, qty_left)
       VALUES ($1, $2, now(), 'TEST', 0, 0, $4, $3, $3)`,
      [warehouseId, productId, qty, unitCost],
    );
    return;
  }
  await sql.query(
    `WITH l AS (SELECT id, qty_left, sum(qty_left) OVER (ORDER BY received_at, id) AS cum
                  FROM stock_cost_layers
                 WHERE warehouse_id = $1 AND product_id = $2 AND lot_id IS NULL AND qty_left > 0)
     UPDATE stock_cost_layers s SET qty_left = greatest(0, l.cum - $3), updated_at = now()
       FROM l WHERE s.id = l.id AND l.cum - l.qty_left < $3`,
    [warehouseId, productId, -qty],
  );
}

/** Fails the test unless the ledger and both balance caches agree (run after every inventory file). */
export async function expectReconciled(app: INestApplicationContext): Promise<void> {
  const run = await app.get(StockPostingService).reconcile('TEST');
  expect(run.diffs).toEqual([]);
}

/** An AuthContext with a system role's permissions, for services without routes (stocktakes). */
export function staffContext(
  userId: number,
  role: SystemRole,
  writableWarehouseIds: readonly number[] | null = null,
): AuthContext {
  return {
    kind: 'STAFF',
    userId,
    sessionId: 'test',
    username: `user${userId}`,
    fullName: 'Тест хэрэглэгч',
    phone: null,
    permissions: new Set(SYSTEM_ROLE_PERMISSIONS[role]),
    roleIds: [],
    writableWarehouseIds: writableWarehouseIds === null ? null : new Set(writableWarehouseIds),
    // The role's finance rights in the installation's company, as user_company_roles mirrors them.
    companyPermissions: new Map([
      ['BO', new Set(SYSTEM_ROLE_PERMISSIONS[role].filter((code) => code.startsWith('finance.')))],
    ]),
  };
}
