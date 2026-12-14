import { Inject, Injectable } from '@nestjs/common';
import { formatDocNumber } from '@tugeel/shared/inventory';
import { Decimal, roundHalfUp } from '@tugeel/shared/money';
import { CONVERSION_LIMITS, type ConversionStatus } from '@tugeel/shared/pos';
import { businessDate, businessYear } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, lt, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { CatalogService } from '../../catalog';
import {
  type Actor,
  type AuthContext,
  AuditService,
  NumberingService,
  OrgService,
  UserNamesService,
} from '../../identity';
import { BinsService, type Movement, StockPostingService } from '../../inventory';
import { CustomersService } from '../../partners';
import { ProductPricesService } from '../../pricing';
import {
  type OrderDetail,
  SalesAccessService,
  SalesOrderQueryService,
  SalesOrdersService,
  SalesPipelinesService,
} from '../../sales';
import {
  posConversionGroups,
  posConversionInputs,
  posConversionLocations,
  posConversionOutputs,
  posConversions,
} from '../schema';

const ZERO = new Decimal(0);

/** A hall that converts, with the names its settings point at. */
export interface ConversionLocation {
  warehouseId: number;
  warehouseName: string;
  pipelineId: number;
  pipelineName: string;
  stageId: number;
  stageName: string;
  customerId: number;
  customerName: string;
  /** ADR-0330: the hall orders by itself from its products' minimums. */
  autoMin: boolean;
  /** ADR-0361: the hall orders by itself what its tills sold and ran out of. */
  autoStockOut: boolean;
  /** ADR-0361: how far back a till sale makes a product «sold here», in days. */
  stockOutDays: number;
}

/** The STORE warehouses and the transfer pipelines that fill each (the settings' choices). */
export interface ConversionLocationOptions {
  warehouses: { id: number; name: string }[];
  pipelines: {
    id: number;
    name: string;
    warehouseId: number;
    stages: { id: number; name: string; action: string }[];
  }[];
}

export interface ConversionLocationInput {
  pipelineId: number;
  stageId: number;
  customerId: number;
  /** ADR-0330; absent: kept as it is (off for a new hall). */
  autoMin?: boolean;
  /** ADR-0361; absent: kept as it is (off for a new hall). */
  autoStockOut?: boolean;
  /** ADR-0361; absent: kept as it is (30 for a new hall). */
  stockOutDays?: number;
}

export interface ConversionCreateInput {
  warehouseId: number;
  note: string | null;
  lines: readonly { productUnitId: number; qty: Decimal }[];
}

export interface ConversionGroupInput {
  productIds: readonly number[];
  outputs: readonly { productId: number; qty: Decimal }[];
}

export interface ConversionRow {
  id: number;
  number: string | null;
  status: ConversionStatus;
  warehouseId: number;
  warehouseName: string;
  salesOrderId: number;
  orderNumber: string | null;
  orderStatus: string;
  stageName: string | null;
  productCount: number;
  convertedCount: number;
  createdByName: string | null;
  createdAt: Date;
  postedAt: Date | null;
}

/** One ordered good as the conversion sees it: its quantities in the base unit. */
export interface ConversionInputLine {
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  /** What was first ordered; null for a good added to the order later. */
  orderedQty: Decimal | null;
  /** What the order holds now: delivered, else picked, else ordered. */
  qty: Decimal;
  /** The hall's sale price of one base unit; null without one. */
  price: Decimal | null;
  /** The group it is converted in; null: not converted. */
  groupId: number | null;
  /** Posted: what left the hall and its cost per base unit. */
  postedQty: Decimal | null;
  unitCost: Decimal | null;
}

export interface ConversionOutputLine {
  id: number;
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  qty: Decimal;
  price: Decimal | null;
  unitCost: Decimal | null;
}

export interface ConversionGroup {
  id: number;
  productIds: number[];
  outputs: ConversionOutputLine[];
}

