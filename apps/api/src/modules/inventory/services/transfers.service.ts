import { Inject, Injectable } from '@nestjs/common';
import {
  formatDocNumber,
  lowestTransferStatus,
  SELLABLE_BIN_TYPES,
  TRANSFER_EDIT_LEGS,
  type TransferOrigin,
  transferReceiveLegs,
  type TransferStatus,
} from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { businessYear } from '@tugeel/shared/time';
import { and, desc, eq, inArray, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { CatalogService, type UnitInfo, UnitConversionService } from '../../catalog';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  NumberingService,
  OrgService,
  ScopeService,
  type Warehouse,
} from '../../identity';
import { binStock, bins, transferLines, transferRequests, transfers } from '../schema';
import { BinsService } from './bins.service';
import { ProductLocationsService } from './product-locations.service';
import { type Movement, StockPostingService } from './stock-posting.service';
import { optionalText } from './support';

type TransferRow = typeof transfers.$inferSelect;
type TransferLineRow = typeof transferLines.$inferSelect;

/** Warehouses that send and receive transfers (ADR-0035 #1). */
const TRANSFER_KINDS: readonly Warehouse['kind'][] = ['WHOLESALE', 'STORE'];
/** Lines per transfer: a receive with a surplus on every line still fits one posting. */
export const MAX_TRANSFER_LINES = 3_000;
const ZERO = new Decimal(0);
const CHUNK = 1_000;

export interface TransferLineInput {
  /** The unit asked for; the quantity is in it. */
  productUnitId: number;
  qty: Decimal;
}

export interface TransferInput {
  origin: TransferOrigin;
  sourceWarehouseId: number;
  destWarehouseId: number;
  note?: string | null;
  lines?: readonly TransferLineInput[];
  /**
   * The request this REQUEST group joins (ADR-0116); without it a REQUEST gets a header of its own.
   * Only `TransferRequestsService` passes one.
   */
  requestId?: number;
}

/**
 * A push moved in one step by another module's document (ADR-0125): a sales pipeline's TRANSFER
 * stage sends an order's picked goods from the source's STAGING shelf into a store.
 */
export interface PushInput {
  sourceWarehouseId: number;
  destWarehouseId: number;
  /** The sending document's number, kept on the transfer. */
  note: string | null;
  /**
   * One line per product, in base units, with the shelf the goods leave, and the one they arrive on
   * when it is not the destination's own (`destinationBins`).
   */
  lines: readonly { productUnitId: number; qty: Decimal; binId: number; toBinId?: number }[];
  /**
   * Goods going back where they came from (ADR-0425): a wholesale warehouse takes back what it
   * sent although the product lives elsewhere.
   */
  returning?: boolean;
}

/** A product of a received push whose moved quantity is edited (ADR-0432), in base units. */
export interface PushRevisionLine {
  productId: number;
  /** What more goes to the destination; negative: what comes back from it. Never zero. */
  delta: Decimal;
  /** The shelf of the source the goods leave, or come back to. */
  sourceBinId: number;
}

/** A product the destination found that was not asked for (ADR-0116 #5). */
export interface UnrequestedLineInput {
  productId: number;
  /** The scanned unit; the quantity is in it. */
  productUnitId: number;
  qty: Decimal;
}

/**
 * A line as counted when shipping or receiving. Omitted lines and fields take the defaults: the
 * requested (shipping) or shipped (receiving) quantity and the suggested bin.
 */
export interface TransferCount {
  lineId: number;
  /** A current unit of the line's product; default the line's unit. */
  productUnitId?: number;
  /** In that unit; zero ships or receives nothing of the line. */
  qty?: Decimal;
  /** The source shelf (shipping) or the destination bin (receiving), as scanned. */
  binId?: number;
}

export interface TransferLine {
  id: number;
  productId: number;
  productSku: string;
  productName: string;
  requestUnitId: number;
  unitName: string;
  /** Base units per request unit, frozen when the line was added. */
  requestFactor: Decimal;
  requestedQty: Decimal;
  baseUnitId: number;
  baseUnitName: string;
  shippedQtyBase: Decimal | null;
  /** What the destination counted on a shipped request (ADR-0116); null until counted, 0 = none. */
  countedQtyBase: Decimal | null;
  countedAt: Date | null;
  /** Found at the destination without being asked for: requested 0, shipped 0. */
  unrequested: boolean;
  receivedQtyBase: Decimal | null;
  /** The source bin: chosen when shipped; until then the suggested one (null: to be scanned). */
  fromBinId: number | null;
  fromBinCode: string | null;
  /** The destination bin: chosen when received; while in transit the suggested one. */
  toBinId: number | null;
  toBinCode: string | null;
}

export interface TransferDetail {
  id: number;
  number: string | null;
  origin: TransferOrigin;
  status: TransferStatus;
  /** The request this group belongs to (every REQUEST has one since ADR-0116; a PUSH none). */
  requestId: number | null;
  sourceWarehouseId: number;
  destWarehouseId: number;
  note: string | null;
  requestedAt: Date | null;
  shippedAt: Date | null;
  shipDate: string | null;
  /** The destination finished its count (COUNTED); cleared when the source sends it back. */
  countedAt: Date | null;
  /** Why the source sent the count back, while the destination counts again. */
  countReturnReason: string | null;
  receivedAt: Date | null;
  receiveDate: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  lines: TransferLine[];
}

export interface TransferSummary {
  id: number;
  number: string | null;
  origin: TransferOrigin;
  status: TransferStatus;
  requestId: number | null;
  sourceWarehouseId: number;
  destWarehouseId: number;
  lineCount: number;
  requestedAt: Date | null;
  shippedAt: Date | null;
  receivedAt: Date | null;
  createdAt: Date;
}

export interface TransferQuery {
  /**
   * INCOMING = received by, OUTGOING = sent by `warehouseId`, or without it by the warehouses the
   * caller writes for (every warehouse for an unscoped caller). Without a direction: either side.
   */
  direction?: 'INCOMING' | 'OUTGOING';
  warehouseId?: number;
  status?: TransferStatus;
  /** The groups of one request (ADR-0116). */
  requestId?: number;
  cursor?: string;
  limit?: number;
}

interface LineUpdate {
  id: number;
  qtyBase: Decimal;
  binId: number | null;
}

/** A counted line (ADR-0116 #4): the quantity is required, 0 = «ирээгүй». */
export interface TransferCountEntry extends TransferCount {
  qty: Decimal;
}

/**
 * Transfers (TR-, ADR-0035): the receiving warehouse requests goods and the sender ships them into
 * TRANSIT, or the sender pushes them on its own (supermarket returns); the receiver counts what
 * arrived. A shortfall goes back to the sender's shelf and a surplus comes out of the sender's
 * stock, so TRANSIT returns to zero on every line. All ledger legs are in base units.
 */
