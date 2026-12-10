import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { POS_LIMITS } from '@tugeel/shared/pos';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, UserNamesService } from '../../identity';
import { posApprovalCodes, posCashierTills, posCashiers, posTills } from '../schema';
import type { EdgeNode } from './pos-edge-nodes.service';

/** The code a head cashier or a floor organizer is shown now, and until when it holds. */
export interface ApprovalCodeView {
  code: string;
  issuedAt: Date;
  expiresAt: Date;
  serverTime: Date;
}

/** A code typed at a till a little after its minute ran out still counts: the cashier was typing. */
const GRACE_SECONDS = 15;
/** One lock for issuing, so two people are never shown the same open code. */
const ISSUE_LOCK = 270_001;

/**
 * ADR-0270: the one-minute codes a till's void is approved with, in place of a supervisor's PIN.
 * Each holder of `pos.approval.codes` has at most one code in force; it changes every minute, and
 * once a till has used it the next one is issued at once. The till's edge hands a typed code here
 * (`consume`), which takes it once and answers whose it was: that person is the void's approver.
 */
@Injectable()
export class PosApprovalCodesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly names: UserNamesService,
  ) {}

  /** The person's code in force, or a new one when the last ran out or was used. */
  async current(ctx: AuthContext): Promise<ApprovalCodeView> {
    return this.currentFor(ctx.userId);
  }

  /**
   * ADR-0294: a senior cashier's code for the till's own menu, asked by the store's edge. Only an
   * active cashier of an active account who holds `pos.approval.codes` now; else `FORBIDDEN`.
   */
  async currentForTill(userId: number): Promise<ApprovalCodeView> {
    const [cashier] = await this.db
      .select({ status: posCashiers.status })
      .from(posCashiers)
      .where(eq(posCashiers.userId, userId));
    const user = (await this.names.summariesOf([userId])).get(userId);
    const holds = (await this.names.holdersOf('pos.approval.codes', [userId])).has(userId);
    if (cashier?.status !== 'ACTIVE' || user?.status !== 'ACTIVE' || !holds) {
      throw new AppError('FORBIDDEN', `user ${userId} is not shown approval codes`, { userId });
    }
    return this.currentFor(userId);
  }

  private async currentFor(userId: number): Promise<ApprovalCodeView> {
    return inTransaction(this.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${ISSUE_LOCK})`);
      const now = new Date();
      const [open] = await tx
        .select()
        .from(posApprovalCodes)
        .where(
          and(
            eq(posApprovalCodes.userId, userId),
            isNull(posApprovalCodes.usedAt),
            gt(posApprovalCodes.expiresAt, now),
          ),
        )
        .orderBy(desc(posApprovalCodes.id))
        .limit(1);
      if (open) {
        return {
          code: open.code,
          issuedAt: open.issuedAt,
          expiresAt: open.expiresAt,
          serverTime: now,
        };
      }
      const taken = new Set(
        (
          await tx
            .select({ code: posApprovalCodes.code })
            .from(posApprovalCodes)
            .where(
              and(
                isNull(posApprovalCodes.usedAt),
                gt(posApprovalCodes.expiresAt, new Date(now.getTime() - GRACE_SECONDS * 1000)),
              ),
            )
        ).map((row) => row.code),
      );
      let code = newCode();
      while (taken.has(code)) code = newCode();
      const expiresAt = new Date(now.getTime() + POS_LIMITS.approvalCodeSeconds * 1000);
      const [row] = await tx
        .insert(posApprovalCodes)
        .values({ userId, code, issuedAt: now, expiresAt })
        .returning();
      if (!row) throw new Error('no approval code row');
      return { code: row.code, issuedAt: row.issuedAt, expiresAt: row.expiresAt, serverTime: now };
    });
  }

  /**
   * A till's typed code, taken once: its owner, or `POS_APPROVAL_CODE_INVALID` for a code that is
   * wrong, used or ran out, `POS_APPROVAL_CODE_NOT_HERE` for a code of a senior cashier of another
   * till (ADR-0332; the code is not taken).
   */
  async consume(
    node: EdgeNode,
    input: { code: string; tillCode: string; purpose: string },
  ): Promise<{ userId: number; fullName: string }> {
    const userId = await inTransaction(this.db, async (tx) => {
      const live = and(
        eq(posApprovalCodes.code, input.code),
        isNull(posApprovalCodes.usedAt),
        gt(posApprovalCodes.expiresAt, sql`now() - make_interval(secs => ${GRACE_SECONDS})`),
      );
      const [open] = await tx
        .select({ userId: posApprovalCodes.userId })
        .from(posApprovalCodes)
        .where(live)
        .for('update');
      if (!open) return null;
      // Owner 2026-12-11 (ADR-0332): a senior cashier tied to tills («Кассчид», their own tills)
      // approves only there; one with no tills (the floor organiser, the admin) approves at every
      // till. Refused before the code is taken, so it still works on its own till.
      const own = await tx
        .select({ code: posTills.code })
        .from(posCashierTills)
        .innerJoin(posTills, eq(posTills.id, posCashierTills.tillId))
        .where(and(eq(posCashierTills.userId, open.userId), eq(posTills.edgeNodeId, node.id)));
      const anyTill = await tx
        .select({ tillId: posCashierTills.tillId })
        .from(posCashierTills)
        .where(eq(posCashierTills.userId, open.userId))
        .limit(1);
      if (anyTill.length > 0 && !own.some((till) => till.code === input.tillCode)) {
        throw new AppError(
          'POS_APPROVAL_CODE_NOT_HERE',
          `user ${open.userId} does not approve at ${input.tillCode}`,
          { tillCode: input.tillCode },
        );
      }
      const [row] = await tx
        .update(posApprovalCodes)
        .set({
          usedAt: sql`now()`,
          usedEdgeNodeId: node.id,
          usedTillCode: input.tillCode.slice(0, POS_LIMITS.maxTillCode * 2),
          usedFor: input.purpose.slice(0, 40),
        })
        .where(live)
        .returning({ userId: posApprovalCodes.userId });
      return row?.userId ?? null;
    });
    if (userId === null) {
      throw new AppError('POS_APPROVAL_CODE_INVALID', 'the code is wrong, used or ran out');
    }
    const fullName = (await this.names.namesOf([userId])).get(userId) ?? '';
    return { userId, fullName };
  }
}

function newCode(): string {
  return String(randomInt(0, 10 ** POS_LIMITS.approvalCodeLength)).padStart(
    POS_LIMITS.approvalCodeLength,
    '0',
  );
}
