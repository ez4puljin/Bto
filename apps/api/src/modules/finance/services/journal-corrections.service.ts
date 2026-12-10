import { Inject, Injectable } from '@nestjs/common';
import { FINANCE_LIMITS } from '@tugeel/shared/finance';
import { sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { FinJournalReader } from '../../../finance-core';
import { AuditService, type AuthContext } from '../../identity';
import { journalCorrections } from '../schema';
import { FinBooks } from './fin-books';
import {
  correctableOf,
  type JournalEntryDetail,
  type JournalLineInput,
  JournalService,
} from './journal.service';

/** Serialises two corrections of one entry (the second finds it reversed). */
const CORRECTION_LOCK = 72_026_323;

export interface JournalCorrectionInput {
  /** Why it is corrected: the reversal's description and the link's reason. */
  reason: string;
  entryDate: string;
  description: string;
  lines: readonly JournalLineInput[];
}

/**
 * «Гүйлгээ засах» (ADR-0323, `finance.journal.correct`): a posted manual entry is never rewritten.
 * In one transaction the original is reversed on its own date (so that day's books net to nothing
 * of it) and the corrected entry is posted as a new manual entry, and `journal_corrections` ties
 * the three together with who and why. Refused for an entry that came from a document, that a bank
 * statement's line wrote, that is already reversed or that is itself a reversal (409
 * JOURNAL_NOT_CORRECTABLE with the state); a closed month and an open item settled by another
 * document are refused by the core in its own words, and nothing is written.
 */
@Injectable()
export class JournalCorrectionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly journal: JournalService,
    private readonly reader: FinJournalReader,
    private readonly books: FinBooks,
    private readonly audit: AuditService,
  ) {}

  async correct(
    ctx: AuthContext,
    entryId: number,
    input: JournalCorrectionInput,
    key?: string | null,
  ): Promise<JournalEntryDetail> {
    const correctedId = await inTransaction(this.db, (tx) =>
      this.correctInTx(tx, ctx, entryId, input, key),
    );
    return this.journal.get(correctedId);
  }

  private async correctInTx(
    tx: Tx,
    ctx: AuthContext,
    entryId: number,
    input: JournalCorrectionInput,
    key?: string | null,
  ): Promise<number> {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > FINANCE_LIMITS.maxDescription) {
      throw invalid('reason', 'length', `1 to ${FINANCE_LIMITS.maxDescription} characters`);
    }
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${CORRECTION_LOCK}::int, ${entryId}::int)`);
    const company = await this.books.company();
    const original = await this.reader.entry(this.books.source(), { company, id: entryId }, tx);
    if (!original) throw notFound('journal_entry', entryId);
    const reversed = (
      await this.reader.reversals(this.books.source(), { company, ids: [entryId] }, tx)
    ).has(entryId);
    const state = correctableOf(original, {
      reversed,
      onBankStatement: await this.journal.onBankStatement(entryId, tx),
    });
    if (state !== 'YES') {
      throw new AppError('JOURNAL_NOT_CORRECTABLE', `entry ${original.number}: ${state}`, {
        number: original.number,
        state,
      });
    }
    const as = await this.books.corrector(ctx);
    const reversalId = await this.journal.reverseManualInTx(
      tx,
      ctx,
      entryId,
      { description: reason, accountingDate: original.entryDate },
      as,
    );
    const correctedId = await this.journal.postManualInTx(
      tx,
      ctx,
      { entryDate: input.entryDate, description: input.description, lines: input.lines },
      key,
      as,
    );
    const numbers = await this.journal.numbersOf([reversalId, correctedId], tx);
    const reversalNumber = numbers.get(reversalId);
    const correctedNumber = numbers.get(correctedId);
    if (reversalNumber === undefined || correctedNumber === undefined) {
      throw new Error("a correction's entries were not posted");
    }
    await tx.insert(journalCorrections).values({
      originalEntryId: entryId,
      originalNumber: original.number,
      reversalEntryId: reversalId,
      reversalNumber,
      newEntryId: correctedId,
      newNumber: correctedNumber,
      reason,
      createdBy: ctx.userId,
    });
    await this.audit.record(tx, ctx, {
      action: 'CORRECT',
      entity: 'journal_entries',
      entityId: entryId,
      before: {
        number: original.number,
        entryDate: original.entryDate,
        description: original.description,
        amount: original.amount.toFixed(2),
      },
      after: { reversal: reversalNumber, corrected: correctedNumber, reason },
    });
    return correctedId;
  }
}
