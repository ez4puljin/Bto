import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { FinTx } from '../db/fin-db';

/**
 * The one door through which posted documents change their party with nothing reversed (ADR-0430):
 * the `SECURITY DEFINER` function `fin.reparty_documents`, in the caller's transaction. The entries'
 * lines, the open items and the documents' own pairings move; amounts, accounts, dates and numbers
 * stay. The caller owns the decision (its right, the history and the audit line).
 */
@Injectable()
export class FinReparty {
  /**
   * Moves the documents from one party to the other. Throws the function's `FIN_PERIOD_CLOSED` or
   * `FIN_PURGE_SETTLED` (`finPurgeRefusal` reads them) while one of them lies in a closed month or
   * was paired with another document's item.
   */
  async repartyInTx(
    tx: FinTx,
    documents: readonly { id: number; companyId: number }[],
    parties: { from: string; to: string },
  ): Promise<void> {
    const byCompany = new Map<number, number[]>();
    for (const { id, companyId } of documents) {
      byCompany.set(companyId, [...(byCompany.get(companyId) ?? []), id]);
    }
    for (const [companyId, ids] of byCompany) {
      await tx.execute(sql`
        SELECT fin.reparty_documents(${companyId}::bigint, ${`{${ids.join(',')}}`}::bigint[],
          ${parties.from}::bigint, ${parties.to}::bigint)`);
    }
  }
}
