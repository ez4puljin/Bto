import { Decimal } from '@tugeel/shared/money';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { Db } from '../../../common/db/db.types';
import type { CatalogService } from '../../catalog';
import type { OrgService, UserNamesService } from '../../identity';
import type { ProductLocationsService } from '../../inventory';
import type { ProductSuppliersService, SuppliersService } from '../../partners';
import { expiryMarkdownBalances, expiryMarkdowns } from '../schema';
import { ExpiryViewService, type ExpiryItemRow } from './expiry-view.service';

const row = (id: number): ExpiryItemRow => ({
  id,
  productId: 10,
  expiryDate: '2026-12-31',
  qtyFloor: new Decimal(30),
  qtyWarehouse: new Decimal(6),
  status: 'REVIEW',
  liabilityType: 'NONE',
  liabilityNote: null,
  note: null,
  editVersion: 1,
  createdAt: new Date('2026-12-01'),
  createdBy: 1,
  createdByName: 'Staff',
  updatedAt: new Date('2026-12-01'),
  updatedBy: 1,
  archivedAt: null,
  archivedBy: null,
  archivedByName: null,
  legacyId: null,
});

function fixture() {
  let totals: { itemId: number; qty: string }[] = [];
  const aggregate = {
    from: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockImplementation(() => Promise.resolve(totals)),
  };
  const links = { from: jest.fn().mockReturnThis(), where: jest.fn().mockResolvedValue([]) };
  const select = jest.fn().mockImplementation((fields?: unknown) => (fields ? aggregate : links));
  const db = { select } as unknown as Db;
  const service = new ExpiryViewService(
    db,
    {
      getMany: jest
        .fn()
        .mockResolvedValue([
          { id: 10, sku: '10', name: 'Item', baseUnit: { uomName: 'piece' }, thumbUrl: null },
        ]),
    } as unknown as CatalogService,
    {
      mainSupplierOf: jest.fn().mockResolvedValue(new Map()),
    } as unknown as ProductSuppliersService,
    { getMany: jest.fn().mockResolvedValue([]) } as unknown as SuppliersService,
    { homeOf: jest.fn().mockResolvedValue(new Map()) } as unknown as ProductLocationsService,
    { warehouseNames: jest.fn().mockResolvedValue(new Map()) } as unknown as OrgService,
    {
      rolesBrief: jest.fn().mockResolvedValue([]),
      namesOf: jest.fn().mockResolvedValue(new Map()),
    } as unknown as UserNamesService,
  );
  return {
    service,
    db,
    select,
    aggregate,
    setTotals: (value: typeof totals) => {
      totals = value;
    },
  };
}

describe('expiry observed quantities and current remaining quantity', () => {
  it('reads 36 → 34 after a linked sale → 35 after an accepted return without changing the observation', async () => {
    const f = fixture();
    expect((await f.service.view(row(1))).qtyRemaining.toFixed()).toBe('36');
    f.setTotals([{ itemId: 1, qty: '2' }]);
    const sold = await f.service.view(row(1));
    expect(sold.qtyRemaining.toFixed()).toBe('34');
    expect(sold.qtyTotal.toFixed()).toBe('36');
    expect(sold.qtyFloor.toFixed()).toBe('30');
    expect(sold.qtyWarehouse.toFixed()).toBe('6');
    expect(sold.editVersion).toBe(1);
    f.setTotals([{ itemId: 1, qty: '1' }]);
    expect((await f.service.view(row(1))).qtyRemaining.toFixed()).toBe('35');
  });

  it('asks for a sold-out check once sales reach the entered quantity, and not after a return or on an archived record (ADR-0358 #2)', async () => {
    const f = fixture();
    expect((await f.service.view(row(1))).soldOutCheck).toBe(false);
    f.setTotals([{ itemId: 1, qty: '36' }]);
    const soldOut = await f.service.view(row(1));
    expect(soldOut.soldOutCheck).toBe(true);
    expect(soldOut.qtyRemaining.toFixed()).toBe('0');
    expect((await f.service.view({ ...row(1), status: 'ARCHIVED' })).soldOutCheck).toBe(false);
    f.setTotals([{ itemId: 1, qty: '35' }]);
    expect((await f.service.view(row(1))).soldOutCheck).toBe(false);
  });

  it('sums all markdown balances per record in one batch, including stopped/replaced labels', async () => {
    const f = fixture();
    f.setTotals([
      { itemId: 1, qty: '7.5' },
      { itemId: 2, qty: '4' },
    ]);
    const views = await f.service.views([row(1), row(2), row(3)]);
    expect(views.map((view) => view.qtyRemaining.toFixed())).toEqual(['28.5', '32', '36']);
    expect(f.aggregate.from).toHaveBeenCalledWith(expiryMarkdowns);
    expect(f.aggregate.innerJoin.mock.calls[0]?.[0]).toBe(expiryMarkdownBalances);
    expect(f.aggregate.groupBy).toHaveBeenCalledTimes(1);
    expect(f.aggregate.groupBy).toHaveBeenCalledWith(expiryMarkdowns.itemId);
    const dialect = new PgDialect();
    const fields = f.select.mock.calls[0]?.[0] as { qty: SQL };
    expect(dialect.sqlToQuery(fields.qty).sql).toContain(
      'sum("expiry_markdown_balances"."qty_sold")',
    );
    const where = dialect.sqlToQuery(f.aggregate.where.mock.calls[0]?.[0] as SQL);
    expect(where.sql).toBe('"expiry_markdowns"."item_id" in ($1, $2, $3)');
    expect(where.params).toEqual([1, 2, 3]);
  });

  it('does not query an empty page', async () => {
    const f = fixture();
    expect(await f.service.views([])).toEqual([]);
    expect(f.select).not.toHaveBeenCalled();
  });

  it('uses the supplied transaction instead of reading a pre-commit balance', async () => {
    const f = fixture();
    const transaction = fixture();
    transaction.setTotals([{ itemId: 1, qty: '2' }]);
    expect((await f.service.view(row(1), transaction.db)).qtyRemaining.toFixed()).toBe('34');
    expect(f.select).not.toHaveBeenCalled();
  });
});
