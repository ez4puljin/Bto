import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ERKHET_BOOKS,
  type ErkhetOpeningDiffState,
  type ErkhetOpeningFailure,
} from '@tugeel/shared/erkhet';
import { OTHER_COMPANY_ACCOUNT_CODES } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { CodedError } from '../../../common/errors/coded-error';
import {
  type ErkhetAccountBalance,
  ErkhetError,
  ErkhetGateway,
  ErkhetPageError,
  type ErkhetPartyBalance,
  partySums,
  readDebtReport,
  readTrialBalance,
} from '../../../integrations/erkhet';
import { CUSTOMER_CONTROLS, FinanceImportsService, SUPPLIER_CONTROLS } from '../../finance';
import type { FinAccountControl } from '../../../finance-core';
import type { Actor } from '../../identity';
import { CustomersService, SuppliersService } from '../../partners';
import { type ErkhetOpeningSummary, erkhetOpeningRuns } from '../schema';
import { listedDiffs, planOpeningTieOut } from './erkhet-opening-plan';
import { ErkhetSettingsFlowService } from './erkhet-settings-flow.service';

type RunRow = typeof erkhetOpeningRuns.$inferSelect;

/** Erkhet's parties may miss its own account by rounding; more than this is a report misread. */
const PARTY_SUM_TOLERANCE = new Decimal('1.00');

const isControl = (
  set: ReadonlySet<FinAccountControl>,
  control: FinAccountControl | undefined,
): boolean => control !== undefined && set.has(control);

class OpeningStop extends Error {
  constructor(
    readonly failure: ErkhetOpeningFailure,
    readonly detail: Record<string, string> = {},
  ) {
    super(`the Erkhet opening tie-out stopped: ${failure}`);
    this.name = 'OpeningStop';
  }
}

/**
 * One run of the opening tie-out (ADR-0297), in the worker: reads Erkhet's trial balance and its
 * receivables and payables of the day (read-only report forms), holds Bto's books of that day
 * against them and, when the run corrects, posts what differs as FIN.OPENING documents dated that
 * day, as the staff member the run names. A later change Erkhet makes with an earlier date shows as
 * a new difference the next run corrects; an unchanged Erkhet leaves nothing to post.
 */
@Injectable()
export class ErkhetOpeningFlowService {
  private readonly logger = new Logger(ErkhetOpeningFlowService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly gateway: ErkhetGateway,
    private readonly signIn: ErkhetSettingsFlowService,
    private readonly imports: FinanceImportsService,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
  ) {}

  async execute(runId: number): Promise<{ status: string; failure?: ErkhetOpeningFailure }> {
    const [run] = await this.db
      .update(erkhetOpeningRuns)
      .set({ status: 'RUNNING', startedAt: sql`now()` })
      .where(
        and(
          eq(erkhetOpeningRuns.id, runId),
          inArray(erkhetOpeningRuns.status, ['QUEUED', 'RUNNING']),
        ),
      )
      .returning();
    if (!run) return { status: 'SKIPPED' };
    try {
      if (run.correct && run.startedBy === null) throw new OpeningStop('NO_POSTER');
      const saved = await this.signIn.saved();
      if (saved.account === null) throw new OpeningStop(saved.failure);
      const client = this.gateway.clientFor(saved.account);
      await client.signIn();
      const accounts = readTrialBalance(
        await client.balanceReport('trialBalance', run.openingDate),
      );
      const parties = readDebtReport(await client.balanceReport('debt', run.openingDate));
      this.checkParties(accounts, parties);
      await this.tieOut(run, accounts, parties);
      return { status: 'DONE' };
    } catch (error: unknown) {
      if (error instanceof OpeningStop) return this.fail(run.id, error.failure, error.detail);
      if (error instanceof ErkhetError) {
        this.logger.warn({ reason: error.reason, status: error.status }, error.message);
        return this.fail(run.id, error.reason);
      }
      if (error instanceof ErkhetPageError) {
        this.logger.warn({ runId }, error.message);
        return this.fail(run.id, 'UNEXPECTED_REPORT');
      }
      if (error instanceof CodedError) {
        const { code } = error as CodedError<string>;
        this.logger.warn({ runId, code }, 'the books refused the tie-out correction');
        return this.fail(run.id, 'POSTING_REFUSED', { code });
      }
      this.logger.error({ runId, err: error }, 'the Erkhet opening tie-out failed');
      return this.fail(run.id, 'INTERNAL');
    }
  }

