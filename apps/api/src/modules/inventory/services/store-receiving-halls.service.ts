import { Inject, Injectable } from '@nestjs/common';
import { asc, eq, inArray } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  RolesService,
  ScopeService,
} from '../../identity';
import { storeReceivingHallRoles } from '../schema';

const MANAGE = 'inventory.store_receivings.manage';
const APPROVE = 'inventory.store_receivings.approve';
const PRICE_ALERTS = 'inventory.store_receivings.price_alerts';
const COSTS = 'inventory.costs.manage';

export interface StoreReceivingHall {
  warehouseId: number;
  warehouseName: string;
  /** The positions that receive here; empty: every seller. */
  roleIds: number[];
}

export interface StoreReceivingHallRole {
  id: number;
  code: string | null;
  name: string | null;
}

export interface StoreReceivingHalls {
  halls: StoreReceivingHall[];
  /** The positions whose people receive goods: what a place can be given to. */
  roles: StoreReceivingHallRole[];
}

/**
 * Which supermarket places a person may receive goods at (ADR-0403): the warehouse write scope
 * (ADR-0027) and, for a seller, the positions the organizer named for the place, so the sellers of
 * one hall do not enter another hall's receiving. Every store receiving service asks here.
 */
@Injectable()
export class StoreReceivingHallsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly org: OrgService,
    private readonly roles: RolesService,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  /** Of the given places those the caller may receive at. */
  async enterable<T extends { id: number }>(
    ctx: AuthContext,
    warehouses: readonly T[],
    executor: Db | Tx = this.db,
  ): Promise<T[]> {
    const scoped = warehouses.filter((warehouse) =>
      this.scope.canWriteWarehouse(ctx, warehouse.id),
    );
    if (scoped.length === 0 || everyHall(ctx)) return scoped;
    const named = await this.rolesOf(
      scoped.map((warehouse) => warehouse.id),
      executor,
    );
    return scoped.filter((warehouse) => {
      const roleIds = named.get(warehouse.id);
      return roleIds === undefined || roleIds.some((roleId) => ctx.roleIds.includes(roleId));
    });
  }

  /** The STORE warehouses whose receivings the caller reads; null: every one. */
  async visible(ctx: AuthContext): Promise<number[] | null> {
    if (readsAll(ctx)) return null;
    const stores = await this.org.listWarehouses({ kind: 'STORE' });
    return (await this.enterable(ctx, stores)).map((warehouse) => warehouse.id);
  }

  async assertMayRead(ctx: AuthContext, warehouseId: number): Promise<void> {
    if (!readsAll(ctx)) await this.assertMayEnter(ctx, warehouseId);
  }

  async assertMayEnter(
    ctx: AuthContext,
    warehouseId: number,
    executor: Db | Tx = this.db,
  ): Promise<void> {
    this.scope.assertCanWriteWarehouse(ctx, warehouseId);
    const allowed = await this.enterable(ctx, [{ id: warehouseId }], executor);
    if (allowed.length === 0) {
      throw new AppError(
        'STORE_RECEIVING_OTHER_HALL',
        `user ${ctx.userId} does not receive at warehouse ${warehouseId}`,
        { warehouseId },
      );
    }
  }

  async list(): Promise<StoreReceivingHalls> {
    const stores = (await this.org.listWarehouses({ kind: 'STORE' })).filter(
      (warehouse) => warehouse.status === 'ACTIVE',
    );
    const named = await this.rolesOf(
      stores.map((warehouse) => warehouse.id),
      this.db,
    );
    return {
      halls: stores.map((warehouse) => ({
        warehouseId: warehouse.id,
        warehouseName: warehouse.name,
        roleIds: named.get(warehouse.id) ?? [],
      })),
      roles: (await this.receivingRoles(this.db)).map(({ id, code, name }) => ({ id, code, name })),
    };
  }

  /** Names the positions that receive at a place; none: every seller. */
  async setRoles(
    ctx: AuthContext,
    warehouseId: number,
    roleIds: readonly number[],
  ): Promise<StoreReceivingHalls> {
    if (!ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'the floor organizer names who receives at a place', {
        permission: APPROVE,
      });
    }
    this.scope.assertCanWriteWarehouse(ctx, warehouseId);
    const wanted = [...new Set(roleIds)].sort((a, b) => a - b);
    await inTransaction(this.db, async (tx) => {
      const warehouse = await this.org.getWarehouse(warehouseId, tx);
      if (warehouse.kind !== 'STORE') {
        throw invalid(
          'warehouseId',
          'store',
          'goods are received here only into a store warehouse',
        );
      }
      const known = new Set((await this.receivingRoles(tx)).map((role) => role.id));
      if (wanted.some((roleId) => !known.has(roleId))) {
        throw invalid('roleIds', 'role', 'a position whose people receive goods');
      }
      const before = (await this.rolesOf([warehouseId], tx)).get(warehouseId) ?? [];
      await tx
        .delete(storeReceivingHallRoles)
        .where(eq(storeReceivingHallRoles.warehouseId, warehouseId));
      if (wanted.length > 0) {
        await tx
          .insert(storeReceivingHallRoles)
          .values(wanted.map((roleId) => ({ warehouseId, roleId, createdBy: actorUserId(ctx) })))
          .onConflictDoNothing();
      }
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'store_receiving_hall_roles',
        entityId: warehouseId,
        before: { roleIds: before },
        after: { roleIds: wanted },
      });
    });
    return this.list();
  }

  private async receivingRoles(executor: Db | Tx) {
    return (await this.roles.list(executor)).filter(
      (role) =>
        role.permissions.includes(MANAGE) &&
        ![APPROVE, PRICE_ALERTS, COSTS].some((code) =>
          role.permissions.some((held) => held === code),
        ),
    );
  }

  private async rolesOf(
    warehouseIds: readonly number[],
    executor: Db | Tx,
  ): Promise<Map<number, number[]>> {
    const byWarehouse = new Map<number, number[]>();
    if (warehouseIds.length === 0) return byWarehouse;
    const rows = await executor
      .select({
        warehouseId: storeReceivingHallRoles.warehouseId,
        roleId: storeReceivingHallRoles.roleId,
      })
      .from(storeReceivingHallRoles)
      .where(inArray(storeReceivingHallRoles.warehouseId, [...warehouseIds]))
      .orderBy(asc(storeReceivingHallRoles.roleId));
    for (const row of rows) {
      const list = byWarehouse.get(row.warehouseId);
      if (list) list.push(row.roleId);
      else byWarehouse.set(row.warehouseId, [row.roleId]);
    }
    return byWarehouse;
  }
}

/** The price-alert and cost holders read every store's receivings, whatever their scope. */
function readsAll(ctx: AuthContext): boolean {
  return ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS);
}

function everyHall(ctx: AuthContext): boolean {
  return ctx.permissions.has(APPROVE) || readsAll(ctx);
}
