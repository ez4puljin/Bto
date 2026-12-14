import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type {
  EdgeApproval,
  EdgeApprovalCode,
  EdgeApprover,
  EdgeCashier,
  EdgeLoginResponse,
  EdgeSupervisor,
  SnapshotCashier,
  VoidReason,
} from '@tugeel/shared/pos';
import { isPin, pinWeakness } from '@tugeel/shared/pos';
import { verify } from 'argon2';
import { eq } from 'drizzle-orm';
import type { ErrorCode } from '@tugeel/shared';
import { AppError, invalid, type ProblemParams } from '../../common/errors/app-error';
import { ApprovalAsksService } from './approval-asks.service';
import { CentralClient, CentralError } from './central.client';
import { EdgeLinkService } from './edge-link.service';
import { EDGE_DB, type EdgeDb } from '../db/edge-db';
import { edgePinAttempts } from '../db/schema';
import type { BoundDevice } from './devices.service';
import { SnapshotStore, tillSettingsOf } from './snapshot.store';

/** A kiosk session: one cashier at one till for twelve hours. */
export interface KioskClaims {
  sub: number;
  till: string;
  dev: number;
  name: string;
  sup: boolean;
}

const SESSION_HOURS = 12;
const MAX_FAILURES = 5;
const LOCK_MS = 60_000;
/** ADR-0270: the centre answers a typed approval code within this, or the till offers the PIN. */
const CODE_TIMEOUT_MS = 8_000;
/** ADR-0360: the centre answers a PIN change within this, or the till says it was not changed. */
const PIN_CHANGE_TIMEOUT_MS = 10_000;
/** What the centre may refuse a PIN change with, passed to the till as it came. */
const PIN_CHANGE_REFUSALS: ReadonlySet<string> = new Set<ErrorCode>([
  'POS_PIN_INVALID',
  'POS_CASHIER_LOCKED',
  'POS_PIN_WEAK',
  'POS_CASHIER_INACTIVE',
]);

/**
 * Cashiers sign in at a till with their six-digit PIN (ADR-0063 #6), checked offline against the
 * keyed argon2id hash in the snapshot with the PIN key the edge shares with the centre. Five wrong
 * PINs in a row lock the cashier on this edge for a minute. A supervisor's PIN approves a void or
 * a return the same way (ADR-0104), with the same lock.
 */
@Injectable()
export class KioskAuthService {
  constructor(
    @Inject(EDGE_DB) private readonly db: EdgeDb,
    private readonly link: EdgeLinkService,
    private readonly store: SnapshotStore,
    private readonly jwt: JwtService,
    private readonly central: CentralClient,
    private readonly asks: ApprovalAsksService,
  ) {}

  /** ADR-0270: wrong approval codes in a row on each till, and until when the till is locked. */
  private readonly codeFailures = new Map<string, { count: number; lockedUntil: number }>();