export interface ConversionDetail extends ConversionRow {
  note: string | null;
  postedByName: string | null;
  cancelledAt: Date | null;
  /** The goods are in the hall (the order went through its transfer stage). */
  arrived: boolean;
  updatedAt: Date;
  inputs: ConversionInputLine[];
  groups: ConversionGroup[];
  balance: {
    /** Every ordered good at the hall's prices. */
    ordered: Decimal;
    /** The goods put into a conversion. */
    converted: Decimal;
    /** What they became. */
    produced: Decimal;
    /** produced − converted. */
    difference: Decimal;
  };
}

/** Order statuses whose goods are in the hall: the transfer stage delivered them (ADR-0125). */
const ARRIVED = new Set(['DELIVERED', 'INVOICED', 'CLOSED']);

/**
 * The supermarket's conversions (ADR-0309). An order is a sales order on the hall's transfer
 * pipeline (made through sales' own draft path and submitted when it lands on a CONFIRM stage),
 * created by the person who sent it. Once its goods reached the hall, the groups post as one CV
 * stock document: the goods leave the hall's floor (FIFO, their cost) and the products they became
 * arrive there at that cost, shared within each group by the products' sale value.
 */
@Injectable()
export class PosConversionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly names: UserNamesService,
    private readonly numbering: NumberingService,
    private readonly catalog: CatalogService,
    private readonly customers: CustomersService,
    private readonly prices: ProductPricesService,
    private readonly access: SalesAccessService,
    private readonly pipelines: SalesPipelinesService,
    private readonly orders: SalesOrdersService,
    private readonly queries: SalesOrderQueryService,
    private readonly posting: StockPostingService,
    private readonly bins: BinsService,
  ) {}

  /**
   * `DeliveredGoodsUse` (sales' hook, ADR-0314): the goods of the order a POSTED conversion turned
   * into other products, with that conversion's number.
   */
  async usedProducts(executor: Db | Tx, orderId: number): Promise<Map<number, string>> {
    const rows = await executor
      .select({ productId: posConversionInputs.productId, number: posConversions.number })
      .from(posConversionInputs)
      .innerJoin(posConversions, eq(posConversions.id, posConversionInputs.conversionId))
      .where(and(eq(posConversions.salesOrderId, orderId), eq(posConversions.status, 'POSTED')));
    return new Map(rows.map((row) => [row.productId, row.number ?? '']));
  }

  // ------------------------------------------------------------------------------ settings

  async locations(): Promise<ConversionLocation[]> {
    const rows = await this.db
      .select()
      .from(posConversionLocations)
      .orderBy(asc(posConversionLocations.warehouseId));
    if (rows.length === 0) return [];
    const access = await this.access.load({ kind: 'SYSTEM', label: 'conversions' });
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const customers = new Map(
      (await this.customers.getMany(rows.map((row) => row.customerId))).map((c) => [c.id, c.name]),
    );
    return rows.map((row) => {
      const found = access.stage(row.stageId);
      return {
        warehouseId: row.warehouseId,
        warehouseName: warehouses.get(row.warehouseId) ?? '',
        pipelineId: row.pipelineId,
        pipelineName: access.pipeline(row.pipelineId)?.name ?? '',
        stageId: row.stageId,
        stageName: found?.stage.name ?? '',
        customerId: row.customerId,
        customerName: customers.get(row.customerId) ?? '',
        autoMin: row.autoMin,
        autoStockOut: row.autoStockOut,
        stockOutDays: row.stockOutDays,
      };
    });
  }

  async locationOptions(): Promise<ConversionLocationOptions> {
    const stores = (await this.org.listWarehouses({ kind: 'STORE' })).filter(
      (w) => w.status === 'ACTIVE',
    );
    const access = await this.access.load({ kind: 'SYSTEM', label: 'conversions' });
    const storeIds = new Set(stores.map((w) => w.id));
    return {
      warehouses: stores.map((w) => ({ id: w.id, name: w.name })),
      pipelines: access.pipelines.flatMap((pipeline) =>
        pipeline.kind === 'TRANSFER' &&
        pipeline.archivedAt === null &&
        pipeline.transferWarehouseId !== null &&
        storeIds.has(pipeline.transferWarehouseId)
          ? [
              {
                id: pipeline.id,
                name: pipeline.name,
                warehouseId: pipeline.transferWarehouseId,
                stages: pipeline.stages
                  .filter(
                    (stage) =>
                      stage.archivedAt === null &&
                      (stage.action === 'NONE' || stage.action === 'CONFIRM'),
                  )
                  .map((stage) => ({ id: stage.id, name: stage.name, action: stage.action })),
              },
            ]
          : [],
      ),
    };
  }

  async setLocation(
    ctx: AuthContext,
    warehouseId: number,
    input: ConversionLocationInput,
  ): Promise<void> {
    const warehouse = await this.org.getWarehouse(warehouseId);
    if (warehouse.kind !== 'STORE') {
      throw invalid('warehouseId', 'store', 'conversions happen in a supermarket warehouse');
    }
    const access = await this.access.load({ kind: 'SYSTEM', label: 'conversions' });
    const pipeline = access.pipeline(input.pipelineId);
    if (
      !pipeline ||
      pipeline.archivedAt !== null ||
      pipeline.kind !== 'TRANSFER' ||
      pipeline.transferWarehouseId !== warehouseId
    ) {
      throw invalid('pipelineId', 'transferInto', 'a transfer pipeline that fills this warehouse');
    }
    const stage = pipeline.stages.find((s) => s.id === input.stageId);
    if (
      !stage ||
      stage.archivedAt !== null ||
      !(stage.action === 'NONE' || stage.action === 'CONFIRM')
    ) {
      throw invalid('stageId', 'landing', 'a live stage of the pipeline without stock moves');
    }
    await this.customers.get(input.customerId);
    await inTransaction(this.db, async (tx) => {
      await tx
        .insert(posConversionLocations)
        .values({ warehouseId, ...input, updatedBy: ctx.userId })
        .onConflictDoUpdate({
          target: posConversionLocations.warehouseId,
          set: { ...input, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_conversion_locations',
        entityId: warehouseId,
        after: input,
      });
    });
  }

  // ------------------------------------------------------------------------------ orders

  /**
   * «Захиалга илгээх»: the sales order on the hall's pipeline and stage, its creator the sender,
   * submitted when the stage confirms (prices frozen, stock reserved); then the conversion order.
   */
  async create(ctx: AuthContext, input: ConversionCreateInput): Promise<number> {
    if (input.lines.length === 0) throw invalid('lines', 'min', 'add the goods to order');
    if (input.lines.length > CONVERSION_LIMITS.maxLines) {
      throw invalid('lines', 'max', `at most ${CONVERSION_LIMITS.maxLines} lines`);
    }
    const [location] = await this.db
      .select()
      .from(posConversionLocations)
      .where(eq(posConversionLocations.warehouseId, input.warehouseId));
    if (!location) {
      throw new AppError('CONVERSION_LOCATION_MISSING', 'the hall has no conversion settings', {
        warehouseId: input.warehouseId,
      });
    }
    return inTransaction(this.db, async (tx) => {
      const pipelineId = await this.pipelines.lockStage(tx, location.stageId);
      const access = await this.access.load(ctx, tx);
      const confirm = access.stage(location.stageId)?.stage.action === 'CONFIRM';
      const placement = { pipelineId, stageId: location.stageId };
      const orderId = await this.orders.createInTx(
        tx,
        ctx,
        {
          customerId: location.customerId,
          ...placement,
          fulfilment: 'PICKUP',
          deliveryDate: businessDate(),
          addressId: null,
          contactName: null,
          contactPhone: null,
          paymentMethod: 'CASH',
          note: input.note,
          lines: input.lines,
        },
        { channel: 'ADMIN', placement: () => Promise.resolve(placement), numberLater: confirm },
      );
      if (confirm) await this.orders.submitDraftInTx(tx, ctx, orderId);
      const [row] = await tx
        .insert(posConversions)
        .values({
          warehouseId: input.warehouseId,
          salesOrderId: orderId,
          note: input.note,
          createdBy: ctx.userId,
        })
        .returning({ id: posConversions.id });
      if (!row) throw new Error('conversion insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'pos_conversions',
        entityId: row.id,
        after: { warehouseId: input.warehouseId, salesOrderId: orderId, lines: input.lines.length },
      });
      return row.id;
    });
  }

  async list(query: {
    status?: ConversionStatus;
    warehouseId?: number;
    cursor?: string;
    limit?: number;
  }): Promise<{ data: ConversionRow[]; nextCursor: string | null }> {
    const limit = Math.min(query.limit ?? DEFAULT_PAGE_LIMIT, 50);
    const after = decodeCursor(query.cursor);
    const conditions: SQL[] = [];
    if (query.status) conditions.push(eq(posConversions.status, query.status));
    if (query.warehouseId) conditions.push(eq(posConversions.warehouseId, query.warehouseId));
    if (after && typeof after.id === 'number') conditions.push(lt(posConversions.id, after.id));
    const rows = await this.db
      .select()
      .from(posConversions)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(posConversions.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    const ids = page.data.map((row) => row.id);
    const converted = new Map<number, number>();
    if (ids.length > 0) {
      const counts = await this.db
        .select({ id: posConversionInputs.conversionId, n: sql<number>`count(*)::int` })
        .from(posConversionInputs)
        .where(inArray(posConversionInputs.conversionId, ids))
        .groupBy(posConversionInputs.conversionId);
      for (const count of counts) converted.set(count.id, count.n);
    }
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const users = await this.names.namesOf(page.data.map((row) => row.createdBy));
    const system: Actor = { kind: 'SYSTEM', label: 'conversions' };
    const data = await Promise.all(
      page.data.map(async (row) => {
        const order = await this.queries.detail(system, row.salesOrderId);
        return {
          ...this.rowOf(row, order, warehouses, users),
          productCount: new Set(order.lines.map((line) => line.productId)).size,
          convertedCount: converted.get(row.id) ?? 0,
        };
      }),
    );
    return { data, nextCursor: page.nextCursor };
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<ConversionDetail> {
    const [row] = await executor.select().from(posConversions).where(eq(posConversions.id, id));
    if (!row) throw notFound('conversion', id);
    const order = await this.queries.detail(
      { kind: 'SYSTEM', label: 'conversions' },
      row.salesOrderId,
      executor,
    );
    const groups = await executor
      .select()
      .from(posConversionGroups)
      .where(eq(posConversionGroups.conversionId, id))
      .orderBy(asc(posConversionGroups.position));
    const inputs = await executor
      .select()
      .from(posConversionInputs)
      .where(eq(posConversionInputs.conversionId, id));
    const outputs = await executor
      .select()
      .from(posConversionOutputs)
      .where(eq(posConversionOutputs.conversionId, id))
      .orderBy(asc(posConversionOutputs.id));

    const arrived = ARRIVED.has(order.status);
    const ordered = orderedGoods(order);
    // A converted good the order no longer holds stays visible, at zero.
    for (const input of inputs) {
      if (!ordered.has(input.productId)) {
        ordered.set(input.productId, { orderedQty: null, qty: ZERO });
      }
    }
    const productIds = [...new Set([...ordered.keys(), ...outputs.map((o) => o.productId)])];
    const products = new Map((await this.catalog.getMany(productIds)).map((p) => [p.id, p]));
    const priceOf = await this.priceMap(productIds, row.warehouseId);
    const inputOf = new Map(inputs.map((input) => [input.productId, input]));
    const lines: ConversionInputLine[] = [...ordered].map(([productId, goods]) => {
      const product = products.get(productId);
      const input = inputOf.get(productId);
      return {
        productId,
        sku: product?.sku ?? '',
        name: product?.name ?? '',
        unitName: product?.baseUnit.uomName ?? '',
        orderedQty: goods.orderedQty,
        qty: goods.qty,
        price: priceOf.get(productId) ?? null,
        groupId: input?.groupId ?? null,
        postedQty: input?.qtyBase ?? null,
        unitCost: input?.unitCost ?? null,
      };
    });
    const shaped: ConversionGroup[] = groups.map((group) => ({
      id: group.id,
      productIds: inputs.filter((i) => i.groupId === group.id).map((i) => i.productId),
      outputs: outputs
        .filter((o) => o.groupId === group.id)
        .map((o) => {
          const product = products.get(o.productId);
          return {
            id: o.id,
            productId: o.productId,
            sku: product?.sku ?? '',
            name: product?.name ?? '',
            unitName: product?.baseUnit.uomName ?? '',
            qty: o.qtyBase,
            price: priceOf.get(o.productId) ?? null,
            unitCost: o.unitCost,
          };
        }),
    }));
    const valueOf = (qty: Decimal, price: Decimal | null) => (price ? qty.times(price) : ZERO);
    const orderedValue = lines.reduce((sum, l) => sum.plus(valueOf(l.qty, l.price)), ZERO);
    const convertedValue = lines
      .filter((l) => l.groupId !== null)
      .reduce((sum, l) => sum.plus(valueOf(l.postedQty ?? l.qty, l.price)), ZERO);
    const producedValue = shaped
      .flatMap((g) => g.outputs)
      .reduce((sum, o) => sum.plus(valueOf(o.qty, o.price)), ZERO);
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const users = await this.names.namesOf(
      [row.createdBy, row.postedBy].filter((v): v is number => v !== null),
      executor,
    );
    return {
      ...this.rowOf(row, order, warehouses, users),
      productCount: lines.length,
      convertedCount: inputs.length,
      note: row.note,
      postedByName: row.postedBy === null ? null : (users.get(row.postedBy) ?? null),
      cancelledAt: row.cancelledAt,
      arrived,
      updatedAt: row.updatedAt,
      inputs: lines,
      groups: shaped,
      balance: {
        ordered: roundHalfUp(orderedValue, 0),
        converted: roundHalfUp(convertedValue, 0),
        produced: roundHalfUp(producedValue, 0),
        difference: roundHalfUp(producedValue.minus(convertedValue), 0),
      },
    };
  }

  /**
   * «Хадгалах»: the order's conversions replaced as a whole while it is OPEN. Each group uses
   * goods of the order (each good in one group at most) and makes one or more products.
   */
  async saveGroups(
    ctx: AuthContext,
    id: number,
    groups: readonly ConversionGroupInput[],
  ): Promise<void> {
    if (groups.length > CONVERSION_LIMITS.maxGroups) {
      throw invalid('groups', 'max', `at most ${CONVERSION_LIMITS.maxGroups} conversions`);
    }
    await inTransaction(this.db, async (tx) => {
      const row = await this.lockOpen(tx, id);
      const order = await this.queries.detail(
        { kind: 'SYSTEM', label: 'conversions' },
        row.salesOrderId,
        tx,
      );
      const ordered = orderedGoods(order);
      const seen = new Set<number>();
      const outputIds = new Set<number>();
      groups.forEach((group, index) => {
        if (group.productIds.length === 0) {
          throw invalid(`groups.${index}.productIds`, 'min', 'a conversion uses ordered goods');
        }
        if (group.outputs.length === 0) {
          throw invalid(`groups.${index}.outputs`, 'min', 'a conversion makes a product');
        }
        if (group.outputs.length > CONVERSION_LIMITS.maxOutputs) {
          throw invalid(`groups.${index}.outputs`, 'max', 'too many products in one conversion');
        }
        for (const productId of group.productIds) {
          if (!ordered.has(productId)) {
            throw invalid(`groups.${index}.productIds`, 'ordered', 'a good of this order');
          }
          if (seen.has(productId)) {
            throw invalid(`groups.${index}.productIds`, 'once', 'a good is converted once');
          }
          seen.add(productId);
        }
        const own = new Set<number>();
        for (const output of group.outputs) {
          if (!output.qty.gt(0)) {
            throw invalid(`groups.${index}.outputs`, 'positive', 'a quantity above zero');
          }
          if (own.has(output.productId)) {
            throw invalid(`groups.${index}.outputs`, 'once', 'a product once per conversion');
          }
          own.add(output.productId);
          outputIds.add(output.productId);
        }
      });
      const known = new Set((await this.catalog.getMany([...outputIds], tx)).map((p) => p.id));
      for (const productId of outputIds) {
        if (!known.has(productId)) throw notFound('product', productId);
      }
      await tx.delete(posConversionOutputs).where(eq(posConversionOutputs.conversionId, id));
      await tx.delete(posConversionInputs).where(eq(posConversionInputs.conversionId, id));
      await tx.delete(posConversionGroups).where(eq(posConversionGroups.conversionId, id));
      for (const [index, group] of groups.entries()) {
        const [created] = await tx
          .insert(posConversionGroups)
          .values({ conversionId: id, position: index + 1 })
          .returning({ id: posConversionGroups.id });
        if (!created) throw new Error('conversion group insert returned no row');
        await tx.insert(posConversionInputs).values(
          group.productIds.map((productId) => ({
            conversionId: id,
            groupId: created.id,
            productId,
          })),
        );
        await tx.insert(posConversionOutputs).values(
          group.outputs.map((output) => ({
            conversionId: id,
            groupId: created.id,
            productId: output.productId,
            qtyBase: output.qty,
          })),
        );
      }
      await tx
        .update(posConversions)
        .set({ updatedAt: sql`now()` })
        .where(eq(posConversions.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_conversions',
        entityId: id,
        after: {
          groups: groups.map((group) => ({
            productIds: group.productIds,
            outputs: group.outputs.map((o) => ({ productId: o.productId, qty: o.qty.toFixed() })),
          })),
        },
      });
    });
  }

  /**
   * «Хөрвүүлэлт батлах»: once the order's goods are in the hall, each group's goods leave the
   * hall's floor at the quantity the order delivered and its products arrive there, at the cost
   * the goods left at, shared by the products' sale value (by quantity when one has no price).
   */
  async post(ctx: AuthContext, id: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const row = await this.lockOpen(tx, id);
      const order = await this.queries.detail(
        { kind: 'SYSTEM', label: 'conversions' },
        row.salesOrderId,
        tx,
      );
      if (!ARRIVED.has(order.status)) {
        throw new AppError('CONVERSION_GOODS_NOT_ARRIVED', 'the goods are not in the hall yet', {
          status: order.status,
          stageName: order.stageName ?? '',
        });
      }
      const inputs = await tx
        .select()
        .from(posConversionInputs)
        .where(eq(posConversionInputs.conversionId, id))
        .orderBy(asc(posConversionInputs.id));
      const outputs = await tx
        .select()
        .from(posConversionOutputs)
        .where(eq(posConversionOutputs.conversionId, id))
        .orderBy(asc(posConversionOutputs.id));
      if (inputs.length === 0) {
        throw invalid('groups', 'min', 'enter what the goods were converted into');
      }
      const delivered = orderedGoods(order);
      const productIds = [
        ...new Set([...inputs.map((i) => i.productId), ...outputs.map((o) => o.productId)]),
      ];
      const products = new Map((await this.catalog.getMany(productIds, tx)).map((p) => [p.id, p]));
      const baseOf = (productId: number) => {
        const base = products.get(productId)?.baseUnit;
        if (!base) throw notFound('product', productId);
        return base;
      };
      const floor = await this.bins.systemBin(row.warehouseId, 'SALESFLOOR', tx);
      const used = inputs.flatMap((input) => {
        const qty = delivered.get(input.productId)?.qty ?? ZERO;
        return qty.gt(0) ? [{ input, qty }] : [];
      });
      const groupIds = [...new Set(inputs.map((i) => i.groupId))];
      for (const groupId of groupIds) {
        if (!used.some((u) => u.input.groupId === groupId)) {
          const name = products.get(
            inputs.find((i) => i.groupId === groupId)?.productId ?? 0,
          )?.name;
          throw invalid(
            'groups',
            'delivered',
            `nothing of ${name ?? 'the goods'} reached the hall`,
          );
        }
      }
      const outMoves: Movement[] = used.map(({ input, qty }) => ({
        docType: 'CV',
        docId: id,
        docLineId: input.id,
        movementType: 'CONVERSION_OUT',
        leg: 1,
        warehouseId: row.warehouseId,
        binId: floor.id,
        productId: input.productId,
        qtyBase: qty.negated(),
        enteredQty: qty,
        productUnitId: baseOf(input.productId).id,
        factorSnapshot: new Decimal(1),
      }));
      const out = await this.posting.post(tx, ctx, {
        docs: [{ docType: 'CV', docId: id, external: true }],
        movements: outMoves,
      });
      const costOf = (inputId: number) => out.unitCosts.get(`${inputId}:CONVERSION_OUT:1`) ?? ZERO;
      const groupValue = new Map<number, Decimal>();
      for (const { input, qty } of used) {
        groupValue.set(
          input.groupId,
          (groupValue.get(input.groupId) ?? ZERO).plus(qty.times(costOf(input.id))),
        );
      }
      const priceOf = await this.priceMap(
        outputs.map((o) => o.productId),
        row.warehouseId,
      );
      const outputCost = new Map<number, Decimal>();
      for (const groupId of groupIds) {
        const own = outputs.filter((o) => o.groupId === groupId);
        const byPrice = own.every((o) => (priceOf.get(o.productId) ?? ZERO).gt(0));
        const weightOf = (o: (typeof own)[number]) =>
          byPrice ? o.qtyBase.times(priceOf.get(o.productId) ?? ZERO) : o.qtyBase;
        const total = own.reduce((sum, o) => sum.plus(weightOf(o)), ZERO);
        const value = groupValue.get(groupId) ?? ZERO;
        for (const o of own) {
          const share = total.gt(0) ? value.times(weightOf(o)).div(total) : ZERO;
          outputCost.set(o.id, roundHalfUp(share.div(o.qtyBase), 4));
        }
      }
      const inMoves: Movement[] = outputs.map((o) => ({
        docType: 'CV',
        docId: id,
        docLineId: o.id,
        movementType: 'CONVERSION_IN',
        leg: 1,
        warehouseId: row.warehouseId,
        binId: floor.id,
        productId: o.productId,
        qtyBase: o.qtyBase,
        enteredQty: o.qtyBase,
        productUnitId: baseOf(o.productId).id,
        factorSnapshot: new Decimal(1),
        unitCost: outputCost.get(o.id) ?? ZERO,
      }));
      const posted = await this.posting.post(tx, ctx, {
        docs: [{ docType: 'CV', docId: id, external: true }],
        movements: inMoves,
      });
      for (const { input, qty } of used) {
        await tx
          .update(posConversionInputs)
          .set({ qtyBase: qty, unitCost: costOf(input.id) })
          .where(eq(posConversionInputs.id, input.id));
      }
      for (const o of outputs) {
        await tx
          .update(posConversionOutputs)
          .set({ unitCost: outputCost.get(o.id) ?? ZERO })
          .where(eq(posConversionOutputs.id, o.id));
      }
      const year = businessYear(posted.postedAt);
      const number = formatDocNumber('CV', year, await this.numbering.next(tx, 'CV', year));
      await tx
        .update(posConversions)
        .set({
          status: 'POSTED',
          number,
          postedAt: posted.postedAt,
          postedBy: ctx.userId,
          updatedAt: sql`now()`,
        })
        .where(eq(posConversions.id, id));
      await this.audit.record(tx, ctx, {
        action: 'POST',
        entity: 'pos_conversions',
        entityId: id,
        after: { number, inputs: used.length, outputs: outputs.length },
      });
    });
  }

  /** An OPEN order given up; the board's order is the board's business (cancelled there). */
  async cancel(ctx: AuthContext, id: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      await this.lockOpen(tx, id);
      await tx
        .update(posConversions)
        .set({
          status: 'CANCELLED',
          cancelledAt: sql`now()`,
          cancelledBy: ctx.userId,
          updatedAt: sql`now()`,
        })
        .where(eq(posConversions.id, id));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'pos_conversions',
        entityId: id,
      });
    });
  }

  // ------------------------------------------------------------------------------ helpers

  private async lockOpen(tx: Tx, id: number) {
    const [row] = await tx
      .select()
      .from(posConversions)
      .where(eq(posConversions.id, id))
      .for('update');
    if (!row) throw notFound('conversion', id);
    if (row.status !== 'OPEN') {
      throw new AppError('CONVERSION_STATE_INVALID', `conversion ${id} is ${row.status}`, {
        status: row.status,
      });
    }
    return row;
  }

  /** The hall's sale price of one base unit, whole MNT (the shelf label's price). */
  private async priceMap(
    productIds: readonly number[],
    warehouseId: number,
  ): Promise<Map<number, Decimal>> {
    if (productIds.length === 0) return new Map();
    const { labels } = await this.prices.labelsOf(productIds, businessDate(), warehouseId);
    return new Map(labels.map((label) => [label.productId, label.retail]));
  }

  private rowOf(
    row: typeof posConversions.$inferSelect,
    order: OrderDetail,
    warehouses: ReadonlyMap<number, string>,
    users: ReadonlyMap<number, string>,
  ): ConversionRow {
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      warehouseId: row.warehouseId,
      warehouseName: warehouses.get(row.warehouseId) ?? '',
      salesOrderId: row.salesOrderId,
      orderNumber: order.number,
      orderStatus: order.status,
      stageName: order.stageName,
      productCount: 0,
      convertedCount: 0,
      createdByName: users.get(row.createdBy) ?? null,
      createdAt: row.createdAt,
      postedAt: row.postedAt,
    };
  }
}

/**
 * The order's goods by product, in base units: what was first ordered, and what it holds now —
 * delivered once the transfer stage ran, else picked, else ordered.
 */
function orderedGoods(
  order: OrderDetail,
): Map<number, { orderedQty: Decimal | null; qty: Decimal }> {
  const result = new Map<number, { orderedQty: Decimal | null; qty: Decimal }>();
  const delivered = ARRIVED.has(order.status);
  for (const line of order.lines) {
    const now = delivered ? (line.qtyDelivered ?? ZERO) : (line.qtyPicked ?? line.qtyBase);
    const first = line.originalQty === null ? null : line.originalQty.times(line.factorSnapshot);
    const own = result.get(line.productId);
    result.set(line.productId, {
      orderedQty:
        own === undefined
          ? first
          : own.orderedQty === null && first === null
            ? null
            : (own.orderedQty ?? ZERO).plus(first ?? ZERO),
      qty: (own?.qty ?? ZERO).plus(now),
    });
  }
  for (const line of order.excludedLines) {
    if (result.has(line.productId)) continue;
    const first =
      line.originalQty === null ? null : line.originalQty.times(line.qtyBase.div(line.qty));
    result.set(line.productId, { orderedQty: first, qty: ZERO });
  }
  return result;
}