  /** Erkhet's parties must add up to its own accounts, give or take its rounding. */
  private checkParties(
    accounts: readonly ErkhetAccountBalance[],
    parties: readonly ErkhetPartyBalance[],
  ): void {
    const balanceOf = new Map(accounts.map((row) => [row.code, row.balance]));
    for (const [account, sum] of partySums(parties)) {
      if (OTHER_COMPANY_ACCOUNT_CODES.includes(account)) continue;
      const balance = balanceOf.get(account);
      if (balance === undefined) {
        throw new OpeningStop('UNEXPECTED_REPORT', { account });
      }
      if (new Decimal(balance).minus(sum).abs().gt(PARTY_SUM_TOLERANCE)) {
        throw new OpeningStop('UNEXPECTED_REPORT', { account, balance, parties: sum });
      }
    }
  }

  private async tieOut(
    run: RunRow,
    accounts: readonly ErkhetAccountBalance[],
    parties: readonly ErkhetPartyBalance[],
  ): Promise<void> {
    const codes = (account: (code: string) => boolean) => [
      ...new Set(parties.filter((row) => account(row.account)).map((row) => row.partyCode)),
    ];
    await inTransaction(this.db, async (tx) => {
      const facts = await this.imports.tieOutFacts(run.openingDate, tx);
      const controlOf = (code: string) => facts.accounts.get(code)?.control;
      const customers = await this.customers.findByCodes(
        codes((code) => isControl(CUSTOMER_CONTROLS, controlOf(code))),
        tx,
      );
      const suppliers = await this.suppliers.findByCodes(
        codes((code) => isControl(SUPPLIER_CONTROLS, controlOf(code))),
        tx,
      );
      const plan = planOpeningTieOut({
        accounts,
        parties,
        facts,
        clearingAccountCode: ERKHET_BOOKS.clearingAccount,
        otherCompanyCodes: OTHER_COMPANY_ACCOUNT_CODES,
        customerIds: new Map(customers.map((row) => [row.code, row.id])),
        supplierIds: new Map(suppliers.map((row) => [row.code, row.id])),
      });
      let numbers: string[] = [];
      const correcting = run.correct && plan.lines.length > 0;
      if (correcting) {
        if (facts.openingStockAccountCode === null) throw new OpeningStop('POSTING_REFUSED');
        const actor: Actor = { kind: 'STAFF', userId: run.startedBy as number };
        numbers = (
          await this.imports.postTieOutInTx(tx, actor, {
            runId: run.id,
            date: run.openingDate,
            offsetAccountCode: facts.openingStockAccountCode,
            lines: plan.lines,
          })
        ).numbers;
      }
      const diffs = plan.diffs.map((diff) =>
        correcting && diff.state === 'FOUND' ? { ...diff, state: 'CORRECTED' as const } : diff,
      );
      const states: Partial<Record<ErkhetOpeningDiffState, number>> = {};
      for (const diff of diffs) states[diff.state] = (states[diff.state] ?? 0) + 1;
      const corrected = correcting
        ? plan.lines
            .filter((line) => line.side === 'DEBIT')
            .reduce((sum, line) => sum.plus(line.amount), new Decimal(0))
        : new Decimal(0);
      const listed = listedDiffs(diffs);
      const summary: ErkhetOpeningSummary = {
        date: run.openingDate,
        compared: plan.compared,
        agreed: plan.agreed,
        states,
        documents: numbers,
        corrected: corrected.toFixed(2),
        erkhetImbalance: plan.erkhetImbalance,
        diffs: listed.diffs,
        truncated: listed.truncated,
      };
      await tx
        .update(erkhetOpeningRuns)
        .set({ status: 'DONE', summary, activeSlot: null, finishedAt: sql`now()` })
        .where(eq(erkhetOpeningRuns.id, run.id));
    });
  }

  private async fail(
    runId: number,
    failure: ErkhetOpeningFailure,
    detail: Record<string, string> = {},
  ): Promise<{ status: string; failure: ErkhetOpeningFailure }> {
    await this.db
      .update(erkhetOpeningRuns)
      .set({
        status: 'FAILED',
        failure,
        failureDetail: Object.keys(detail).length > 0 ? detail : null,
        activeSlot: null,
        finishedAt: sql`now()`,
      })
      .where(and(eq(erkhetOpeningRuns.id, runId), eq(erkhetOpeningRuns.status, 'RUNNING')));
    return { status: 'FAILED', failure };
  }
}