  /** The till's sign-in list: active cashiers with a PIN, by name — the till's own when it has a list (ADR-0124). */
  cashiers(tillCode?: string): { userId: number; fullName: string; photo: boolean }[] {
    const allowed = this.allowedOf(tillCode, 'cashierUserIds');
    const tillId = this.tillIdOf(tillCode);
    return [...this.store.get().cashiers.values()]
      .filter((cashier) => cashier.status === 'ACTIVE' && cashier.pinHash !== null)
      .filter((cashier) => allowed === null || allowed.has(cashier.userId))
      .filter((cashier) => worksTill(cashier, tillId))
      .map((cashier) => ({
        userId: cashier.userId,
        fullName: cashier.fullName,
        photo: Boolean(cashier.photoUrl),
      }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
  }

  /**
   * Who may approve with a PIN at the till, by name: active cashiers holding `pos.till.supervise`
   * or the «Ахлах касс» tick (`pos.approval.codes`, owner 2026-12-14: a senior cashier approves
   * returns too), the till's own list when it has one (ADR-0124), and a senior cashier with their
   * own tills only at those (ADR-0332).
   */
  supervisors(tillCode?: string): EdgeSupervisor[] {
    const allowed = this.allowedOf(tillCode, 'supervisorUserIds');
    return [...this.store.get().cashiers.values()]
      .filter((cashier) => approvesByPin(cashier) && cashier.status === 'ACTIVE' && cashier.pinHash)
      .filter((cashier) => allowed === null || allowed.has(cashier.userId))
      .filter((cashier) => tillCode === undefined || this.approvesAt(cashier.userId, tillCode))
      .map((cashier) => ({ userId: cashier.userId, fullName: cashier.fullName }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName, 'mn'));
  }

  /**
   * The approver of a void or a return: a supervisor whose PIN is right (the signed-in cashier
   * may approve their own action when they are one). Without an approval: null when the store's settings do
   * not ask for one, else `POS_SUPERVISOR_REQUIRED`.
   */
  /** The id of the till with this code, or null (no till named: no narrowing). */
  private tillIdOf(tillCode: string | undefined): number | null {
    if (tillCode === undefined) return null;
    return this.store.get().tills.get(tillCode)?.id ?? null;
  }

  /** A till's list of a role as a set, or null when the till has none (everyone admitted). */
  allowedOf(
    tillCode: string | undefined,
    role: 'cashierUserIds' | 'supervisorUserIds',
  ): ReadonlySet<number> | null {
    if (tillCode === undefined) return null;
    const list = this.store.get().tills.get(tillCode)?.[role];
    return list && list.length > 0 ? new Set(list) : null;
  }

  /**
   * Owner 2026-12-11 (ADR-0332): whether this approver answers the voids of this till. A senior
   * cashier with their own tills («Кассчид») approves only there; one without (the floor organiser,
   * the admin) approves at every till.
   */
  approvesAt(userId: number, tillCode: string): boolean {
    const own = this.store.get().cashiers.get(userId)?.tillIds ?? [];
    if (own.length === 0) return true;
    const tillId = this.tillIdOf(tillCode);
    return tillId !== null && own.includes(tillId);
  }

  async approve(
    approval: EdgeApproval | null,
    tillCode?: string,
    codePurpose?: VoidReason,
  ): Promise<EdgeApprover | null> {
    if (!approval) {
      // ADR-0289: the till's own rule over the store's.
      if (tillSettingsOf(this.store.get(), tillCode).supervisorRequired) {
        throw new AppError('POS_SUPERVISOR_REQUIRED', 'a supervisor must approve this');
      }
      return null;
    }
    if (approval.requestId !== undefined) {
      // Owner 2026-12-08: a senior cashier pressed «Зөвшөөрөх» on their own till.
      if (!codePurpose) throw invalid('requestId', 'pin', 'this step is approved with a PIN');
      return this.asks.consume(approval.requestId, tillCode, codePurpose);
    }
    if (approval.code !== undefined) {
      // ADR-0270: a code approves taking goods off a cart; returns and the rest keep the PIN.
      if (!codePurpose) throw invalid('code', 'pin', 'this step is approved with a PIN');
      return this.approveByCode(approval.code, tillCode, codePurpose);
    }
    if (approval.supervisorUserId === undefined || approval.pin === undefined) {
      throw new AppError('POS_SUPERVISOR_REQUIRED', 'a supervisor must approve this');
    }
    const supervisor = await this.verifyPin(approval.supervisorUserId, approval.pin);
    const allowed = this.allowedOf(tillCode, 'supervisorUserIds');
    if (allowed && !allowed.has(supervisor.userId)) {
      throw new AppError(
        'POS_SUPERVISOR_NOT_ON_TILL',
        `user ${supervisor.userId} does not approve here`,
        {
          userId: supervisor.userId,
          tillCode: tillCode ?? null,
        },
      );
    }
    if (!approvesByPin(supervisor)) {
      throw new AppError('POS_SUPERVISOR_REQUIRED', `user ${supervisor.userId} cannot approve`, {
        userId: supervisor.userId,
      });
    }
    if (tillCode !== undefined && !this.approvesAt(supervisor.userId, tillCode)) {
      throw new AppError(
        'POS_SUPERVISOR_NOT_ON_TILL',
        `user ${supervisor.userId} does not approve here`,
        { userId: supervisor.userId, tillCode },
      );
    }
    return supervisor;
  }

  /**
   * ADR-0270: a head cashier's or a floor organizer's one-minute code, taken once by the centre,
   * which answers whose it was. Five wrong codes in a row lock the till's codes for a minute; a
   * centre that does not answer leaves the supervisor's PIN to the till.
   */
  private async approveByCode(
    code: string,
    tillCode: string | undefined,
    purpose: string,
  ): Promise<EdgeApprover> {
    const key = tillCode ?? '';
    const now = Date.now();
    const failures = this.codeFailures.get(key);
    if (failures && failures.lockedUntil > now) {
      throw new AppError('POS_APPROVAL_CODE_LOCKED', 'too many wrong codes', {
        retryAfterSeconds: Math.ceil((failures.lockedUntil - now) / 1000),
      });
    }
    try {
      const approver = await this.central.consumeApprovalCode(
        { code, tillCode: key, purpose },
        CODE_TIMEOUT_MS,
      );
      this.codeFailures.delete(key);
      return { userId: approver.userId, fullName: approver.fullName };
    } catch (error: unknown) {
      if (error instanceof CentralError && error.code === 'POS_APPROVAL_CODE_INVALID') {
        const count = (failures?.count ?? 0) + 1;
        this.codeFailures.set(key, {
          count: count >= MAX_FAILURES ? 0 : count,
          lockedUntil: count >= MAX_FAILURES ? now + LOCK_MS : 0,
        });
        throw new AppError('POS_APPROVAL_CODE_INVALID', 'the code is wrong, used or expired');
      }
      if (error instanceof CentralError && error.code === 'POS_APPROVAL_CODE_NOT_HERE') {
        throw new AppError('POS_APPROVAL_CODE_NOT_HERE', 'a code of another till', {
          tillCode: key,
        });
      }
      throw new AppError('POS_APPROVAL_CODE_OFFLINE', 'the centre did not check the code');
    }
  }

  async login(device: BoundDevice, userId: number, pin: string): Promise<EdgeLoginResponse> {
    const allowed = this.allowedOf(device.tillCode, 'cashierUserIds');
    if (allowed && !allowed.has(userId)) {
      throw new AppError(
        'POS_CASHIER_NOT_ON_TILL',
        `cashier ${userId} is not on ${device.tillCode}`,
        {
          userId,
          tillCode: device.tillCode,
        },
      );
    }
    const own = this.store.get().cashiers.get(userId);
    if (own && !worksTill(own, this.tillIdOf(device.tillCode))) {
      throw new AppError(
        'POS_CASHIER_NOT_ON_TILL',
        `cashier ${userId} is not on ${device.tillCode}`,
        { userId, tillCode: device.tillCode },
      );
    }
    const cashier = await this.verifyPin(userId, pin);
    const claims: KioskClaims = {
      sub: userId,
      till: device.tillCode,
      dev: device.id,
      name: cashier.fullName,
      sup: cashier.supervisor,
    };
    const token = await this.jwt.signAsync(claims, { expiresIn: `${SESSION_HOURS}h` });
    return {
      token,
      expiresAt: new Date(Date.now() + SESSION_HOURS * 3_600_000).toISOString(),
      cashier: {
        userId,
        fullName: cashier.fullName,
        supervisor: cashier.supervisor,
        approvalCodes: cashier.approvalCodes === true,
      },
    };
  }

  /** An active cashier's PIN against the snapshot's hash, counting wrong ones. */
  private async verifyPin(
    userId: number,
    pin: string,
  ): Promise<SnapshotCashier & { pinHash: string }> {
    const cashier = this.store.get().cashiers.get(userId);
    if (!cashier || cashier.status !== 'ACTIVE' || cashier.pinHash === null) {
      throw new AppError('POS_CASHIER_INACTIVE', `cashier ${userId} cannot sign in`, { userId });
    }
    const [attempts] = await this.db
      .select()
      .from(edgePinAttempts)
      .where(eq(edgePinAttempts.userId, userId));
    if (attempts?.lockedUntil && attempts.lockedUntil.getTime() > Date.now()) {
      throw new AppError('POS_CASHIER_LOCKED', 'too many wrong PINs', {
        until: attempts.lockedUntil.toISOString(),
      });
    }
    const ok =
      isPin(pin) &&
      (await verify(cashier.pinHash, pin, { secret: this.link.pinKey() }).catch(() => false));
    if (!ok) {
      const failed = (attempts?.failedCount ?? 0) + 1;
      const lock = failed >= MAX_FAILURES;
      await this.db
        .insert(edgePinAttempts)
        .values({
          userId,
          failedCount: lock ? 0 : failed,
          lockedUntil: lock ? new Date(Date.now() + LOCK_MS) : null,
        })
        .onConflictDoUpdate({
          target: edgePinAttempts.userId,
          set: {
            failedCount: lock ? 0 : failed,
            lockedUntil: lock ? new Date(Date.now() + LOCK_MS) : null,
          },
        });
      if (lock) {
        throw new AppError('POS_CASHIER_LOCKED', 'too many wrong PINs', {
          until: new Date(Date.now() + LOCK_MS).toISOString(),
        });
      }
      throw new AppError('POS_PIN_INVALID', 'wrong PIN', { attemptsLeft: MAX_FAILURES - failed });
    }
    if (attempts) {
      await this.db.delete(edgePinAttempts).where(eq(edgePinAttempts.userId, userId));
    }
    return { ...cashier, pinHash: cashier.pinHash };
  }

  /** The cashier of a session, still active in the snapshot and at the same device. */
  async verify(device: BoundDevice, token: string | undefined): Promise<EdgeCashier> {
    if (!token) throw new AppError('POS_SESSION_EXPIRED', 'no session');
    let claims: KioskClaims;
    try {
      claims = await this.jwt.verifyAsync<KioskClaims>(token);
    } catch {
      throw new AppError('POS_SESSION_EXPIRED', 'session expired or invalid');
    }
    if (claims.dev !== device.id || claims.till !== device.tillCode) {
      throw new AppError('POS_SESSION_EXPIRED', 'session of another device');
    }
    const cashier = this.store.get().cashiers.get(claims.sub);
    if (!cashier || cashier.status !== 'ACTIVE') {
      throw new AppError('POS_SESSION_EXPIRED', 'cashier no longer active');
    }
    return {
      userId: claims.sub,
      fullName: cashier.fullName,
      supervisor: cashier.supervisor,
      approvalCodes: cashier.approvalCodes === true,
    };
  }

  /**
   * ADR-0360: the signed-in cashier's own new PIN. The old PIN is checked here first, against the
   * snapshot with the sign-in's count and lock, and the new one against the same rule the centre
   * keeps (`pinWeakness`); then the centre checks the old PIN again and keeps the new hash. A PIN
   * is never changed offline (`POS_PIN_CHANGE_OFFLINE`): the other tills and the admin would hold
   * another PIN than this edge. The caller pulls the snapshot at once so the new PIN signs in here.
   */
  async changePin(
    device: BoundDevice,
    cashier: EdgeCashier,
    oldPin: string,
    newPin: string,
  ): Promise<{ pinSetAt: string }> {
    const weakness = pinWeakness(newPin, oldPin);
    if (weakness !== null) {
      throw new AppError('POS_PIN_WEAK', `new PIN refused: ${weakness}`, { reason: weakness });
    }
    await this.verifyPin(cashier.userId, oldPin);
    try {
      return await this.central.changeCashierPin(
        { userId: cashier.userId, oldPin, newPin, tillCode: device.tillCode },
        PIN_CHANGE_TIMEOUT_MS,
      );
    } catch (error: unknown) {
      if (error instanceof CentralError && error.code && PIN_CHANGE_REFUSALS.has(error.code)) {
        throw new AppError(
          error.code as ErrorCode,
          error.message,
          (error.params ?? undefined) as ProblemParams | undefined,
        );
      }
      throw new AppError('POS_PIN_CHANGE_OFFLINE', 'the centre did not change the PIN');
    }
  }

  /**
   * ADR-0294: the signed-in senior cashier's one-minute void code (ADR-0270), from the centre,
   * which issues it; `FORBIDDEN` for a cashier not shown codes, `POS_APPROVAL_CODE_OFFLINE` while
   * the centre does not answer.
   */
  async approvalCode(cashier: EdgeCashier): Promise<EdgeApprovalCode> {
    if (!this.store.get().cashiers.get(cashier.userId)?.approvalCodes) {
      throw new AppError('FORBIDDEN', 'this cashier is not shown approval codes');
    }
    try {
      return await this.central.issueApprovalCode({ userId: cashier.userId }, CODE_TIMEOUT_MS);
    } catch (error: unknown) {
      if (error instanceof CentralError && error.code === 'FORBIDDEN') {
        throw new AppError('FORBIDDEN', 'the centre does not show this cashier codes');
      }
      throw new AppError('POS_APPROVAL_CODE_OFFLINE', 'the centre did not issue a code');
    }
  }
}

/** A senior cashier approves with a PIN: by `pos.till.supervise` or by the «Ахлах касс» tick (owner 2026-12-14). */
function approvesByPin(cashier: { supervisor: boolean; approvalCodes?: boolean }): boolean {
  return cashier.supervisor || cashier.approvalCodes === true;
}

/** Whether a cashier's own list (owner 2026-11-17) admits the till; an empty list admits every till. */
function worksTill(cashier: { tillIds?: number[] }, tillId: number | null): boolean {
  const list = cashier.tillIds ?? [];
  return tillId === null || list.length === 0 || list.includes(tillId);
}
