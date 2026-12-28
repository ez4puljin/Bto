import { Inject, Injectable } from '@nestjs/common';
import type { Permission } from '@tugeel/shared/auth';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { escapeLike } from '../../../common/db/like';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { rolePermissions, roles, userExtraPermissions, userRoles, users } from '../schema';

export interface UserSummary {
  id: number;
  username: string;
  phone: string | null;
  fullName: string;
  status: 'ACTIVE' | 'DISABLED';
}

/** A role as a picker names it: a system role by its code (labelled in mn.json), a custom one by name. */
export interface RoleBrief {
  id: number;
  code: string | null;
  name: string | null;
}

/**
 * Staff names for other modules' lists ("saved by", "posted by"): user id → full name, nothing
 * else about the user. Batch reads only (ADR-0037).
 */
@Injectable()
export class UserNamesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** A frozen liability expands role IDs and explicit people once, in the caller's transaction. */
  async activeLiableUsers(
    roleIds: readonly number[],
    userIds: readonly number[],
    all: boolean,
    executor: Db | Tx = this.db,
  ): Promise<{ id: number; fullName: string }[]> {
    if (!all && roleIds.length === 0 && userIds.length === 0) return [];
    const members = roleIds.length
      ? await executor
          .select({ id: userRoles.userId })
          .from(userRoles)
          .where(inArray(userRoles.roleId, [...new Set(roleIds)]))
      : [];
    const ids = [...new Set([...userIds, ...members.map((row) => row.id)])];
    if (!all && ids.length === 0) return [];
    return executor
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(and(eq(users.status, 'ACTIVE'), all ? undefined : inArray(users.id, ids)))
      .orderBy(asc(users.id));
  }

  /** In the caller's transaction when one is given, never a second pooled connection beside it. */
  async namesOf(
    userIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const rows = await executor
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(inArray(users.id, ids));
    return new Map(rows.map((row) => [row.id, row.fullName]));
  }

  /**
   * Active staff by name or login, for pickers anyone signed in may use (a goods issue's
   * recipient, ADR-0081 #6): id and full name only.
   */
  async search(q: string, limit = 20): Promise<{ id: number; fullName: string }[]> {
    const text = q.trim();
    const pattern = `%${escapeLike(text)}%`;
    return this.db
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(
        and(
          eq(users.status, 'ACTIVE'),
          text ? or(ilike(users.fullName, pattern), ilike(users.username, pattern)) : undefined,
        ),
      )
      .orderBy(asc(users.fullName), asc(users.id))
      .limit(limit);
  }

  /**
   * Roles by id, or every role without `ids`: the expiry register's liability (ADR-0172). System
   * roles first, then by id; nothing about a role's rights.
   */
  async rolesBrief(ids?: readonly number[], executor: Db | Tx = this.db): Promise<RoleBrief[]> {
    if (ids?.length === 0) return [];
    return executor
      .select({ id: roles.id, code: roles.code, name: roles.name })
      .from(roles)
      .where(ids ? inArray(roles.id, [...new Set(ids)]) : undefined)
      .orderBy(desc(roles.isSystem), asc(roles.id));
  }

  /**
   * Every staff record with the system role codes or custom role names it holds, for a module that
   * lists the whole staff (attendance, ADR-0131). Disabled users included: the caller says.
   */
  async allStaff(): Promise<
    (UserSummary & {
      roles: string[];
      lastLoginAt: Date | null;
      lockedUntil: Date | null;
      passwordSet: boolean;
    })[]
  > {
    const { rows } = await this.db.execute<{
      id: string;
      username: string;
      phone: string | null;
      full_name: string;
      status: 'ACTIVE' | 'DISABLED';
      roles: string[];
      last_login_at: Date | string | null;
      locked_until: Date | string | null;
      password_set: boolean;
    }>(sql`
      SELECT u.id::text, u.username, u.phone, u.full_name, u.status, u.last_login_at, u.locked_until,
             u.password_hash IS NOT NULL AS password_set,
             ARRAY(SELECT coalesce(r.code, r.name) FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                    WHERE ur.user_id = u.id ORDER BY r.is_system DESC, r.code, r.name) AS roles
        FROM users u
       ORDER BY u.full_name, u.id`);
    return rows.map((row) => ({
      id: Number.parseInt(row.id, 10),
      username: row.username,
      phone: row.phone,
      fullName: row.full_name,
      status: row.status,
      roles: row.roles,
      lastLoginAt: row.last_login_at === null ? null : new Date(row.last_login_at),
      lockedUntil: row.locked_until === null ? null : new Date(row.locked_until),
      passwordSet: row.password_set,
    }));
  }

  /** Name, login and status by id, for modules that keep a list of staff (the POS cashiers). */
  async summariesOf(
    userIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, UserSummary>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const rows = await executor
      .select({
        id: users.id,
        username: users.username,
        phone: users.phone,
        fullName: users.fullName,
        status: users.status,
      })
      .from(users)
      .where(inArray(users.id, ids));
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * Active users who hold a permission and may write a warehouse (no scope, the warehouse itself or
   * its branch in their scope): the pickers a warehouse lead hands an order's part to (ADR-0126 #2).
   */
  async holdersInWarehouse(
    permission: Permission,
    warehouseId: number,
    /** Its holders count in every warehouse, whatever their scope. */
    everywhere?: Permission,
  ): Promise<{ id: number; fullName: string }[]> {
    const { rows } = await this.db.execute<{ id: string; full_name: string }>(sql`
      SELECT u.id::text, u.full_name FROM users u
       WHERE u.status = 'ACTIVE'
         AND (EXISTS (SELECT 1 FROM user_roles ur
                        JOIN role_permissions rp ON rp.role_id = ur.role_id
                       WHERE ur.user_id = u.id AND rp.permission_code = ${permission})
              OR EXISTS (SELECT 1 FROM user_extra_permissions uep
                          WHERE uep.user_id = u.id AND uep.permission_code = ${permission}))
         AND (NOT EXISTS (SELECT 1 FROM user_scopes us WHERE us.user_id = u.id)
              OR EXISTS (SELECT 1 FROM user_roles ur
                           JOIN role_permissions rp ON rp.role_id = ur.role_id
                          WHERE ur.user_id = u.id AND rp.permission_code = ${everywhere ?? null})
              OR EXISTS (SELECT 1 FROM user_extra_permissions uep
                          WHERE uep.user_id = u.id AND uep.permission_code = ${everywhere ?? null})
              OR EXISTS (SELECT 1 FROM user_scopes us
                          WHERE us.user_id = u.id
                            AND (us.warehouse_id = ${warehouseId}
                                 OR us.branch_id = (SELECT branch_id FROM warehouses
                                                     WHERE id = ${warehouseId}))))
       ORDER BY u.full_name`);
    return rows.map((row) => ({ id: Number.parseInt(row.id, 10), fullName: row.full_name }));
  }

  /** Of these users, those who hold a permission through a role or on their own (POS supervisors). */
  async holdersOf(permission: Permission, userIds: readonly number[]): Promise<Set<number>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Set();
    const rows = await this.db
      .selectDistinct({ userId: userRoles.userId })
      .from(userRoles)
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
      .where(and(inArray(userRoles.userId, ids), eq(rolePermissions.permissionCode, permission)));
    // The person's own rights on top of their position (ADR-0278).
    const own = await this.db
      .select({ userId: userExtraPermissions.userId })
      .from(userExtraPermissions)
      .where(
        and(
          inArray(userExtraPermissions.userId, ids),
          eq(userExtraPermissions.permissionCode, permission),
        ),
      );
    return new Set([...rows, ...own].map((row) => row.userId));
  }

  /** Of these users, those who hold a permission through their position (a role), not on their own. */
  async positionHoldersOf(
    permission: Permission,
    userIds: readonly number[],
  ): Promise<Set<number>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Set();
    const rows = await this.db
      .selectDistinct({ userId: userRoles.userId })
      .from(userRoles)
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
      .where(and(inArray(userRoles.userId, ids), eq(rolePermissions.permissionCode, permission)));
    return new Set(rows.map((row) => row.userId));
  }
}
