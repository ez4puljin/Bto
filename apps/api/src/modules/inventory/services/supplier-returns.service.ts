import { Inject, Injectable } from '@nestjs/common';
import { type IssueStatus, SUPPLIER_RETURN_TYPE } from '@tugeel/shared/inventory';
import { Decimal, toMoney } from '@tugeel/shared/money';
import { and, desc, eq, inArray, lt, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { UnitConversionService } from '../../catalog';
import { type AuthContext, OrgService, ScopeService, UserNamesService } from '../../identity';
import { goodsIssueLines, goodsIssues, supplierReturnLocations } from '../schema';
import {
  GoodsIssuesService,
  type IssueDetail,
  type IssueRevisionLineInput,
} from './goods-issues.service';
import { IssueExpenseTypesService } from './issue-expense-types.service';

const ENTER = 'inventory.supplier_returns.enter';
const APPROVE = 'inventory.supplier_returns.approve';
/** A supplier return's lines leave from a warehouse or a store (as every goods issue). */
const LOCATION_KINDS = ['WHOLESALE', 'STORE'];
/**
 * Still being recorded: a DRAFT, or a return sent through «Зарлага» before ADR-0327/ADR-0328
 * (SENT, or RETURNED by a keeper) that nobody can finish otherwise (owner 2026-12-11).
 */
const OPEN: readonly IssueStatus[] = ['DRAFT', 'SENT', 'RETURNED'];
const isOpen = (detail: IssueDetail) => OPEN.includes(detail.status);

export type SupplierReturnFilter = 'OPEN' | 'POSTED' | 'ALL';

export interface SupplierReturnContext {
  /** The locations the caller may choose: active warehouses and stores in the write scope. */
  locations: { id: number; name: string }[];
  /** The caller's chosen location, while it is still one of `locations`. */
  locationId: number | null;
  mayEnter: boolean;
  mayApprove: boolean;
}

/** A supplier return as its screens show it: the issue, with who made and who approved it. */
export interface SupplierReturnDetail extends IssueDetail {
  createdById: number | null;
  createdByName: string | null;
  postedByName: string | null;
}

export interface SupplierReturnSummary {
  id: number;
  number: string | null;
  status: IssueStatus;
  issuedOn: string;
  supplierId: number | null;
  supplierName: string;
  warehouseId: number;
  warehouseName: string;
  note: string | null;
  lineCount: number;
  total: Decimal;
  createdByName: string | null;
  createdAt: Date;
  postedAt: Date | null;
}

/**
 * «Нийлүүлэгчийн буцаалт» (ADR-0328, owner 2026-12-10): a goods issue of the supplier-return type
 * to a supplier, filled by several people while it is a DRAFT («Буцаалт бүртгэж байна») — each
 * line leaves from the location its maker chose in the menu's settings, at the supplier's last
 * receipt price — and approved by the accountant or the floor organiser, who may change any
 * line's quantity and price: the approval posts every location's part at once (ADR-0327), the
 * supplier's payable falls (ADR-0305). One posting path: the goods issue's.
 */
@Injectable()
export class SupplierReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly issues: GoodsIssuesService,
    private readonly expenseTypes: IssueExpenseTypesService,
    private readonly org: OrgService,
    private readonly scope: ScopeService,
    private readonly units: UnitConversionService,
    private readonly users: UserNamesService,
  ) {}

  async context(ctx: AuthContext): Promise<SupplierReturnContext> {
    const locations = await this.locationChoices(ctx);
    const chosen = await this.chosenLocation(ctx.userId);
    return {
      locations,
      locationId: chosen !== null && locations.some((row) => row.id === chosen) ? chosen : null,
      mayEnter: mayEnter(ctx),
      mayApprove: ctx.permissions.has(APPROVE),
    };
  }

  /** The caller's own location for the lines they add (the menu's settings). */
  async setLocation(ctx: AuthContext, warehouseId: number): Promise<SupplierReturnContext> {
    const locations = await this.locationChoices(ctx);
    if (!locations.some((row) => row.id === warehouseId)) {
      throw new AppError('FORBIDDEN', `warehouse ${warehouseId} is not the caller's to choose`, {
        reason: 'WAREHOUSE_SCOPE',
        warehouseId,
      });
    }
    await this.db
      .insert(supplierReturnLocations)
      .values({ userId: ctx.userId, warehouseId })
      .onConflictDoUpdate({
        target: supplierReturnLocations.userId,
        set: { warehouseId, updatedAt: sql`now()` },
      });
    return this.context(ctx);
  }

  async list(query: {
    filter?: SupplierReturnFilter;
    cursor?: string;
    limit?: number;
  }): Promise<{ data: SupplierReturnSummary[]; nextCursor: string | null }> {
    const typeId = await this.typeId();
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [
      eq(goodsIssues.expenseTypeId, typeId),
      eq(goodsIssues.recipientKind, 'SUPPLIER'),
    ];
    const filter = query.filter ?? 'ALL';
    if (filter === 'OPEN') {
      filters.push(inArray(goodsIssues.status, [...OPEN]));
    } else if (filter === 'POSTED') {
      filters.push(eq(goodsIssues.status, 'POSTED'));
    }
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(goodsIssues.id, after.id));
    const rows = await this.db
      .select({
        id: goodsIssues.id,
        number: goodsIssues.number,
        status: goodsIssues.status,
        issuedOn: goodsIssues.issuedOn,
        supplierId: goodsIssues.recipientSupplierId,
        supplierName: goodsIssues.recipientName,
        warehouseId: goodsIssues.warehouseId,
        note: goodsIssues.note,
        createdBy: goodsIssues.createdBy,
        createdAt: goodsIssues.createdAt,
        postedAt: goodsIssues.postedAt,
        lineCount: sql<string>`(SELECT count(*) FROM goods_issue_lines l WHERE l.issue_id = goods_issues.id AND l.superseded_at IS NULL)`,
        total: sql<string>`(SELECT coalesce(sum(l.return_amount), 0) FROM goods_issue_lines l WHERE l.issue_id = goods_issues.id AND l.superseded_at IS NULL)`,
      })
      .from(goodsIssues)
      .where(and(...filters))
      .orderBy(desc(goodsIssues.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    const names = await this.org.warehouseNames(page.data.map((row) => row.warehouseId));
    const people = await this.users.summariesOf(
      page.data.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
    );
    return {
      data: page.data.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status,
        issuedOn: row.issuedOn,
        supplierId: row.supplierId,
        supplierName: row.supplierName ?? '',
        warehouseId: row.warehouseId,
        warehouseName: names.get(row.warehouseId) ?? '',
        note: row.note,
        lineCount: Number.parseInt(row.lineCount, 10),
        total: new Decimal(row.total),
        createdByName:
          row.createdBy === null ? null : (people.get(row.createdBy)?.fullName ?? null),
        createdAt: row.createdAt,
        postedAt: row.postedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /** A new return being recorded, from the caller's location, to the supplier. */
  async create(
    ctx: AuthContext,
    input: { supplierId: number; note?: string | null },
  ): Promise<SupplierReturnDetail> {
    const location = await this.requireLocation(ctx);
    const typeId = await this.typeId();
    const id = await inTransaction(this.db, (tx) =>
      this.issues.createInTx(tx, ctx, {
        warehouseId: location,
        expenseTypeId: typeId,
        recipient: { kind: 'SUPPLIER', supplierId: input.supplierId },
        note: input.note ?? null,
      }),
    );
    return this.get(id);
  }

  async get(id: number): Promise<SupplierReturnDetail> {
    return this.describe(await this.issues.get(id));
  }

  /** The issue as a supplier return, with its maker's and approver's names; else not found. */
  private async describe(detail: IssueDetail): Promise<SupplierReturnDetail> {
    if (detail.expenseTypeCode !== SUPPLIER_RETURN_TYPE || detail.recipientKind !== 'SUPPLIER') {
      throw notFound('supplier return', detail.id);
    }
    const [row] = await this.db
      .select({ createdBy: goodsIssues.createdBy, postedBy: goodsIssues.postedBy })
      .from(goodsIssues)
      .where(eq(goodsIssues.id, detail.id));
    const people = await this.users.summariesOf(
      [row?.createdBy ?? null, row?.postedBy ?? null].flatMap((one) => (one === null ? [] : [one])),
    );
    const nameOf = (one: number | null | undefined) =>
      one == null ? null : (people.get(one)?.fullName ?? null);
    // A line added before lines kept their maker (migration 0183) is shown as the return's maker's.
    const makerName = nameOf(row?.createdBy);
    return {
      ...detail,
      lines: detail.lines.map((line) =>
        line.createdById === null
          ? { ...line, createdById: row?.createdBy ?? null, createdByName: makerName }
          : line,
      ),
      createdById: row?.createdBy ?? null,
      createdByName: nameOf(row?.createdBy),
      postedByName: nameOf(row?.postedBy),
    };
  }

  /** The supplier's last receipt price per one of `productUnitId` (null: never received). */
  async price(id: number, productUnitId: number): Promise<Decimal | null> {
    const detail = await this.get(id);
    if (detail.recipientSupplierId === null) return null;
    const converted = await this.units.toBase(productUnitId, new Decimal(1));
    const base = (
      await this.issues.lastReceiptPrices(this.db, detail.recipientSupplierId, [
        converted.productId,
      ])
    ).get(converted.productId);
    return base === undefined ? null : toMoney(base.times(converted.factorSnapshot));
  }

  /** The caller's line, leaving from the caller's location; another user's lines stay as they are. */
  async addLine(
    ctx: AuthContext,
    id: number,
    line: { productUnitId: number; enteredQty: Decimal },
  ): Promise<SupplierReturnDetail> {
    const location = await this.requireLocation(ctx);
    const detail = await this.get(id);
    if (!isOpen(detail)) throw stateError(detail);
    return this.describe(await this.issues.addLine(ctx, id, { ...line, warehouseId: location }));
  }

  /** The approver's change of a line's quantity or price (ADR-0328 #4). */
  async updateLine(
    ctx: AuthContext,
    lineId: number,
    patch: { enteredQty?: Decimal; returnUnitPrice?: Decimal | null },
  ): Promise<SupplierReturnDetail> {
    const owner = await this.lineOf(lineId);
    const detail = await this.get(owner.issueId);
    if (!isOpen(detail)) throw stateError(detail);
    const own = owner.createdBy === ctx.userId;
    if (!ctx.permissions.has(APPROVE) && (!own || patch.returnUnitPrice !== undefined)) {
      throw new AppError('FORBIDDEN', 'only the approver changes another line or a price', {
        reason: 'SUPPLIER_RETURN_APPROVER',
      });
    }
    return this.describe(await this.issues.updateLine(ctx, lineId, patch));
  }

  /** The maker takes their own line away; the approver any line. */
  async removeLine(ctx: AuthContext, lineId: number): Promise<SupplierReturnDetail> {
    const owner = await this.lineOf(lineId);
    const detail = await this.get(owner.issueId);
    if (!isOpen(detail)) throw stateError(detail);
    if (!ctx.permissions.has(APPROVE) && owner.createdBy !== ctx.userId) {
      throw new AppError('FORBIDDEN', 'only the approver removes another line', {
        reason: 'SUPPLIER_RETURN_APPROVER',
      });
    }
    return this.describe(await this.issues.removeLine(ctx, lineId));
  }

  /** The note («Гүйлгээний утга») or the date: the maker or the approver, while it is recorded. */
  async update(
    ctx: AuthContext,
    id: number,
    patch: { note?: string | null; issuedOn?: string },
  ): Promise<SupplierReturnDetail> {
    const detail = await this.get(id);
    if (!isOpen(detail)) throw stateError(detail);
    await this.assertMakerOrApprover(ctx, id);
    return this.describe(await this.issues.update(ctx, id, patch));
  }

  /** The approval: every location's part posts at once; the supplier's payable falls. */
  async approve(ctx: AuthContext, id: number): Promise<SupplierReturnDetail> {
    await this.get(id);
    return this.describe(
      await this.issues.post(ctx, id, { anyWarehouse: true, supplierReturn: true }),
    );
  }

  /** The approver's edit of an approved return (ADR-0335): every location, any line or price. */
  async revise(
    ctx: AuthContext,
    id: number,
    input: { lines: readonly IssueRevisionLineInput[]; reason?: string | null },
  ): Promise<SupplierReturnDetail> {
    await this.get(id);
    return this.describe(await this.issues.revise(ctx, id, input, { supplierReturn: true }));
  }

  /** Cancelled by the approver, or by its maker while no one else has a line on it. */
  async cancel(ctx: AuthContext, id: number): Promise<SupplierReturnDetail> {
    const detail = await this.get(id);
    if (!isOpen(detail)) throw stateError(detail);
    if (!ctx.permissions.has(APPROVE)) {
      await this.assertMakerOrApprover(ctx, id);
      if (detail.lines.some((line) => line.createdById !== ctx.userId)) {
        throw new AppError('FORBIDDEN', 'another person has lines on this return', {
          reason: 'SUPPLIER_RETURN_APPROVER',
        });
      }
    }
    return this.describe(await this.issues.cancel(ctx, id));
  }

  // -------------------------------------------------------------------------------------------

  private async typeId(): Promise<number> {
    const type = (await this.expenseTypes.list()).find((row) => row.code === SUPPLIER_RETURN_TYPE);
    if (!type) throw new AppError('NOT_FOUND', 'the supplier-return expense type is missing', {});
    return type.id;
  }

  private async locationChoices(ctx: AuthContext): Promise<{ id: number; name: string }[]> {
    const all = await this.org.listWarehouses();
    return all
      .filter(
        (row) =>
          row.status === 'ACTIVE' &&
          LOCATION_KINDS.includes(row.kind) &&
          this.scope.canWriteWarehouse(ctx, row.id),
      )
      .map((row) => ({ id: row.id, name: row.name }));
  }

  private async chosenLocation(userId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ warehouseId: supplierReturnLocations.warehouseId })
      .from(supplierReturnLocations)
      .where(eq(supplierReturnLocations.userId, userId));
    return row?.warehouseId ?? null;
  }

  /** The caller's location, still in their scope; SUPPLIER_RETURN_NO_LOCATION otherwise. */
  private async requireLocation(ctx: AuthContext): Promise<number> {
    const context = await this.context(ctx);
    if (context.locationId === null) {
      throw new AppError('SUPPLIER_RETURN_NO_LOCATION', 'choose your location first', {});
    }
    return context.locationId;
  }

  private async lineOf(lineId: number): Promise<{ issueId: number; createdBy: number | null }> {
    const [row] = await this.db
      .select({ issueId: goodsIssueLines.issueId, createdBy: goodsIssueLines.createdBy })
      .from(goodsIssueLines)
      .where(eq(goodsIssueLines.id, lineId));
    if (!row) throw notFound('issue line', lineId);
    return row;
  }

  private async assertMakerOrApprover(ctx: AuthContext, id: number): Promise<void> {
    if (ctx.permissions.has(APPROVE)) return;
    const [row] = await this.db
      .select({ createdBy: goodsIssues.createdBy })
      .from(goodsIssues)
      .where(eq(goodsIssues.id, id));
    if (row?.createdBy !== ctx.userId) {
      throw new AppError('FORBIDDEN', 'only the maker or the approver changes the return', {
        reason: 'SUPPLIER_RETURN_APPROVER',
      });
    }
  }
}

export function mayEnter(ctx: AuthContext): boolean {
  return ctx.permissions.has(ENTER) || ctx.permissions.has(APPROVE);
}

function stateError(detail: IssueDetail): AppError {
  if (detail.status === 'POSTED') {
    return new AppError('DOC_ALREADY_POSTED', `issue ${detail.id} is posted`, {
      status: detail.status,
    });
  }
  return new AppError('DOC_STATE_INVALID', `issue ${detail.id} is ${detail.status}`, {
    status: detail.status,
  });
}
