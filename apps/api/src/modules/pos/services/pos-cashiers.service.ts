import { Inject, Injectable } from '@nestjs/common';
import { isPin, pinWeakness, type PosStatus } from '@tugeel/shared/pos';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  AuditService,
  type AuthContext,
  StaffAppMenusService,
  UserNamesService,
} from '../../identity';
import { PinHasher } from '../pin-hasher';
import { posCashiers, posCashierTills, posTills } from '../schema';

export interface Cashier {
  userId: number;
  username: string;
  phone: string | null;
  fullName: string;
  userStatus: 'ACTIVE' | 'DISABLED';
  status: PosStatus;
  pinSetAt: Date;
  pinSetByName: string | null;
  failedCount: number;
  lockedUntil: Date | null;
  /** Holds `pos.till.supervise` (ADR-0124: the admin's supervisor picker). */
  supervisor: boolean;
  /**
   * «Ахлах касс» (ADR-0294): holds `pos.approval.codes`, so the till's menu, the web and the staff
   * app show them the one-minute void code (ADR-0270).
   */
  senior: boolean;
  /** The position gives the code right, so the cashiers page's tick cannot take it away. */
  seniorByPosition: boolean;
  /** The tills the cashier works (owner 2026-11-17); empty: every till. */
  tillIds: number[];
}

/** Wrong PINs before a cashier waits (the kiosk shows the lock); the count resets on success. */
const LOCK_AFTER = 5;
const LOCK_MINUTES = 1;

/**
 * Who may work a till and the PIN they log in with (ADR-0063 #6). The PIN is set by an admin,
 * never shown again, and kept as a keyed argon2id hash the store's edge receives in its snapshot.
 */
