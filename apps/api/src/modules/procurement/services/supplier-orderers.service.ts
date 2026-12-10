import { Inject, Injectable } from '@nestjs/common';
import { businessDate } from '@tugeel/shared/time';
import { asc, count, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  PermissionHoldersService,
  UserNamesService,
} from '../../identity';
import { SuppliersService } from '../../partners';
import { procurementBuyers, supplierOrdererHistory, supplierOrderers } from '../schema';
import { assertManage, EDIT } from './support';

export interface SupplierOrdererChange {
  supplierId: number;
  userId: number | null;
  effectiveDate: string;
}

/** A staff member on the list of «Захиалагч ажилтан» (ADR-0308). */
export interface ProcurementBuyer {
  userId: number;
  fullName: string;
  /** The suppliers whose orderer they are now. */
  supplierCount: number;
  /** Still an active holder of the right to type quantities. */
  canOrder: boolean;
}

export interface SupplierOrderer {
  supplierId: number;
  userId: number | null;
  fullName: string | null;
}

/**
 * Each supplier's orderer (owner 2026-10-29, ADR-0115): the one staff member who orders from it and
 * may type its quantities up to «Замд» and move it forward. Managers set it; a candidate holds the
 * edit right.
 */
@Injectable()
export class SupplierOrderersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly holders: PermissionHoldersService,
    private readonly userNames: UserNamesService,
    private readonly suppliers: SuppliersService,
  ) {}

  async get(supplierId: number, executor: Db | Tx = this.db): Promise<SupplierOrderer> {
    const [row] = await executor
      .select()
      .from(supplierOrderers)
      .where(eq(supplierOrderers.supplierId, supplierId));
    if (!row) return { supplierId, userId: null, fullName: null };
    const names = await this.userNames.namesOf([row.userId]);
    return { supplierId, userId: row.userId, fullName: names.get(row.userId) ?? null };
  }

  /** Every change of every supplier's orderer, oldest first (ADR-0170). */
  async changes(executor: Db | Tx = this.db): Promise<SupplierOrdererChange[]> {
    return executor
      .select({
        supplierId: supplierOrdererHistory.supplierId,
        userId: supplierOrdererHistory.userId,
        effectiveDate: supplierOrdererHistory.effectiveDate,
      })
      .from(supplierOrdererHistory)
      .orderBy(asc(supplierOrdererHistory.effectiveDate), asc(supplierOrdererHistory.id));
  }

  /**
   * The staff members who may be an orderer: the «Захиалагч ажилтан» list (ADR-0308) where it has
   * anyone, each still an active holder of the edit right; with an empty list every such holder.
   */
  async candidates(all = false): Promise<{ id: number; fullName: string }[]> {
    const holders = await this.holders.activeHolders(EDIT);
    const listed = all ? [] : await this.listedIds(this.db);
    const ids = listed.length === 0 ? holders : listed.filter((id) => holders.includes(id));
    const names = await this.userNames.namesOf(ids);
    return ids
      .map((id) => ({ id, fullName: names.get(id) ?? '' }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  /** «Захиалагч ажилтан» with how many suppliers each orders from now, by name (ADR-0308). */
  async buyers(): Promise<ProcurementBuyer[]> {
    const ids = await this.listedIds(this.db);
    if (ids.length === 0) return [];
    const holders = new Set(await this.holders.activeHolders(EDIT));
    const names = await this.userNames.namesOf(ids);
    const counts = new Map(
      (
        await this.db
          .select({ userId: supplierOrderers.userId, n: count() })
          .from(supplierOrderers)
          .where(inArray(supplierOrderers.userId, ids))
          .groupBy(supplierOrderers.userId)
      ).map((row) => [row.userId, row.n]),
    );
    return ids
      .map((userId) => ({
        userId,
        fullName: names.get(userId) ?? '',
        supplierCount: counts.get(userId) ?? 0,
        canOrder: holders.has(userId),
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  /** Puts a holder of the edit right on the list (a manager's step); a repeat changes nothing. */
  addBuyer(ctx: AuthContext, userId: number): Promise<ProcurementBuyer[]> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      if (!(await this.holders.activeHolders(EDIT, {}, tx)).includes(userId)) {
        throw invalid('userId', 'orderer', 'the orderer holds the right to type quantities');
      }
      const added = await tx
        .insert(procurementBuyers)
        .values({ userId, createdBy: actorUserId(ctx) })
        .onConflictDoNothing()
        .returning({ userId: procurementBuyers.userId });
      if (added.length > 0) {
        await this.audit.record(tx, ctx, {
          action: 'CREATE',
          entity: 'procurement_buyers',
          entityId: userId,
          after: { userId },
        });
      }
    }).then(() => this.buyers());
  }

  /** Takes a staff member off the list; refused while they still order from a supplier. */
  removeBuyer(ctx: AuthContext, userId: number): Promise<ProcurementBuyer[]> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const [held] = await tx
        .select({ n: count() })
        .from(supplierOrderers)
        .where(eq(supplierOrderers.userId, userId));
      if ((held?.n ?? 0) > 0) {
        throw new AppError('PO_BUYER_HAS_SUPPLIERS', `user ${userId} still orders from suppliers`, {
          suppliers: held?.n ?? 0,
        });
      }
      const removed = await tx
        .delete(procurementBuyers)
        .where(eq(procurementBuyers.userId, userId))
        .returning({ userId: procurementBuyers.userId });
      if (removed.length > 0) {
        await this.audit.record(tx, ctx, {
          action: 'DELETE',
          entity: 'procurement_buyers',
          entityId: userId,
          before: { userId },
        });
      }
    }).then(() => this.buyers());
  }

  /**
   * «Захиалагч шилжүүлэх» (ADR-0308): every supplier `fromUserId` orders from gets `toUserId` as its
   * orderer from today, each change in the orderer history and the audit like a single change; the
   * new orderer joins the list and the old one leaves it. Returns how many suppliers moved.
   */
  handover(ctx: AuthContext, fromUserId: number, toUserId: number): Promise<{ moved: number }> {
    assertManage(ctx);
    if (fromUserId === toUserId) throw invalid('toUserId', 'different', 'choose another person');
    return inTransaction(this.db, async (tx) => {
      if (!(await this.holders.activeHolders(EDIT, {}, tx)).includes(toUserId)) {
        throw invalid('toUserId', 'orderer', 'the orderer holds the right to type quantities');
      }
      const rows = await tx
        .select()
        .from(supplierOrderers)
        .where(eq(supplierOrderers.userId, fromUserId))
        .orderBy(asc(supplierOrderers.supplierId))
        .for('update');
      const today = businessDate();
      for (const row of rows) {
        await tx
          .update(supplierOrderers)
          .set({ userId: toUserId, updatedBy: actorUserId(ctx), updatedAt: sql`now()` })
          .where(eq(supplierOrderers.supplierId, row.supplierId));
        await tx.insert(supplierOrdererHistory).values({
          supplierId: row.supplierId,
          userId: toUserId,
          effectiveDate: today,
          changedBy: actorUserId(ctx),
        });
        await this.audit.record(tx, ctx, {
          action: 'UPDATE',
          entity: 'supplier_orderers',
          entityId: row.supplierId,
          before: row,
          after: { supplierId: row.supplierId, userId: toUserId, handoverFrom: fromUserId },
        });
      }
      await tx
        .insert(procurementBuyers)
        .values({ userId: toUserId, createdBy: actorUserId(ctx) })
        .onConflictDoNothing();
      await tx.delete(procurementBuyers).where(eq(procurementBuyers.userId, fromUserId));
      return { moved: rows.length };
    });
  }

  private async listedIds(executor: Db | Tx): Promise<number[]> {
    const rows = await executor
      .select({ userId: procurementBuyers.userId })
      .from(procurementBuyers);
    return rows.map((row) => row.userId);
  }

  set(ctx: AuthContext, supplierId: number, userId: number | null): Promise<SupplierOrderer> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      await this.suppliers.assertActive(tx, supplierId);
      const [before] = await tx
        .select()
        .from(supplierOrderers)
        .where(eq(supplierOrderers.supplierId, supplierId))
        .for('update');
      if (userId === null) {
        await tx.delete(supplierOrderers).where(eq(supplierOrderers.supplierId, supplierId));
      } else {
        if (!(await this.holders.activeHolders(EDIT, {}, tx)).includes(userId)) {
          throw invalid('userId', 'orderer', 'the orderer holds the right to type quantities');
        }
        await tx
          .insert(supplierOrderers)
          .values({ supplierId, userId, updatedBy: actorUserId(ctx) })
          .onConflictDoUpdate({
            target: supplierOrderers.supplierId,
            set: { userId, updatedBy: actorUserId(ctx), updatedAt: sql`now()` },
          });
      }
      if ((before?.userId ?? null) !== userId) {
        await tx.insert(supplierOrdererHistory).values({
          supplierId,
          userId,
          effectiveDate: businessDate(),
          changedBy: actorUserId(ctx),
        });
      }
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'supplier_orderers',
        entityId: supplierId,
        before: before ?? null,
        after: { supplierId, userId },
      });
      return this.get(supplierId, tx);
    });
  }
}