@Injectable()
export class TransfersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly bins: BinsService,
    private readonly catalog: CatalogService,
    private readonly locations: ProductLocationsService,
    private readonly numbering: NumberingService,
    private readonly org: OrgService,
    private readonly posting: StockPostingService,
    private readonly scope: ScopeService,
    private readonly units: UnitConversionService,
  ) {}

  create(ctx: AuthContext, input: TransferInput): Promise<TransferDetail> {
    return inTransaction(this.db, (tx) => this.createInTx(tx, ctx, input));
  }

  /**
   * A draft by the side that owns it. A REQUEST without `requestId` gets a request header of its
   * own (ADR-0116 #1: every request has one, a one-source web request included); with one, the
   * group joins that draft request, whose row the caller has locked.
   */
  async createInTx(tx: Tx, ctx: AuthContext, input: TransferInput): Promise<TransferDetail> {
    this.scope.assertCanWriteWarehouse(ctx, ownerSide(input));
    const header = await this.insertTransfer(tx, ctx, input);
    return this.get(header.id, tx);
  }

  /**
   * A push created, shipped and received in one transaction (ADR-0125): the goods leave the given
   * shelves of the source for the store's sales floor, the number is drawn, the transfer ends
   * RECEIVED. No scope check here: the caller's own right (a stage's MOVE right) is the
   * authorisation, as for a SALE stage.
   */
  async pushInTx(tx: Tx, ctx: AuthContext, input: PushInput): Promise<TransferDetail> {
    const homeRule = input.returning !== true;
    const created = await this.insertTransfer(
      tx,
      ctx,
      {
        origin: 'PUSH',
        sourceWarehouseId: input.sourceWarehouseId,
        destWarehouseId: input.destWarehouseId,
        note: input.note,
        lines: input.lines.map((line) => ({ productUnitId: line.productUnitId, qty: line.qty })),
      },
      homeRule,
    );
    const lines = await this.linesOf(tx, created.id);
    // Each product is on the transfer once, its line keeping the unit it was entered in.
    const byUnit = new Map(lines.map((row) => [row.requestUnitId, row.id]));
    const counts = input.lines.map((line): TransferCount => {
      const lineId = byUnit.get(line.productUnitId);
      if (lineId === undefined) {
        throw new Error(`push line of unit ${line.productUnitId} was not inserted`);
      }
      return { lineId, binId: line.binId };
    });
    const arrivals = input.lines.flatMap((line): TransferCount[] => {
      const lineId = byUnit.get(line.productUnitId);
      return line.toBinId === undefined || lineId === undefined
        ? []
        : [{ lineId, binId: line.toBinId }];
    });
    await this.shipInTx(tx, ctx, await this.lockHeader(tx, created.id), counts, homeRule);
    await this.receiveInTx(tx, ctx, await this.lockHeader(tx, created.id), arrivals);
    return this.get(created.id, tx);
  }

  /**
   * A received push taken back (ADR-0425): what arrived goes back to the warehouse and the shelf it
   * left, as a push of its own in the other direction; the ledger keeps both. The goods leave the
   * shelf they arrived on, else the one holding the most of them (negative stock is allowed,
   * ADR-0341). No scope check here: the caller's document is the authorisation. The caller holds
   * the lock that keeps it from being taken back twice.
   */
  async reversePushInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    note: string,
  ): Promise<TransferDetail> {
    const original = await this.lockHeader(tx, id);
    if (original.origin !== 'PUSH' || original.status !== 'RECEIVED') {
      throw new AppError('DOC_STATE_INVALID', `transfer ${id} is not a received push`, {
        status: original.status,
      });
    }
    const lines = (await this.linesOf(tx, id)).filter((line) => line.receivedQtyBase?.gt(0));
    const leave = await this.surplusBins(
      tx,
      original.destWarehouseId,
      lines.map((line) => ({
        line: { ...line, fromBinId: line.toBinId },
        extra: line.receivedQtyBase ?? ZERO,
      })),
    );
    const arrive = await this.returnBins(tx, original.sourceWarehouseId, lines);
    const baseUnits = await this.baseUnitsOf(
      tx,
      lines.map((line) => line.productId),
    );
    return this.pushInTx(tx, ctx, {
      sourceWarehouseId: original.destWarehouseId,
      destWarehouseId: original.sourceWarehouseId,
      note,
      returning: true,
      lines: lines.map((line) => {
        const binId = leave.get(line.id);
        const toBinId = arrive.get(line.id);
        if (binId === undefined || toBinId === undefined) {
          throw new Error(`transfer line ${line.id} has no shelf to go back to`);
        }
        return {
          productUnitId: baseUnitOf(baseUnits, line.productId).unitId,
          qty: line.receivedQtyBase ?? ZERO,
          binId,
          toBinId,
        };
      }),
    });
  }

  /**
   * A received push edited in place (ADR-0432): only the difference moves, under the push's own
   * number — from the destination back to the source's shelf, or from that shelf on to the
   * destination — and its lines say what it holds now. A product it did not carry gets a line of its
   * own. The ledger dates the difference by today; the document keeps its days. No scope check here:
   * the caller's document is the authorisation, and holds the history of who changed what.
   */
  async revisePushInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    changes: readonly PushRevisionLine[],
  ): Promise<void> {
    const header = await this.lockHeader(tx, id);
    if (header.origin !== 'PUSH' || header.status !== 'RECEIVED') {
      throw new AppError('DOC_STATE_INVALID', `transfer ${id} is not a received push`, {
        status: header.status,
      });
    }
    const productIds = changes.map((change) => change.productId);
    if (changes.length === 0 || new Set(productIds).size !== changes.length) {
      throw new Error(`transfer ${id}: an edit names each changed product once`);
    }
    await this.assertBinsIn(
      tx,
      header.sourceWarehouseId,
      changes.map((change) => change.sourceBinId),
    );
    const baseUnits = await this.baseUnitsOf(tx, productIds);
    const dest = await this.org.getWarehouse(header.destWarehouseId, tx);
    const known = new Set((await this.linesOf(tx, id)).map((line) => line.productId));
    const added = changes.filter((change) => !known.has(change.productId));
    if (added.length > 0) {
      // What it first sent of them is nothing; the edit below brings the quantity.
      await tx.insert(transferLines).values(
        added.map((change) => {
          const unit = baseUnitOf(baseUnits, change.productId);
          return {
            transferId: id,
            productId: change.productId,
            requestUnitId: unit.unitId,
            requestFactor: unit.factorToBase,
            requestedQty: ZERO,
            shippedQtyBase: ZERO,
            receivedQtyBase: ZERO,
            unrequested: true,
          };
        }),
      );
    }
    const lines = await this.linesOf(tx, id);
    const lineOfProduct = new Map(lines.map((line) => [line.productId, line]));
    const arrivals = await this.destinationBins(tx, dest, lines);
    const legs = await this.posting.nextTransferEditLegs(
      tx,
      changes.flatMap((change) => lineOfProduct.get(change.productId)?.id ?? []),
    );
    const movements: Movement[] = [];
    const after: { id: number; productId: number; before: string; after: string }[] = [];
    for (const change of changes) {
      const line = lineOfProduct.get(change.productId);
      const leg = line && legs.get(line.id);
      if (!line || leg === undefined) throw new Error(`transfer ${id} lost a line`);
      if (leg >= TRANSFER_EDIT_LEGS.last) {
        throw invalid('lines', 'edits', `line ${line.id} was edited too many times`);
      }
      const held = line.receivedQtyBase ?? ZERO;
      // A push corrected before ADR-0432 by pushes of their own may hold less than comes back.
      const next = Decimal.max(held.plus(change.delta), ZERO);
      const unit = baseUnitOf(baseUnits, change.productId);
      const floor = arrivals.get(change.productId) ?? null;
      const source = [header.sourceWarehouseId, change.sourceBinId] as const;
      const hall = [dest.id, line.toBinId ?? floor] as const;
      const [from, to] = change.delta.isNegative() ? [hall, source] : [source, hall];
      const qty = change.delta.abs();
      movements.push(
        legOf(header, line, unit, 'TRANSFER_OUT', leg, from[0], from[1], qty.negated()),
        legOf(header, line, unit, 'TRANSFER_IN', leg + 1, to[0], to[1], qty),
      );
      await tx
        .update(transferLines)
        .set({
          receivedQtyBase: next,
          toBinId: hall[1],
          fromBinId: line.fromBinId ?? change.sourceBinId,
          updatedAt: sql`now()`,
        })
        .where(eq(transferLines.id, line.id));
      after.push({
        id: line.id,
        productId: line.productId,
        before: held.toFixed(),
        after: next.toFixed(),
      });
    }
    await this.posting.post(tx, ctx, {
      docs: [
        {
          docType: 'TR',
          docId: id,
          expectedStatus: 'RECEIVED',
          nextStatus: 'RECEIVED',
          partial: true,
        },
      ],
      movements,
    });
    await this.audit.record(tx, ctx, {
      action: 'REVISE',
      entity: 'transfers',
      entityId: id,
      after: { number: header.number, lines: after },
    });
  }

  /** The header and lines of a new transfer, checked (every origin); the caller checked the scope. */
  private async insertTransfer(
    tx: Tx,
    ctx: AuthContext,
    input: TransferInput,
    homeRule = true,
  ): Promise<TransferRow> {
    if (input.sourceWarehouseId === input.destWarehouseId) {
      throw invalid('destWarehouseId', 'different', 'the destination differs from the source');
    }
    if ((input.lines?.length ?? 0) > MAX_TRANSFER_LINES) {
      throw invalid('lines', 'max', `at most ${MAX_TRANSFER_LINES} lines`);
    }
    if (input.requestId !== undefined && input.origin !== 'REQUEST') {
      throw invalid('requestId', 'origin', 'only a request has groups');
    }
    for (const warehouseId of [input.sourceWarehouseId, input.destWarehouseId]) {
      const warehouse = await this.org.getWarehouse(warehouseId, tx);
      if (!TRANSFER_KINDS.includes(warehouse.kind)) {
        throw new AppError(
          'WAREHOUSE_KIND_NOT_ALLOWED',
          `no transfers with a ${warehouse.kind} warehouse`,
          { kind: warehouse.kind },
        );
      }
    }
    let requestId: number | null = null;
    if (input.requestId !== undefined) {
      const [request] = await tx
        .select()
        .from(transferRequests)
        .where(eq(transferRequests.id, input.requestId));
      if (!request) throw notFound('transfer request', input.requestId);
      if (request.destWarehouseId !== input.destWarehouseId) {
        throw invalid('destWarehouseId', 'request', 'the destination of the request');
      }
      if (request.status !== 'DRAFT') {
        throw new AppError('DOC_STATE_INVALID', `request ${request.id} is ${request.status}`, {
          status: request.status,
        });
      }
      requestId = request.id;
    } else if (input.origin === 'REQUEST') {
      const [request] = await tx
        .insert(transferRequests)
        .values({
          destWarehouseId: input.destWarehouseId,
          note: optionalText(input.note) ?? null,
          createdBy: actorUserId(ctx),
        })
        .returning();
      if (!request) throw new Error('transfer request insert returned no row');
      requestId = request.id;
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'transfer_requests',
        entityId: request.id,
        after: request,
      });
    }
    const [header] = await tx
      .insert(transfers)
      .values({
        origin: input.origin,
        requestId,
        sourceWarehouseId: input.sourceWarehouseId,
        destWarehouseId: input.destWarehouseId,
        note: optionalText(input.note) ?? null,
        createdBy: actorUserId(ctx),
      })
      .returning();
    if (!header) throw new Error('transfer insert returned no row');
    await this.insertLines(tx, header, input.lines ?? [], homeRule);
    await this.audit.record(tx, ctx, {
      action: 'CREATE',
      entity: 'transfers',
      entityId: header.id,
      after: header,
    });
    return header;
  }

  update(ctx: AuthContext, id: number, patch: { note?: string | null }): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockDraft(tx, ctx, id);
      await tx
        .update(transfers)
        .set({
          ...(patch.note === undefined ? {} : { note: optionalText(patch.note) ?? null }),
          updatedAt: sql`now()`,
        })
        .where(eq(transfers.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'transfers',
        entityId: id,
        before: header,
        after: patch,
      });
      return this.get(id, tx);
    });
  }

  addLine(ctx: AuthContext, id: number, line: TransferLineInput): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockDraft(tx, ctx, id);
      const [count] = await tx
        .select({ count: sql<string>`count(*)` })
        .from(transferLines)
        .where(eq(transferLines.transferId, id));
      if (Number.parseInt(count?.count ?? '0', 10) >= MAX_TRANSFER_LINES) {
        throw invalid('lines', 'max', `at most ${MAX_TRANSFER_LINES} lines`);
      }
      await this.insertLines(tx, header, [line]);
      await this.touch(tx, id);
      return this.get(id, tx);
    });
  }

  updateLine(
    ctx: AuthContext,
    lineId: number,
    patch: { productUnitId?: number; qty?: Decimal },
  ): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const { header, line } = await this.lockLine(tx, ctx, lineId);
      const unitId = patch.productUnitId ?? line.requestUnitId;
      const qty = patch.qty ?? line.requestedQty;
      if (!qty.gt(0)) throw invalid('qty', 'min', 'a positive quantity');
      const converted = await this.units.toBase(unitId, qty, tx);
      if (converted.productId !== line.productId) {
        throw invalid('productUnitId', 'product', 'a unit of the line’s product');
      }
      await tx
        .update(transferLines)
        .set({
          requestUnitId: unitId,
          requestFactor: converted.factorSnapshot,
          requestedQty: qty,
          updatedAt: sql`now()`,
        })
        .where(eq(transferLines.id, lineId));
      await this.touch(tx, header.id);
      return this.get(header.id, tx);
    });
  }

  /**
   * A draft's line goes by its owner side; an unrequested line found while counting goes by the
   * destination while the group is still SHIPPED (ADR-0116 #5).
   */
  removeLine(ctx: AuthContext, lineId: number): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const { header, line } = await this.lockLine(tx, ctx, lineId, 'any');
      if (line.unrequested && header.status === 'SHIPPED') {
        this.scope.assertCanWriteWarehouse(ctx, header.destWarehouseId);
      } else {
        this.scope.assertCanWriteWarehouse(ctx, ownerSide(header));
        assertStatus(header, 'DRAFT', []);
      }
      await tx.delete(transferLines).where(eq(transferLines.id, lineId));
      await this.touch(tx, header.id);
      return this.get(header.id, tx);
    });
  }

  /** DRAFT → REQUESTED by the destination: the request gets its number (ADR-0035 #3). */
  request(ctx: AuthContext, id: number): Promise<TransferDetail> {
    return inTransaction(this.db, (tx) => this.requestInTx(tx, ctx, id));
  }

  async requestInTx(tx: Tx, ctx: AuthContext, id: number): Promise<TransferDetail> {
    {
      const header = await this.lockDraft(tx, ctx, id);
      if (header.origin !== 'REQUEST') {
        throw invalid('origin', 'request', 'a push is shipped by its sender, not requested');
      }
      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw invalid('lines', 'empty', 'a transfer needs at least one line');
      await this.locations.assertMayReceive(
        tx,
        header.destWarehouseId,
        lines.map((line) => line.productId),
      );
      // A request taken back for editing is sent again under its number (ADR-0046).
      const number = header.number ?? (await this.allocateNumber(tx));
      await tx
        .update(transfers)
        .set({
          number,
          status: 'REQUESTED',
          requestedAt: sql`now()`,
          requestedBy: actorUserId(ctx),
          updatedAt: sql`now()`,
        })
        .where(eq(transfers.id, id));
      await this.audit.record(tx, ctx, {
        action: 'REQUEST',
        entity: 'transfers',
        entityId: id,
        before: header,
        after: { number },
      });
      await this.refreshRequestStatus(tx, header.requestId);
      return this.get(id, tx);
    }
  }

  /**
   * REQUESTED → DRAFT by the destination, which edits the request and sends it again under the same
   * number (ADR-0046). The header lock is the one shipping takes first, so of a shipment and a
   * take-back exactly one wins; pressed twice, the draft is answered as it is.
   */
  reopen(ctx: AuthContext, id: number): Promise<TransferDetail> {
    return inTransaction(this.db, (tx) => this.reopenInTx(tx, ctx, id));
  }

  async reopenInTx(tx: Tx, ctx: AuthContext, id: number): Promise<TransferDetail> {
    {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, ownerSide(header));
      if (header.status === 'DRAFT' && header.number !== null) return this.get(id, tx);
      if (header.origin !== 'REQUEST' || header.status !== 'REQUESTED') {
        throw new AppError('DOC_STATE_INVALID', `transfer ${id} is ${header.status}`, {
          status: header.status,
        });
      }
      await tx
        .update(transfers)
        .set({ status: 'DRAFT', requestedAt: null, requestedBy: null, updatedAt: sql`now()` })
        .where(eq(transfers.id, id));
      await this.audit.record(tx, ctx, {
        action: 'RETURN',
        entity: 'transfers',
        entityId: id,
        before: header,
        after: { status: 'DRAFT', number: header.number },
      });
      await this.refreshRequestStatus(tx, header.requestId);
      return this.get(id, tx);
    }
  }

  /**
   * The source ships a request (REQUESTED) or its own push (DRAFT): every shipped line leaves its
   * shelf for TRANSIT (legs 1 and 2). A push is numbered here.
   */
  ship(
    ctx: AuthContext,
    id: number,
    counts: readonly TransferCount[] = [],
  ): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.sourceWarehouseId);
      await this.shipInTx(tx, ctx, header, counts);
      return this.get(id, tx);
    });
  }

  /**
   * Ships a locked header: the lines leave their shelves for TRANSIT and the number is drawn. The
   * caller checked the scope, or a stage's right stands for it (`pushInTx`, ADR-0125).
   */
  private async shipInTx(
    tx: Tx,
    ctx: AuthContext,
    header: TransferRow,
    counts: readonly TransferCount[],
    homeRule = true,
  ): Promise<void> {
    {
      const id = header.id;
      const expected: TransferStatus = header.origin === 'REQUEST' ? 'REQUESTED' : 'DRAFT';
      assertStatus(header, expected, ['SHIPPED', 'RECEIVED']);
      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw invalid('lines', 'empty', 'a transfer needs at least one line');
      const byLine = countsByLine(lines, counts);
      const source = await this.org.getWarehouse(header.sourceWarehouseId, tx);
      const suggested = await this.sourceBins(tx, source, lines);

      const plan: LineUpdate[] = [];
      for (const line of lines) {
        const count = byLine.get(line.id);
        const qtyBase =
          count?.qty === undefined
            ? line.requestedQty.times(line.requestFactor)
            : await this.countToBase(tx, line, count);
        const binId = count?.binId ?? suggested.get(line.productId) ?? null;
        if (qtyBase.gt(0) && binId === null) {
          throw invalid(`lines.${line.id}.binId`, 'required', 'scan the shelf the goods leave');
        }
        plan.push({ id: line.id, qtyBase, binId: qtyBase.gt(0) ? binId : null });
      }
      const shipped = plan.filter((entry) => entry.qtyBase.gt(0));
      if (shipped.length === 0) {
        throw new AppError('TRANSFER_NOTHING_SHIPPED', `transfer ${id} ships nothing`);
      }
      await this.assertBinsIn(
        tx,
        source.id,
        shipped.map((entry) => entry.binId),
      );
      const lineById = new Map(lines.map((line) => [line.id, line]));
      const productIds = shipped.map((entry) => lineOf(lineById, entry.id).productId);
      if (homeRule) {
        await this.locations.assertMayReceive(tx, header.destWarehouseId, productIds);
      }

      const transit = await this.org.getTransitWarehouse(tx);
      const transitBin = await this.bins.systemBin(transit.id, 'TRANSIT', tx);
      const baseUnits = await this.baseUnitsOf(tx, productIds);
      await this.updateLines(tx, plan, 'ship');
      const movements = shipped.flatMap((entry): Movement[] => {
        const line = lineOf(lineById, entry.id);
        const unit = baseUnitOf(baseUnits, line.productId);
        return [
          legOf(
            header,
            line,
            unit,
            'TRANSFER_OUT',
            1,
            source.id,
            entry.binId,
            entry.qtyBase.negated(),
          ),
          legOf(header, line, unit, 'TRANSFER_IN', 2, transit.id, transitBin.id, entry.qtyBase),
        ];
      });
      const result = await this.posting.post(tx, ctx, {
        docs: [
          {
            docType: 'TR',
            docId: id,
            expectedStatus: expected,
            nextStatus: 'SHIPPED',
            allocateNumber: header.number === null,
          },
        ],
        movements,
      });
      await this.audit.record(tx, ctx, {
        action: 'SHIP',
        entity: 'transfers',
        entityId: id,
        before: { status: header.status, number: header.number },
        after: {
          number: result.numbers.get(id) ?? header.number,
          lines: plan.map((entry) => ({
            id: entry.id,
            shippedQtyBase: entry.qtyBase.toFixed(),
            fromBinId: entry.binId,
          })),
        },
      });
      await this.refreshRequestStatus(tx, header.requestId);
    }
  }

  /**
   * The destination receives a shipped PUSH in one step: TRANSIT empties (leg 3), the goods arrive
   * (leg 4), a shortfall returns to the sender's shelf (leg 6) and a surplus leaves the sender's
   * stock for the destination (legs 5 and 6). The home rule is never checked here (ADR-0035 #6).
   * A request is counted by the destination and confirmed by the source instead (ADR-0116 #6).
   */
  receive(
    ctx: AuthContext,
    id: number,
    counts: readonly TransferCount[] = [],
  ): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.destWarehouseId);
      if (header.origin === 'REQUEST' && header.status !== 'RECEIVED') {
        throw new AppError(
          'DOC_STATE_INVALID',
          `transfer ${id} is a request: it is counted, then confirmed`,
          {
            status: header.status,
          },
        );
      }
      await this.receiveInTx(tx, ctx, header, counts);
      return this.get(id, tx);
    });
  }

  /** Receives a locked SHIPPED push in one step; the caller checked the scope (or `pushInTx`). */
  private async receiveInTx(
    tx: Tx,
    ctx: AuthContext,
    header: TransferRow,
    counts: readonly TransferCount[],
  ): Promise<void> {
    assertStatus(header, 'SHIPPED', ['RECEIVED']);
    const lines = await this.linesOf(tx, header.id);
    const byLine = countsByLine(lines, counts);
    const dest = await this.org.getWarehouse(header.destWarehouseId, tx);
    const suggested = await this.destinationBins(tx, dest, lines);

    const plan: LineUpdate[] = [];
    for (const line of lines) {
      const count = byLine.get(line.id);
      const shipped = line.shippedQtyBase ?? ZERO;
      const qtyBase = count?.qty === undefined ? shipped : await this.countToBase(tx, line, count);
      const binId = count?.binId ?? suggested.get(line.productId) ?? null;
      plan.push({ id: line.id, qtyBase, binId: qtyBase.gt(0) ? binId : null });
    }
    await this.postReceiveInTx(tx, ctx, header, lines, plan, dest);
  }

  /**
   * The destination's counts on a shipped request (ADR-0116 #4), saved line by line as they are
   * typed or scanned: the quantity in any current unit (0 = «ирээгүй»), and the shelf the goods
   * were put on when one was scanned. Saved until the count is finished; a group sent back by the
   * source is counted again over the saved counts.
   */
  saveCounts(
    ctx: AuthContext,
    id: number,
    entries: readonly TransferCountEntry[],
  ): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.destWarehouseId);
      this.assertCounting(header);
      const lines = await this.linesOf(tx, id);
      const byLine = countsByLine(lines, entries);
      const lineById = new Map(lines.map((line) => [line.id, line]));
      const plan: LineUpdate[] = [];
      for (const [lineId, entry] of byLine) {
        const line = lineOf(lineById, lineId);
        const qtyBase = await this.countToBase(tx, line, entry);
        plan.push({ id: lineId, qtyBase, binId: entry.binId ?? line.toBinId });
      }
      await this.assertBinsIn(
        tx,
        header.destWarehouseId,
        plan.map((entry) => entry.binId),
      );
      await this.updateLines(tx, plan, 'count');
      await this.touch(tx, id);
      return this.get(id, tx);
    });
  }

  /**
   * A product found at the destination that was not asked for (ADR-0116 #5): a line with nothing
   * requested or shipped, counted at once; the confirmation takes it from the sender's stock as a
   * surplus (legs 5 and 6).
   */
  addCountLine(ctx: AuthContext, id: number, input: UnrequestedLineInput): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.destWarehouseId);
      this.assertCounting(header);
      if (input.qty.isNegative()) throw invalid('qty', 'min', 'never negative');
      const converted = await this.units.toBase(input.productUnitId, input.qty, tx);
      if (converted.productId !== input.productId) {
        throw invalid('productUnitId', 'product', 'a unit of the product');
      }
      const lines = await this.linesOf(tx, id);
      if (lines.length >= MAX_TRANSFER_LINES) {
        throw invalid('lines', 'max', `at most ${MAX_TRANSFER_LINES} lines`);
      }
      if (lines.some((line) => line.productId === input.productId && line.lotId === null)) {
        throw new AppError('DUPLICATE_VALUE', 'the product is already on the transfer', {
          field: 'productId',
        });
      }
      await tx.insert(transferLines).values({
        transferId: id,
        productId: converted.productId,
        requestUnitId: converted.unitId,
        requestFactor: converted.factorSnapshot,
        requestedQty: ZERO,
        shippedQtyBase: ZERO,
        countedQtyBase: converted.qtyBase,
        countedAt: sql`now()`,
        unrequested: true,
      });
      await this.touch(tx, id);
      return this.get(id, tx);
    });
  }

  /**
   * SHIPPED → COUNTED by the destination (ADR-0116 #4): every line counted or marked «ирээгүй»;
   * the source then sees the differences and confirms. Pressed again on a counted group, it
   * answers the group as it is.
   */
  finishCount(ctx: AuthContext, id: number): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.destWarehouseId);
      if (header.status === 'COUNTED') return this.get(id, tx);
      this.assertCounting(header);
      const lines = await this.linesOf(tx, id);
      const uncounted = lines.filter((line) => line.countedQtyBase === null).length;
      if (uncounted > 0) {
        throw new AppError('TRANSFER_LINES_UNCOUNTED', `transfer ${id} has uncounted lines`, {
          count: uncounted,
        });
      }
      await tx
        .update(transfers)
        .set({
          status: 'COUNTED',
          countedAt: sql`now()`,
          countedBy: actorUserId(ctx),
          countReturnReason: null,
          updatedAt: sql`now()`,
        })
        .where(eq(transfers.id, id));
      await this.audit.record(tx, ctx, {
        action: 'SUBMIT',
        entity: 'transfers',
        entityId: id,
        before: { status: header.status },
        after: {
          status: 'COUNTED',
          lines: lines.map((line) => ({
            id: line.id,
            countedQtyBase: line.countedQtyBase?.toFixed() ?? null,
            unrequested: line.unrequested,
          })),
        },
      });
      await this.refreshRequestStatus(tx, header.requestId);
      return this.get(id, tx);
    });
  }

  /**
   * COUNTED → SHIPPED by the source, with a reason (ADR-0116 #6): the destination counts again
   * over its saved counts. Pressed again on the returned group, it answers the group as it is.
   */
  returnCount(ctx: AuthContext, id: number, reason: string): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.sourceWarehouseId);
      if (header.status === 'SHIPPED' && header.countReturnReason !== null) {
        return this.get(id, tx);
      }
      assertStatus(header, 'COUNTED', ['RECEIVED']);
      const text = optionalText(reason);
      if (!text) throw invalid('reason', 'required', 'why the count goes back');
      await tx
        .update(transfers)
        .set({
          status: 'SHIPPED',
          countedAt: null,
          countedBy: null,
          countReturnReason: text,
          updatedAt: sql`now()`,
        })
        .where(eq(transfers.id, id));
      await this.audit.record(tx, ctx, {
        action: 'RETURN',
        entity: 'transfers',
        entityId: id,
        before: { status: header.status, countedAt: header.countedAt },
        after: { status: 'SHIPPED', reason: text },
      });
      await this.refreshRequestStatus(tx, header.requestId);
      return this.get(id, tx);
    });
  }

  /**
   * COUNTED → RECEIVED by the source (ADR-0116 #6): the receipt is posted with what the
   * destination counted — the legs of ADR-0035 #4, a shortfall back onto the sender's shelf, a
   * surplus and every unrequested line out of the sender's stock.
   */
  confirm(ctx: AuthContext, id: number): Promise<TransferDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lockHeader(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, header.sourceWarehouseId);
      assertStatus(header, 'COUNTED', ['RECEIVED']);
      const lines = await this.linesOf(tx, id);
      const dest = await this.org.getWarehouse(header.destWarehouseId, tx);
      const suggested = await this.destinationBins(tx, dest, lines);
      const plan: LineUpdate[] = lines.map((line) => {
        if (line.countedQtyBase === null) {
          throw new Error(`transfer line ${line.id} is not counted`);
        }
        const binId = line.toBinId ?? suggested.get(line.productId) ?? null;
        return {
          id: line.id,
          qtyBase: line.countedQtyBase,
          binId: line.countedQtyBase.gt(0) ? binId : null,
        };
      });
      await this.postReceiveInTx(tx, ctx, header, lines, plan, dest);
      await this.refreshRequestStatus(tx, header.requestId);
      return this.get(id, tx);
    });
  }

  /** The receive legs and the posting shared by a push's receipt and a request's confirmation. */
  private async postReceiveInTx(
    tx: Tx,
    ctx: AuthContext,
    header: TransferRow,
    lines: readonly TransferLineRow[],
    plan: readonly LineUpdate[],
    dest: Warehouse,
  ): Promise<void> {
    await this.assertBinsIn(
      tx,
      dest.id,
      plan.flatMap((entry) => (entry.qtyBase.gt(0) ? [entry.binId] : [])),
    );
    const lineById = new Map(lines.map((line) => [line.id, line]));
    const transit = await this.org.getTransitWarehouse(tx);
    const transitBin = await this.bins.systemBin(transit.id, 'TRANSIT', tx);
    const returnBins = await this.returnBins(tx, header.sourceWarehouseId, lines);
    const surplus = plan.flatMap((entry) => {
      const line = lineOf(lineById, entry.id);
      const extra = entry.qtyBase.minus(line.shippedQtyBase ?? ZERO);
      return extra.gt(0) ? [{ line, extra }] : [];
    });
    const surplusBins = await this.surplusBins(tx, header.sourceWarehouseId, surplus);
    const baseUnits = await this.baseUnitsOf(
      tx,
      lines.map((line) => line.productId),
    );

    const movements: Movement[] = [];
    for (const entry of plan) {
      const line = lineOf(lineById, entry.id);
      const unit = baseUnitOf(baseUnits, line.productId);
      for (const leg of transferReceiveLegs(line.shippedQtyBase ?? ZERO, entry.qtyBase)) {
        const [warehouseId, binId] =
          leg.place === 'TRANSIT'
            ? [transit.id, transitBin.id]
            : leg.place === 'DESTINATION'
              ? [dest.id, entry.binId]
              : [
                  header.sourceWarehouseId,
                  leg.movementType === 'TRANSFER_IN'
                    ? returnBins.get(line.id)
                    : surplusBins.get(line.id),
                ];
        movements.push(
          legOf(header, line, unit, leg.movementType, leg.leg, warehouseId, binId ?? null, leg.qty),
        );
      }
    }
    await this.updateLines(tx, plan, 'receive');
    await this.posting.post(tx, ctx, {
      docs: [
        {
          docType: 'TR',
          docId: header.id,
          expectedStatus: header.status,
          nextStatus: 'RECEIVED',
          allocateNumber: false,
        },
      ],
      movements,
    });
    await this.audit.record(tx, ctx, {
      action: 'RECEIVE',
      entity: 'transfers',
      entityId: header.id,
      before: { status: header.status },
      after: {
        lines: plan.map((entry) => ({
          id: entry.id,
          receivedQtyBase: entry.qtyBase.toFixed(),
          toBinId: entry.binId,
        })),
      },
    });
  }

  /** A request group being counted by the destination: SHIPPED, of origin REQUEST. */
  private assertCounting(header: TransferRow): void {
    if (header.origin !== 'REQUEST') {
      throw new AppError('DOC_STATE_INVALID', `transfer ${header.id} is a push: it is received`, {
        status: header.status,
      });
    }
    assertStatus(header, 'SHIPPED', ['COUNTED', 'RECEIVED']);
  }

  /**
   * A draft is cancelled by the side that created it; a request is withdrawn by the destination or
   * declined by the source, with a reason. A shipped transfer is never cancelled.
   */
  cancel(ctx: AuthContext, id: number, reason?: string | null): Promise<TransferDetail> {
    return inTransaction(this.db, (tx) => this.cancelInTx(tx, ctx, id, reason));
  }

  async cancelInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    reason?: string | null,
  ): Promise<TransferDetail> {
    {
      const header = await this.lockHeader(tx, id);
      if (header.status === 'CANCELLED') return this.get(id, tx);
      if (header.status === 'DRAFT') {
        this.scope.assertCanWriteWarehouse(ctx, ownerSide(header));
      } else if (header.status === 'REQUESTED') {
        const destination = this.scope.canWriteWarehouse(ctx, header.destWarehouseId);
        if (!destination) {
          this.scope.assertCanWriteWarehouse(ctx, header.sourceWarehouseId);
          if (!optionalText(reason)) {
            throw invalid('reason', 'required', 'a declined request needs a reason');
          }
        }
      } else {
        throw new AppError('DOC_STATE_INVALID', `transfer ${id} is ${header.status}`, {
          status: header.status,
        });
      }
      await tx
        .update(transfers)
        .set({
          status: 'CANCELLED',
          cancelledAt: sql`now()`,
          cancelledBy: actorUserId(ctx),
          cancelReason: optionalText(reason) ?? null,
          updatedAt: sql`now()`,
        })
        .where(eq(transfers.id, id));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'transfers',
        entityId: id,
        before: header,
        after: { reason: optionalText(reason) ?? null },
      });
      await this.refreshRequestStatus(tx, header.requestId);
      return this.get(id, tx);
    }
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<TransferDetail> {
    const [header] = await executor.select().from(transfers).where(eq(transfers.id, id));
    if (!header) throw notFound('transfer', id);
    const lines = await this.linesOf(executor, id);
    return { ...headerView(header), lines: await this.describe(executor, header, lines) };
  }

  /**
   * The received pushes a document noted with its own number (ADR-0125: a transfer order's goods,
   * one push per source warehouse), oldest first. A correction's pushes carry another note
   * (ADR-0314), so they are never among these.
   */
  async pushesNoted(note: string, executor: Db | Tx = this.db): Promise<TransferDetail[]> {
    const headers = await executor
      .select()
      .from(transfers)
      .where(
        and(
          eq(transfers.origin, 'PUSH'),
          eq(transfers.status, 'RECEIVED'),
          eq(transfers.note, note),
        ),
      )
      .orderBy(transfers.id);
    const result: TransferDetail[] = [];
    for (const header of headers) {
      const lines = await this.linesOf(executor, header.id);
      result.push({ ...headerView(header), lines: await this.describe(executor, header, lines) });
    }
    return result;
  }

  /** A transfer by its number, or null. */
  async findByNumber(number: string, executor: Db | Tx = this.db): Promise<TransferDetail | null> {
    const [header] = await executor.select().from(transfers).where(eq(transfers.number, number));
    return header ? this.get(header.id, executor) : null;
  }

  async list(
    ctx: AuthContext,
    query: TransferQuery,
  ): Promise<{ data: TransferSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    if (query.warehouseId === undefined && query.direction && ctx.writableWarehouseIds !== null) {
      // A direction alone: the warehouses the caller writes for (ADR-0047 #7).
      const mine = [...ctx.writableWarehouseIds];
      const side =
        query.direction === 'INCOMING' ? transfers.destWarehouseId : transfers.sourceWarehouseId;
      filters.push(mine.length > 0 ? inArray(side, mine) : sql`false`);
    }
    if (query.warehouseId !== undefined) {
      const side =
        query.direction === 'INCOMING'
          ? eq(transfers.destWarehouseId, query.warehouseId)
          : query.direction === 'OUTGOING'
            ? eq(transfers.sourceWarehouseId, query.warehouseId)
            : or(
                eq(transfers.destWarehouseId, query.warehouseId),
                eq(transfers.sourceWarehouseId, query.warehouseId),
              );
      if (side) filters.push(side);
    }
    if (query.status) filters.push(eq(transfers.status, query.status));
    if (query.requestId !== undefined) filters.push(eq(transfers.requestId, query.requestId));
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(transfers.id, after.id));
    const rows = await this.db
      .select({
        id: transfers.id,
        number: transfers.number,
        origin: transfers.origin,
        status: transfers.status,
        requestId: transfers.requestId,
        sourceWarehouseId: transfers.sourceWarehouseId,
        destWarehouseId: transfers.destWarehouseId,
        requestedAt: transfers.requestedAt,
        shippedAt: transfers.shippedAt,
        receivedAt: transfers.receivedAt,
        createdAt: transfers.createdAt,
        // Spelled out: a single-table select leaves columns unqualified (see ReceiptsService.list).
        lineCount: sql<string>`(SELECT count(*) FROM transfer_lines l WHERE l.transfer_id = transfers.id)`,
      })
      .from(transfers)
      .where(and(...filters))
      .orderBy(desc(transfers.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    return {
      data: page.data.map((row) => ({ ...row, lineCount: Number.parseInt(row.lineCount, 10) })),
      nextCursor: page.nextCursor,
    };
  }

  // -------------------------------------------------------------------------------------------

  /** A line of a draft the caller has locked: a positive quantity, the home rule, one per product. */
  async addLineInTx(
    tx: Tx,
    header: { id: number; destWarehouseId: number },
    input: TransferLineInput,
  ): Promise<void> {
    return this.insertLines(tx, header, [input]);
  }

  /** The lines of a new or a draft transfer, checked together and written in the order given. */
  private async insertLines(
    tx: Tx,
    header: { id: number; destWarehouseId: number },
    inputs: readonly TransferLineInput[],
    homeRule = true,
  ): Promise<void> {
    if (inputs.length === 0) return;
    if (inputs.some((input) => !input.qty.gt(0))) {
      throw invalid('qty', 'min', 'a positive quantity');
    }
    const converted = await this.units.toBaseMany(
      inputs.map((input) => ({ unitId: input.productUnitId, qty: input.qty })),
      tx,
    );
    const productIds = converted.map((line) => line.productId);
    if (homeRule) {
      await this.locations.assertMayReceive(tx, header.destWarehouseId, productIds);
    }
    const existing = await tx
      .select({ id: transferLines.id })
      .from(transferLines)
      .where(
        and(
          eq(transferLines.transferId, header.id),
          idIn(transferLines.productId, productIds),
          isNull(transferLines.lotId),
        ),
      )
      .limit(1);
    if (existing.length > 0 || new Set(productIds).size !== productIds.length) {
      throw invalid('productUnitId', 'duplicate', 'the product is already on the transfer');
    }
    await tx.insert(transferLines).values(
      converted.map((line, index) => ({
        transferId: header.id,
        productId: line.productId,
        requestUnitId: line.unitId,
        requestFactor: line.factorSnapshot,
        requestedQty: inputs[index]?.qty ?? line.qtyBase,
      })),
    );
  }

  /** A counted quantity in base units: exact in its unit, and a unit of the line's product. */
  private async countToBase(tx: Tx, line: TransferLineRow, count: TransferCount): Promise<Decimal> {
    const qty = count.qty ?? ZERO;
    if (qty.isNegative()) throw invalid(`lines.${line.id}.qty`, 'min', 'never negative');
    if (qty.isZero()) return ZERO;
    const converted = await this.units.toBase(count.productUnitId ?? line.requestUnitId, qty, tx);
    if (converted.productId !== line.productId) {
      throw invalid(`lines.${line.id}.productUnitId`, 'product', 'a unit of the line’s product');
    }
    return converted.qtyBase;
  }

  /** The shelf a product leaves from (see `sourceBinsOf`). */
  private sourceBins(
    executor: Db | Tx,
    warehouse: Warehouse,
    lines: readonly TransferLineRow[],
  ): Promise<Map<number, number>> {
    return this.sourceBinsOf(
      executor,
      warehouse,
      lines.map((line) => line.productId),
    );
  }

  /**
   * The shelf each product leaves a warehouse from, so that nobody scans one (owner 2026-12-16:
   * no shelf in a transfer at all): its fixed shelf; at a store the sales floor; else the sellable
   * shelf holding the most of it; else the warehouse's RECEIVING (negative stock is allowed,
   * ADR-0341).
   */
  async sourceBinsOf(
    executor: Db | Tx,
    warehouse: Warehouse,
    productIds: readonly number[],
  ): Promise<Map<number, number>> {
    const fixed = await this.locations.defaultBinOf(warehouse.id, productIds, executor);
    if (warehouse.kind === 'STORE') {
      const floor = await this.bins.systemBin(warehouse.id, 'SALESFLOOR', executor);
      return new Map(productIds.map((id) => [id, fixed.get(id) ?? floor.id]));
    }
    const missing = [...new Set(productIds.filter((id) => !fixed.has(id)))];
    if (missing.length === 0) return fixed;
    const held = await executor
      .select({ binId: binStock.binId, productId: binStock.productId, onHand: binStock.onHand })
      .from(binStock)
      .innerJoin(bins, eq(bins.id, binStock.binId))
      .where(
        and(
          eq(binStock.warehouseId, warehouse.id),
          inArray(binStock.productId, missing),
          isNull(binStock.lotId),
          isNull(bins.archivedAt),
          eq(bins.status, 'ACTIVE'),
          inArray(bins.type, [...SELLABLE_BIN_TYPES]),
        ),
      );
    const most = new Map<number, { binId: number; onHand: Decimal }>();
    for (const row of held) {
      const best = most.get(row.productId);
      if (best === undefined || row.onHand.gt(best.onHand)) most.set(row.productId, row);
    }
    const receiving = await this.bins.systemBin(warehouse.id, 'RECEIVING', executor);
    return new Map(
      productIds.map((id) => [id, fixed.get(id) ?? most.get(id)?.binId ?? receiving.id]),
    );
  }

  /** Where goods arrive: the store's sales floor, else the fixed shelf, else RECEIVING. */
  private async destinationBins(
    executor: Db | Tx,
    warehouse: Warehouse,
    lines: readonly TransferLineRow[],
  ): Promise<Map<number, number>> {
    const productIds = lines.map((line) => line.productId);
    if (warehouse.kind === 'STORE') {
      const floor = await this.bins.systemBin(warehouse.id, 'SALESFLOOR', executor);
      return new Map(productIds.map((id) => [id, floor.id]));
    }
    const fixed = await this.locations.defaultBinOf(warehouse.id, productIds, executor);
    const receiving = await this.bins.systemBin(warehouse.id, 'RECEIVING', executor);
    return new Map(productIds.map((id) => [id, fixed.get(id) ?? receiving.id]));
  }

  /** A shortfall returns to the line's source shelf, or to RECEIVING if that shelf was archived. */
  private async returnBins(
    tx: Tx,
    sourceWarehouseId: number,
    lines: readonly TransferLineRow[],
  ): Promise<Map<number, number>> {
    const fromIds = [
      ...new Set(lines.flatMap((line) => (line.fromBinId === null ? [] : [line.fromBinId]))),
    ];
    const archived = new Set(
      (await this.bins.getMany(fromIds, tx)).filter((bin) => bin.archivedAt).map((bin) => bin.id),
    );
    const receiving = await this.bins.systemBin(sourceWarehouseId, 'RECEIVING', tx);
    return new Map(
      lines.map((line) => [
        line.id,
        line.fromBinId === null || archived.has(line.fromBinId) ? receiving.id : line.fromBinId,
      ]),
    );
  }

  /**
   * A surplus leaves the line's source shelf when it holds enough, else the sender's sellable bin
   * holding the most; when none holds enough the posting refuses with STOCK_INSUFFICIENT.
   */
  private async surplusBins(
    tx: Tx,
    sourceWarehouseId: number,
    surplus: readonly { line: TransferLineRow; extra: Decimal }[],
  ): Promise<Map<number, number>> {
    if (surplus.length === 0) return new Map();
    const stock = await tx
      .select({ binId: binStock.binId, productId: binStock.productId, onHand: binStock.onHand })
      .from(binStock)
      .innerJoin(bins, eq(bins.id, binStock.binId))
      .where(
        and(
          eq(binStock.warehouseId, sourceWarehouseId),
          inArray(binStock.productId, [...new Set(surplus.map(({ line }) => line.productId))]),
          isNull(binStock.lotId),
          isNull(bins.archivedAt),
          eq(bins.status, 'ACTIVE'),
          inArray(bins.type, [...SELLABLE_BIN_TYPES]),
        ),
      );
    const receiving = await this.bins.systemBin(sourceWarehouseId, 'RECEIVING', tx);
    const chosen = new Map<number, number>();
    for (const { line, extra } of surplus) {
      const held = stock.filter((row) => row.productId === line.productId);
      const own = held.find((row) => row.binId === line.fromBinId);
      const most = held.reduce<(typeof held)[number] | undefined>(
        (best, row) => (best === undefined || row.onHand.gt(best.onHand) ? row : best),
        undefined,
      );
      const binId =
        own && own.onHand.gte(extra)
          ? own.binId
          : most && most.onHand.gte(extra)
            ? most.binId
            : (line.fromBinId ?? most?.binId ?? receiving.id);
      chosen.set(line.id, binId);
    }
    return chosen;
  }

  /** Every bin must exist in the warehouse; archived and counted bins are refused by the posting. */
  private async assertBinsIn(
    tx: Tx,
    warehouseId: number,
    binIds: readonly (number | null)[],
  ): Promise<void> {
    const ids = [...new Set(binIds.filter((id): id is number => id !== null))];
    const found = new Map((await this.bins.getMany(ids, tx)).map((bin) => [bin.id, bin]));
    for (const id of ids) {
      const bin = found.get(id);
      if (!bin || bin.warehouseId !== warehouseId) {
        throw invalid('lines.binId', 'warehouse', 'a bin of the transfer’s warehouse');
      }
      if (bin.type === 'TRANSIT' || bin.type === 'CARGO') {
        throw invalid('lines.binId', 'type', 'a bin of the warehouse itself');
      }
    }
  }

  private async baseUnitsOf(tx: Tx, productIds: readonly number[]): Promise<Map<number, UnitInfo>> {
    return this.units.baseUnits([...new Set(productIds)], tx);
  }

  /** Writes shipped, counted or received quantities and bins, a chunk of lines per statement. */
  private async updateLines(
    tx: Tx,
    plan: readonly LineUpdate[],
    step: 'ship' | 'count' | 'receive',
  ): Promise<void> {
    for (let start = 0; start < plan.length; start += CHUNK) {
      const rows = sql.join(
        plan
          .slice(start, start + CHUNK)
          .map(
            (entry) =>
              sql`(${entry.id}::bigint, ${entry.qtyBase.toFixed()}::numeric, ${entry.binId}::bigint)`,
          ),
        sql`, `,
      );
      await tx.execute(
        step === 'ship'
          ? sql`UPDATE transfer_lines l SET shipped_qty_base = v.qty, from_bin_id = v.bin_id, updated_at = now()
                  FROM (VALUES ${rows}) AS v (id, qty, bin_id) WHERE l.id = v.id`
          : step === 'count'
            ? sql`UPDATE transfer_lines l SET counted_qty_base = v.qty, counted_at = now(), to_bin_id = v.bin_id, updated_at = now()
                  FROM (VALUES ${rows}) AS v (id, qty, bin_id) WHERE l.id = v.id`
            : sql`UPDATE transfer_lines l SET received_qty_base = v.qty, to_bin_id = v.bin_id, updated_at = now()
                  FROM (VALUES ${rows}) AS v (id, qty, bin_id) WHERE l.id = v.id`,
      );
    }
  }

  private async allocateNumber(tx: Tx): Promise<string> {
    const { rows } = await tx.execute<{ now: string | Date }>(sql`SELECT now() AS now`);
    const now = rows[0]?.now;
    const year = businessYear(now instanceof Date ? now : new Date(now ?? Date.now()));
    return formatDocNumber('TR', year, await this.numbering.next(tx, 'TR', year));
  }

  private async describe(
    executor: Db | Tx,
    header: TransferRow,
    lines: readonly TransferLineRow[],
  ): Promise<TransferLine[]> {
    if (lines.length === 0) return [];
    const productIds = [...new Set(lines.map((line) => line.productId))];
    const products = new Map(
      (await this.catalog.getMany(productIds, executor)).map((product) => [product.id, product]),
    );
    const units = await this.units.describe(
      [...new Set(lines.map((line) => line.requestUnitId))],
      executor,
    );
    const baseUnits = await this.units.baseUnits(productIds, executor);
    const suggestedFrom =
      header.status === 'DRAFT' || header.status === 'REQUESTED'
        ? await this.sourceBins(
            executor,
            await this.org.getWarehouse(header.sourceWarehouseId, executor),
            lines,
          )
        : new Map<number, number>();
    const suggestedTo =
      header.status === 'SHIPPED' || header.status === 'COUNTED'
        ? await this.destinationBins(
            executor,
            await this.org.getWarehouse(header.destWarehouseId, executor),
            lines,
          )
        : new Map<number, number>();
    const fromOf = (line: TransferLineRow) =>
      line.shippedQtyBase === null ? (suggestedFrom.get(line.productId) ?? null) : line.fromBinId;
    // The counted or received bin once set; while in transit the suggested one (ADR-0116 #4).
    const toOf = (line: TransferLineRow) => line.toBinId ?? suggestedTo.get(line.productId) ?? null;
    const binIds = [
      ...new Set(lines.flatMap((line) => [fromOf(line), toOf(line)]).filter((id) => id !== null)),
    ];
    const codes = new Map(
      (await this.bins.getMany(binIds, executor)).map((bin) => [bin.id, bin.code]),
    );
    return lines.map((line) => {
      const fromBinId = fromOf(line);
      const toBinId = toOf(line);
      const base = baseUnits.get(line.productId);
      return {
        id: line.id,
        productId: line.productId,
        productSku: products.get(line.productId)?.sku ?? '',
        productName: products.get(line.productId)?.name ?? '',
        requestUnitId: line.requestUnitId,
        unitName: units.get(line.requestUnitId)?.uomName ?? '',
        requestFactor: line.requestFactor,
        requestedQty: line.requestedQty,
        baseUnitId: base?.unitId ?? line.requestUnitId,
        baseUnitName: base?.uomName ?? '',
        shippedQtyBase: line.shippedQtyBase,
        countedQtyBase: line.countedQtyBase,
        countedAt: line.countedAt,
        unrequested: line.unrequested,
        receivedQtyBase: line.receivedQtyBase,
        fromBinId,
        fromBinCode: fromBinId === null ? null : (codes.get(fromBinId) ?? null),
        toBinId,
        toBinCode: toBinId === null ? null : (codes.get(toBinId) ?? null),
      };
    });
  }

  private async linesOf(executor: Db | Tx, id: number): Promise<TransferLineRow[]> {
    return executor
      .select()
      .from(transferLines)
      .where(eq(transferLines.transferId, id))
      .orderBy(transferLines.id);
  }

  /**
   * Locks a transfer for a change: the request header first (read without a lock — `request_id`
   * never changes), then the group (ADR-0116 #7). Request-level operations lock the header, then
   * each group in id order, so a shipment and a take-back of the whole request never wait on each
   * other both ways. The posting's own lock on the same row follows in the same transaction.
   */
  private async lockHeader(tx: Tx, id: number): Promise<TransferRow> {
    const [peek] = await tx
      .select({ requestId: transfers.requestId })
      .from(transfers)
      .where(eq(transfers.id, id));
    if (!peek) throw notFound('transfer', id);
    if (peek.requestId !== null) await this.lockRequest(tx, peek.requestId);
    const [row] = await tx.select().from(transfers).where(eq(transfers.id, id)).for('update');
    if (!row) throw notFound('transfer', id);
    return row;
  }

  /** The request header, locked FOR UPDATE (the first lock of every request-level change). */
  async lockRequest(tx: Tx, requestId: number): Promise<typeof transferRequests.$inferSelect> {
    const [row] = await tx
      .select()
      .from(transferRequests)
      .where(eq(transferRequests.id, requestId))
      .for('update');
    if (!row) throw notFound('transfer request', requestId);
    return row;
  }

  /**
   * The request's status is the lowest of its live groups (ADR-0116 #3), recomputed in the
   * transaction of every step that moves a group. The caller holds the header lock.
   */
  async refreshRequestStatus(tx: Tx, requestId: number | null): Promise<void> {
    if (requestId === null) return;
    const groups = await tx
      .select({ status: transfers.status })
      .from(transfers)
      .where(eq(transfers.requestId, requestId));
    const status = lowestTransferStatus(groups.map((group) => group.status));
    await tx
      .update(transferRequests)
      .set({ status, updatedAt: sql`now()` })
      .where(and(eq(transferRequests.id, requestId), sql`${transferRequests.status} <> ${status}`));
  }

  /** A draft, locked, for the side that created it. */
  private async lockDraft(tx: Tx, ctx: AuthContext, id: number): Promise<TransferRow> {
    const header = await this.lockHeader(tx, id);
    this.scope.assertCanWriteWarehouse(ctx, ownerSide(header));
    assertStatus(header, 'DRAFT', []);
    return header;
  }

  private async lockLine(
    tx: Tx,
    ctx: AuthContext,
    lineId: number,
    state: 'draft' | 'any' = 'draft',
  ): Promise<{ header: TransferRow; line: TransferLineRow }> {
    const [peek] = await tx
      .select({ transferId: transferLines.transferId })
      .from(transferLines)
      .where(eq(transferLines.id, lineId));
    if (!peek) throw notFound('transfer line', lineId);
    const header =
      state === 'draft'
        ? await this.lockDraft(tx, ctx, peek.transferId)
        : await this.lockHeader(tx, peek.transferId);
    const [line] = await tx.select().from(transferLines).where(eq(transferLines.id, lineId));
    if (!line) throw notFound('transfer line', lineId);
    return { header, line };
  }

  private async touch(tx: Tx, id: number): Promise<void> {
    await tx
      .update(transfers)
      .set({ updatedAt: sql`now()` })
      .where(eq(transfers.id, id));
  }
}