@Injectable()
export class PosCashiersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly hasher: PinHasher,
    private readonly menus: StaffAppMenusService,
  ) {}

  async list(): Promise<Cashier[]> {
    const rows = await this.db.select().from(posCashiers);
    const users = await this.names.summariesOf(rows.map((row) => row.userId));
    const setBy = await this.names.namesOf(
      rows.flatMap((row) => (row.pinSetBy === null ? [] : [row.pinSetBy])),
    );
    const supervisors = await this.names.holdersOf(
      'pos.till.supervise',
      rows.map((row) => row.userId),
    );
    const ids = rows.map((row) => row.userId);
    const seniors = await this.names.holdersOf('pos.approval.codes', ids);
    const seniorsByPosition = await this.names.positionHoldersOf('pos.approval.codes', ids);
    const tills = await this.tillsByCashier();
    const cashiers: Cashier[] = [];
    for (const row of rows) {
      const user = users.get(row.userId);
      if (!user) continue;
      cashiers.push({
        userId: row.userId,
        username: user.username,
        phone: user.phone,
        fullName: user.fullName,
        userStatus: user.status,
        status: row.status,
        pinSetAt: row.pinSetAt,
        pinSetByName: row.pinSetBy === null ? null : (setBy.get(row.pinSetBy) ?? null),
        failedCount: row.failedCount,
        lockedUntil: row.lockedUntil,
        supervisor: supervisors.has(row.userId),
        senior: seniors.has(row.userId),
        seniorByPosition: seniorsByPosition.has(row.userId),
        tillIds: tills.get(row.userId) ?? [],
      });
    }
    cashiers.sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn') || a.userId - b.userId);
    return cashiers;
  }

  async get(userId: number): Promise<Cashier> {
    const found = (await this.list()).find((cashier) => cashier.userId === userId);
    if (!found) throw notFound('pos_cashier', userId);
    return found;
  }

  /**
   * Sets (or replaces) a user's PIN and makes them an active cashier; `tillIds`, when given, are
   * the tills they work (empty: every till), saved in the same transaction.
   */
  async setPin(
    ctx: AuthContext,
    userId: number,
    pin: string,
    tillIds?: readonly number[],
  ): Promise<Cashier> {
    if (!isPin(pin)) throw invalid('pin', 'pattern', 'six digits');
    const user = (await this.names.summariesOf([userId])).get(userId);
    if (!user) throw notFound('user', userId);
    if (user.status !== 'ACTIVE') {
      throw new AppError('ACCOUNT_DISABLED', `user ${userId} is disabled`, { id: userId });
    }
    const pinHash = await this.hasher.hash(pin);
    await inTransaction(this.db, async (tx) => {
      await tx
        .insert(posCashiers)
        .values({ userId, pinHash, pinSetBy: ctx.userId })
        .onConflictDoUpdate({
          target: posCashiers.userId,
          set: {
            pinHash,
            pinSetAt: sql`now()`,
            pinSetBy: ctx.userId,
            status: 'ACTIVE',
            failedCount: 0,
            lockedUntil: null,
            updatedAt: sql`now()`,
          },
        });
      await this.audit.record(tx, ctx, {
        action: 'PIN_SET',
        entity: 'pos_cashiers',
        entityId: userId,
        after: { userId },
      });
      if (tillIds !== undefined) await this.replaceTills(tx, ctx, userId, tillIds);
    });
    return this.get(userId);
  }

  /** The tills a cashier works (owner 2026-11-17): only active tills; empty means every till. */
  async setTills(ctx: AuthContext, userId: number, tillIds: readonly number[]): Promise<Cashier> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select({ userId: posCashiers.userId })
        .from(posCashiers)
        .where(eq(posCashiers.userId, userId))
        .for('update');
      if (!row) throw notFound('pos_cashier', userId);
      await this.replaceTills(tx, ctx, userId, tillIds);
    });
    return this.get(userId);
  }

  /**
   * «Ахлах касс» (ADR-0294): gives or takes the cashier's own `pos.approval.codes`, the right the
   * one-minute void code is shown by (ADR-0270). A position's right stays whatever the tick says.
   */
  async setSenior(ctx: AuthContext, userId: number, senior: boolean): Promise<Cashier> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select({ userId: posCashiers.userId })
        .from(posCashiers)
        .where(eq(posCashiers.userId, userId))
        .for('update');
      if (!row) throw notFound('pos_cashier', userId);
      await this.menus.setOwnRight(tx, ctx, userId, 'pos.approval.codes', senior);
    });
    return this.get(userId);
  }

  /**
   * Whether the cashier works this till by their own list (owner 2026-11-17); the till's list
   * (ADR-0124) is checked apart. Refuses with `POS_CASHIER_NOT_ON_TILL`.
   */
  async assertWorksTill(tx: Tx, userId: number, till: { id: number; code: string }): Promise<void> {
    const rows = await tx
      .select({ tillId: posCashierTills.tillId })
      .from(posCashierTills)
      .where(eq(posCashierTills.userId, userId));
    if (rows.length === 0 || rows.some((row) => row.tillId === till.id)) return;
    throw new AppError('POS_CASHIER_NOT_ON_TILL', `cashier ${userId} is not on ${till.code}`, {
      userId,
      tillCode: till.code,
    });
  }

  /** Every cashier's own tills, in id order; a cashier without rows is absent (every till). */
  async tillsByCashier(executor: Db | Tx = this.db): Promise<Map<number, number[]>> {
    const rows = await executor
      .select({ userId: posCashierTills.userId, tillId: posCashierTills.tillId })
      .from(posCashierTills)
      .orderBy(asc(posCashierTills.userId), asc(posCashierTills.tillId));
    const out = new Map<number, number[]>();
    for (const row of rows) {
      const list = out.get(row.userId) ?? [];
      list.push(row.tillId);
      out.set(row.userId, list);
    }
    return out;
  }

  private async replaceTills(
    tx: Tx,
    ctx: AuthContext,
    userId: number,
    tillIds: readonly number[],
  ): Promise<void> {
    const wanted = [...new Set(tillIds)].sort((a, b) => a - b);
    if (wanted.length > 0) {
      const active = new Set(
        (
          await tx
            .select({ id: posTills.id })
            .from(posTills)
            .where(and(inArray(posTills.id, wanted), eq(posTills.status, 'ACTIVE')))
        ).map((row) => row.id),
      );
      const missing = wanted.find((id) => !active.has(id));
      if (missing !== undefined) {
        throw invalid('tillIds', 'till', `till ${missing} is not an active till`);
      }
    }
    const before = (
      await tx
        .select({ tillId: posCashierTills.tillId })
        .from(posCashierTills)
        .where(eq(posCashierTills.userId, userId))
    )
      .map((row) => row.tillId)
      .sort((a, b) => a - b);
    if (before.length === wanted.length && before.every((id, i) => id === wanted[i])) return;
    await tx.delete(posCashierTills).where(eq(posCashierTills.userId, userId));
    if (wanted.length > 0) {
      await tx.insert(posCashierTills).values(wanted.map((tillId) => ({ userId, tillId })));
    }
    await this.audit.record(tx, ctx, {
      action: 'UPDATE',
      entity: 'pos_cashiers',
      entityId: userId,
      before: { tillIds: before },
      after: { tillIds: wanted },
    });
  }

  async setStatus(ctx: AuthContext, userId: number, status: PosStatus): Promise<Cashier> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select({ status: posCashiers.status })
        .from(posCashiers)
        .where(eq(posCashiers.userId, userId));
      if (!row) throw notFound('pos_cashier', userId);
      await tx
        .update(posCashiers)
        .set({ status, updatedAt: sql`now()` })
        .where(eq(posCashiers.userId, userId));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_cashiers',
        entityId: userId,
        before: { status: row.status },
        after: { status },
      });
    });
    return this.get(userId);
  }

  async unlock(ctx: AuthContext, userId: number): Promise<Cashier> {
    await inTransaction(this.db, async (tx) => {
      const updated = await tx
        .update(posCashiers)
        .set({ failedCount: 0, lockedUntil: null, updatedAt: sql`now()` })
        .where(eq(posCashiers.userId, userId))
        .returning({ userId: posCashiers.userId });
      if (updated.length === 0) throw notFound('pos_cashier', userId);
      await this.audit.record(tx, ctx, {
        action: 'UNLOCK',
        entity: 'pos_cashiers',
        entityId: userId,
      });
    });
    return this.get(userId);
  }

  /** True when the PIN is right; counts failures and locks after too many (the centre's copy). */
  async verifyPin(userId: number, pin: string): Promise<boolean> {
    return inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(posCashiers)
        .where(eq(posCashiers.userId, userId))
        .for('update');
      if (!row || row.status !== 'ACTIVE') {
        await this.hasher.verify(null, pin);
        return false;
      }
      if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) return false;
      const ok = await this.hasher.verify(row.pinHash, pin);
      await tx
        .update(posCashiers)
        .set(
          ok
            ? { failedCount: 0, lockedUntil: null, updatedAt: sql`now()` }
            : {
                failedCount: row.failedCount + 1,
                lockedUntil:
                  row.failedCount + 1 >= LOCK_AFTER
                    ? new Date(Date.now() + LOCK_MINUTES * 60_000)
                    : null,
                updatedAt: sql`now()`,
              },
        )
        .where(eq(posCashiers.userId, userId));
      return ok;
    });
  }

  /**
   * ADR-0360: a cashier changes their own PIN at the till, the store's edge asking for them after
   * it checked the old PIN against its snapshot. The centre checks the old PIN again (its copy is
   * the truth: an admin may have set a new one since the edge's last pull), with the same count
   * and lock as `verifyPin`, refuses a weak new PIN (`POS_PIN_WEAK` with `reason`), and keeps the
   * new hash with the cashier as the one who set it. The audit names the cashier, the edge and the
   * till, never a PIN. The admin's `setPin` stays the way back for a forgotten PIN.
   */
  async changeOwnPin(
    edge: { code: string },
    input: { userId: number; oldPin: string; newPin: string; tillCode: string },
  ): Promise<{ pinSetAt: Date }> {
    const { userId, oldPin, newPin } = input;
    const weakness = pinWeakness(newPin, oldPin);
    if (weakness !== null) {
      throw new AppError('POS_PIN_WEAK', `new PIN refused: ${weakness}`, { reason: weakness });
    }
    const user = (await this.names.summariesOf([userId])).get(userId);
    const newHash = await this.hasher.hash(newPin);
    const outcome = await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(posCashiers)
        .where(eq(posCashiers.userId, userId))
        .for('update');
      if (!row || row.status !== 'ACTIVE' || !user || user.status !== 'ACTIVE') {
        await this.hasher.verify(null, oldPin);
        return { kind: 'INACTIVE' } as const;
      }
      if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) {
        return { kind: 'LOCKED', until: row.lockedUntil } as const;
      }
      if (!isPin(oldPin) || !(await this.hasher.verify(row.pinHash, oldPin))) {
        const failed = row.failedCount + 1;
        const lockedUntil =
          failed >= LOCK_AFTER ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null;
        await tx
          .update(posCashiers)
          .set({ failedCount: failed, lockedUntil, updatedAt: sql`now()` })
          .where(eq(posCashiers.userId, userId));
        return lockedUntil
          ? ({ kind: 'LOCKED', until: lockedUntil } as const)
          : ({ kind: 'WRONG', attemptsLeft: LOCK_AFTER - failed } as const);
      }
      const [updated] = await tx
        .update(posCashiers)
        .set({
          pinHash: newHash,
          pinSetAt: sql`now()`,
          pinSetBy: userId,
          failedCount: 0,
          lockedUntil: null,
          updatedAt: sql`now()`,
        })
        .where(eq(posCashiers.userId, userId))
        .returning({ pinSetAt: posCashiers.pinSetAt });
      await this.audit.record(
        tx,
        { kind: 'STAFF', userId },
        {
          action: 'PIN_CHANGED_BY_SELF',
          entity: 'pos_cashiers',
          entityId: userId,
          after: { userId, edge: edge.code, tillCode: input.tillCode },
        },
      );
      return { kind: 'CHANGED', pinSetAt: updated?.pinSetAt ?? new Date() } as const;
    });
    switch (outcome.kind) {
      case 'CHANGED':
        return { pinSetAt: outcome.pinSetAt };
      case 'INACTIVE':
        throw new AppError('POS_CASHIER_INACTIVE', `user ${userId} is not an active cashier`, {
          userId,
        });
      case 'LOCKED':
        throw new AppError('POS_CASHIER_LOCKED', 'too many wrong PINs', {
          until: outcome.until.toISOString(),
        });
      case 'WRONG':
        throw new AppError('POS_PIN_INVALID', 'wrong PIN', {
          attemptsLeft: outcome.attemptsLeft,
        });
    }
  }

  /** The cashier a replayed document names must be an active cashier and an active user. */
  async assertActive(userId: number, tx: Tx): Promise<{ userId: number; fullName: string }> {
    const [row] = await tx
      .select({ status: posCashiers.status })
      .from(posCashiers)
      .where(eq(posCashiers.userId, userId));
    const user = (await this.names.summariesOf([userId])).get(userId);
    if (!row || row.status !== 'ACTIVE' || !user || user.status !== 'ACTIVE') {
      throw new AppError('POS_CASHIER_INACTIVE', `user ${userId} is not an active cashier`, {
        userId,
      });
    }
    return { userId, fullName: user.fullName };
  }
}
