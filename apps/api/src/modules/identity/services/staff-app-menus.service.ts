import { Inject, Injectable } from '@nestjs/common';
import {
  isStaffAppMenuPermission,
  type Permission,
  STAFF_APP_MENU_PERMISSIONS,
} from '@tugeel/shared/auth';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import type { AuthContext } from '../auth-context';
import { userExtraPermissions, users } from '../schema';
import { AuditService } from './audit.service';

export interface StaffAppMenuPerson {
  id: number;
  fullName: string;
  username: string;
  /** The person's positions: their roles but ADMIN (a system role's label is the web's). */
  positions: { code: string | null; name: string | null }[];
  admin: boolean;
  /** The menu rights the position gives. */
  positionPermissions: string[];
  /** The menu rights given to this person on top of their position. */
  extraPermissions: string[];
}

function invalid(path: string, constraint: string, message: string): AppError {
  return new AppError('VALIDATION_FAILED', message, undefined, [{ path, constraint, message }]);
}

/**
 * «Апп → Ажилтны аппын цэс» (ADR-0278): who sees which staff-app menu, from their position or on
 * their own, and the menu rights ADMIN adds to one person on top of their position. Only the
 * rights of `STAFF_APP_MENU_PERMISSIONS`; never ADMIN or any other right.
 */
@Injectable()
export class StaffAppMenusService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /** Every active staff member, by name. */
  async list(): Promise<StaffAppMenuPerson[]> {
    const menuRights = sql.join(
      STAFF_APP_MENU_PERMISSIONS.map((code) => sql`${code}`),
      sql`, `,
    );
    const { rows } = await this.db.execute<{
      id: string;
      full_name: string;
      username: string;
      positions: { code: string | null; name: string | null }[];
      admin: boolean;
      position_permissions: string[];
      extra_permissions: string[];
    }>(sql`
      SELECT u.id::text, u.full_name, u.username,
             COALESCE((SELECT json_agg(json_build_object('code', r.code, 'name', r.name)
                                       ORDER BY r.name, r.code)
                         FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                        WHERE ur.user_id = u.id AND r.code IS DISTINCT FROM 'ADMIN'),
                      '[]'::json) AS positions,
             EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                      WHERE ur.user_id = u.id AND r.code = 'ADMIN') AS admin,
             ARRAY(SELECT DISTINCT rp.permission_code FROM user_roles ur
                     JOIN role_permissions rp ON rp.role_id = ur.role_id
                    WHERE ur.user_id = u.id AND rp.permission_code IN (${menuRights})
                    ORDER BY rp.permission_code) AS position_permissions,
             ARRAY(SELECT uep.permission_code FROM user_extra_permissions uep
                    WHERE uep.user_id = u.id ORDER BY uep.permission_code) AS extra_permissions
        FROM users u
       WHERE u.status = 'ACTIVE'
       ORDER BY u.full_name, u.id`);
    return rows.map((row) => ({
      id: Number.parseInt(row.id, 10),
      fullName: row.full_name,
      username: row.username,
      positions: row.positions,
      admin: row.admin,
      positionPermissions: row.position_permissions,
      extraPermissions: row.extra_permissions,
    }));
  }

  /**
   * Gives or takes one of a person's own menu rights inside the caller's transaction (ADR-0294: the
   * till's «Ахлах касс» tick gives `pos.approval.codes`); true when it changed. Never one's own.
   */
  async setOwnRight(
    tx: Tx,
    actor: AuthContext,
    userId: number,
    permission: Permission,
    granted: boolean,
  ): Promise<boolean> {
    if (!STAFF_APP_MENU_PERMISSIONS.includes(permission))
      throw invalid('permission', 'staffAppMenu', 'not a staff app menu right');
    if (userId === actor.userId)
      throw new AppError('SELF_EDIT_FORBIDDEN', 'users cannot change their own access', {
        id: userId,
      });
    const [user] = await tx
      .select({ id: users.id, status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!user) throw new AppError('NOT_FOUND', `user ${userId} not found`, { id: userId });
    const where = and(
      eq(userExtraPermissions.userId, userId),
      eq(userExtraPermissions.permissionCode, permission),
    );
    const [held] = await tx
      .select({ code: userExtraPermissions.permissionCode })
      .from(userExtraPermissions)
      .where(where);
    if (Boolean(held) === granted) return false;
    if (granted) {
      if (user.status !== 'ACTIVE')
        throw new AppError('CONFLICT', 'the account is disabled', { id: userId });
      await tx
        .insert(userExtraPermissions)
        .values({ userId, permissionCode: permission, grantedBy: actor.userId });
    } else {
      await tx.delete(userExtraPermissions).where(where);
    }
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'users',
      entityId: userId,
      before: { extraPermission: permission, granted: !granted },
      after: { extraPermission: permission, granted },
    });
    return true;
  }

  /** Replaces the person's own menu rights; ADMIN only (the route's right), never their own. */
  async setExtras(
    actor: AuthContext,
    userId: number,
    permissions: readonly string[],
  ): Promise<StaffAppMenuPerson> {
    const wanted = [...new Set(permissions)].sort();
    for (const code of wanted) {
      if (!isStaffAppMenuPermission(code))
        throw invalid('permissions', 'staffAppMenu', `${code} is not a staff app menu right`);
    }
    if (userId === actor.userId)
      throw new AppError('SELF_EDIT_FORBIDDEN', 'users cannot change their own access', {
        id: userId,
      });
    await inTransaction(this.db, async (tx) => {
      const [user] = await tx
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!user) throw new AppError('NOT_FOUND', `user ${userId} not found`, { id: userId });
      if (user.status !== 'ACTIVE')
        throw new AppError('CONFLICT', 'the account is disabled', { id: userId });
      const held = await tx
        .select({ code: userExtraPermissions.permissionCode })
        .from(userExtraPermissions)
        .where(eq(userExtraPermissions.userId, userId));
      const before = held.map((row) => row.code).sort();
      const removed = before.filter((code) => !wanted.includes(code));
      const added = wanted.filter((code) => !before.includes(code));
      if (removed.length === 0 && added.length === 0) return;
      if (removed.length)
        await tx
          .delete(userExtraPermissions)
          .where(
            and(
              eq(userExtraPermissions.userId, userId),
              inArray(userExtraPermissions.permissionCode, removed),
            ),
          );
      if (added.length)
        await tx
          .insert(userExtraPermissions)
          .values(
            added.map((permissionCode) => ({ userId, permissionCode, grantedBy: actor.userId })),
          );
      await this.audit.record(tx, actor, {
        action: 'UPDATE',
        entity: 'users',
        entityId: userId,
        before: { extraPermissions: before },
        after: { extraPermissions: wanted },
      });
    });
    const person = (await this.list()).find((row) => row.id === userId);
    if (!person) throw new AppError('NOT_FOUND', `user ${userId} not found`, { id: userId });
    return person;
  }
}