/** The side that creates and edits the draft: the destination asks, the source pushes. */
function ownerSide(transfer: {
  origin: TransferOrigin;
  sourceWarehouseId: number;
  destWarehouseId: number;
}): number {
  return transfer.origin === 'REQUEST' ? transfer.destWarehouseId : transfer.sourceWarehouseId;
}

/** DOC_ALREADY_POSTED for a step already taken, DOC_STATE_INVALID for any other wrong state. */
function assertStatus(
  header: TransferRow,
  expected: TransferStatus,
  done: readonly TransferStatus[],
): void {
  if (done.includes(header.status)) {
    throw new AppError('DOC_ALREADY_POSTED', `transfer ${header.id} is ${header.status}`, {
      status: header.status,
    });
  }
  if (header.status !== expected) {
    throw new AppError('DOC_STATE_INVALID', `transfer ${header.id} is ${header.status}`, {
      status: header.status,
    });
  }
}

function countsByLine(
  lines: readonly TransferLineRow[],
  counts: readonly TransferCount[],
): Map<number, TransferCount> {
  const own = new Set(lines.map((line) => line.id));
  const byLine = new Map<number, TransferCount>();
  for (const count of counts) {
    if (!own.has(count.lineId)) throw invalid('lines', 'line', 'lines of this transfer');
    if (byLine.has(count.lineId)) throw invalid('lines', 'duplicate', 'each line once');
    byLine.set(count.lineId, count);
  }
  return byLine;
}

