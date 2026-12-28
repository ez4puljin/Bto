import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { FinTx } from '../db/fin-db';
import { openPeriodInTx } from '../ledger/periods';

/** An account the documents' entries stand on, with the posting key that chose it. */
export interface FinPostedAccount {
  key: string;
  accountId: number;
}

/**
 * The one door through which posted documents change their day with nothing reversed (ADR-0419): the
 * `SECURITY DEFINER` function `fin.redate_documents`, in the caller's transaction. Only dates move:
 * amounts, accounts, numbers and pairings stay. The caller owns the decision (its right, the history
 * and the audit line) and picks a day whose rules name the accounts the entries stand on.
 */
@Injectable()
export class FinRedate {
  /** The posting keys of these documents' entries with their accounts, each pair once. */
  async accountsInTx(tx: FinTx, ids: readonly number[]): Promise<FinPostedAccount[]> {
    if (ids.length === 0) return [];
    const { rows } = await tx.execute<{ key: string; account_id: string }>(sql`
      SELECT DISTINCT l.posting_key AS key, l.account_id::text AS account_id
        FROM fin.journal_entries e
        JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE e.document_id = ANY (${`{${ids.join(',')}}`}::bigint[]) AND l.posting_key IS NOT NULL
       ORDER BY 1, 2`);
    return rows.map((row) => ({ key: row.key, accountId: Number.parseInt(row.account_id, 10) }));
  }

  /**
   * Moves the documents to `documentDate`, their entries to `accountingDate` (null: they stay on
   * their day). Throws the function's `FIN_PERIOD_CLOSED` (`finPurgeRefusal` reads it) while one of
   * them lies in a closed month.
   */
  async redateInTx(
    tx: FinTx,
    documents: readonly { id: number; companyId: number }[],
    dates: { documentDate: string; accountingDate: string | null },
  ): Promise<void> {
    const byCompany = new Map<number, number[]>();
    for (const { id, companyId } of documents) {
      byCompany.set(companyId, [...(byCompany.get(companyId) ?? []), id]);
    }
    for (const [companyId, ids] of byCompany) {
      const periodId =
        dates.accountingDate === null
          ? null
          : await openPeriodInTx(tx, companyId, dates.accountingDate);
      await tx.execute(sql`
        SELECT fin.redate_documents(${companyId}::bigint, ${`{${ids.join(',')}}`}::bigint[],
          ${dates.documentDate}::date, ${dates.accountingDate}::date, ${periodId}::bigint)`);
    }
  }
}