function lineOf(lines: ReadonlyMap<number, TransferLineRow>, id: number): TransferLineRow {
  const line = lines.get(id);
  if (!line) throw new Error(`transfer line ${id} vanished`);
  return line;
}

function baseUnitOf(units: ReadonlyMap<number, UnitInfo>, productId: number): UnitInfo {
  const unit = units.get(productId);
  if (!unit || !unit.factorToBase.equals(1)) {
    throw new Error(`product ${productId} has no base unit of factor 1`);
  }
  return unit;
}

/** One ledger leg of a line, in base units (ADR-0035 #4). */
function legOf(
  header: TransferRow,
  line: TransferLineRow,
  unit: UnitInfo,
  movementType: 'TRANSFER_OUT' | 'TRANSFER_IN',
  leg: number,
  warehouseId: number,
  binId: number | null,
  qtyBase: Decimal,
): Movement {
  if (binId === null) throw new Error(`transfer line ${line.id} has no bin for leg ${leg}`);
  return {
    docType: 'TR',
    docId: header.id,
    docLineId: line.id,
    movementType,
    leg,
    warehouseId,
    binId,
    productId: line.productId,
    lotId: line.lotId,
    qtyBase,
    enteredQty: qtyBase.abs(),
    productUnitId: unit.unitId,
    factorSnapshot: unit.factorToBase,
  };
}

function headerView(row: TransferRow): Omit<TransferDetail, 'lines'> {
  return {
    id: row.id,
    number: row.number,
    origin: row.origin,
    status: row.status,
    requestId: row.requestId,
    sourceWarehouseId: row.sourceWarehouseId,
    destWarehouseId: row.destWarehouseId,
    note: row.note,
    requestedAt: row.requestedAt,
    shippedAt: row.shippedAt,
    shipDate: row.shipDate,
    countedAt: row.countedAt,
    countReturnReason: row.countReturnReason,
    receivedAt: row.receivedAt,
    receiveDate: row.receiveDate,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
