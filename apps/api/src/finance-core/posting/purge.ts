import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { FinTx } from '../db/fin-db';

/** Why `fin.purge_documents` refused (the function's own words). */
export type FinPurgeRefusal = 'SETTLED' | 'REVERSED' | 'PERIOD_CLOSED';

/** A document of a source by its type and either its exact id or a LIKE pattern of it. */
export interface FinSourceDocumentMatch {
  docType: string;
  docId?: string;
  docIdLike?: string;
}

/** What `fin.purge_documents` gave back on an item that stays (`release`). */
export interface FinReleasedItem {
  itemId: number;
  amount: string;
}

/** A document that settled another one's item, or did until it was taken back. */
export interface FinSettlement {
  /** The document on the other side (the voucher), by its number. */
  number: string;
  /** That document was itself reversed (a voided voucher): it stays as history and cannot leave. */
  voided: boolean;
}

/** An error's message with its causes' (the driver's text sits under drizzle's). */
function errorText(error: unknown): string {
  const parts: string[] = [];
  for (let at: unknown = error, depth = 0; at instanceof Error && depth < 5; depth += 1) {
    parts.push(at.message);
    at = at.cause;
  }
  return parts.join(' | ');
}

/** The refusal an error of `purgeInTx` carries, or null when it is something else. */
export function finPurgeRefusal(error: unknown): FinPurgeRefusal | null {
  const text = errorText(error);
  if (text.includes('FIN_PURGE_SETTLED')) return 'SETTLED';
  if (text.includes('FIN_PURGE_REVERSED')) return 'REVERSED';
  if (text.includes('FIN_PERIOD_CLOSED')) return 'PERIOD_CLOSED';
  return null;
}

/**
 * The one door through which documents leave the books with nothing reversed (ADR-0362): the
 * `SECURITY DEFINER` function `fin.purge_documents`, in the caller's transaction. The caller owns
 * the decision (its right, its own guards, the archive copy and the audit line); the function
 * refuses what would leave other documents pointing at nothing.
 */
@Injectable()
export class FinPurge {
  /** The ids of a source's documents that match, with their company. */
  async documentsOfSourceInTx(
    tx: FinTx,
    system: string,
    matches: readonly FinSourceDocumentMatch[],
  ): Promise<{ id: number; companyId: number }[]> {
    if (matches.length === 0) return [];
    const wanted = sql.join(
      matches.map((match) =>
        match.docIdLike === undefined
          ? sql`(d.source_doc_type = ${match.docType} AND d.source_doc_id = ${match.docId ?? ''})`
          : sql`(d.source_doc_type = ${match.docType} AND d.source_doc_id LIKE ${match.docIdLike})`,
      ),
      sql` OR `,
    );
    const { rows } = await tx.execute<{ id: string; company_id: string }>(sql`
      SELECT d.id::text AS id, d.company_id::text AS company_id
        FROM fin.documents d JOIN fin.source_systems s ON s.id = d.source_system_id
       WHERE s.code = ${system} AND (${wanted})`);
    return rows.map((row) => ({
      id: Number.parseInt(row.id, 10),
      companyId: Number.parseInt(row.company_id, 10),
    }));
  }

  /** What these documents' entries put on one posting key: debits less credits. */
  async keyBalanceInTx(tx: FinTx, ids: readonly number[], key: string): Promise<string> {
    if (ids.length === 0) return '0';
    const { rows } = await tx.execute<{ balance: string }>(sql`
      SELECT coalesce(sum(l.debit) - sum(l.credit), 0)::text AS balance
        FROM fin.journal_entries e
        JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE e.document_id = ANY (${`{${ids.join(',')}}`}::bigint[]) AND l.posting_key = ${key}`);
    return rows[0]?.balance ?? '0';
  }

  /**
   * Every document ever paired with the items these documents opened for their own party (a payment,
   * a credit note, an advance settled later), also where the pairing was taken back: what
   * `purgeInTx` would refuse as settled, by name, for the caller to say which one is in the way.
   */
  async settlementsOfInTx(tx: FinTx, ids: readonly number[]): Promise<FinSettlement[]> {
    if (ids.length === 0) return [];
    const { rows } = await tx.execute<{ number: string; voided: boolean }>(sql`
      SELECT o.number, EXISTS (SELECT 1 FROM fin.documents r
                                WHERE r.company_id = o.company_id AND r.reverses_document_id = o.id) AS voided
        FROM fin.documents o
       WHERE (o.company_id, o.id) IN (
         SELECT other.company_id, other.document_id
           FROM fin.documents d
           JOIN fin.open_items own ON own.company_id = d.company_id AND own.document_id = d.id
                                  AND own.party_id = d.party_id
           JOIN fin.allocations a ON a.company_id = own.company_id
                                 AND own.id IN (a.debit_item_id, a.credit_item_id)
           JOIN fin.open_items other ON other.company_id = a.company_id AND other.id <> own.id
                                    AND other.id IN (a.debit_item_id, a.credit_item_id)
          WHERE d.id = ANY (${`{${ids.join(',')}}`}::bigint[]))
       ORDER BY o.number`);
    return rows.map((row) => ({ number: row.number, voided: row.voided }));
  }

  /**
   * Deletes these documents with their entries, lines, open items, allocations and intake rows and
   * returns a whole copy of the deleted rows, one per company. With `release` the invoices a
   * voucher settled get their open amounts back (`released` in the copy) and the documents that
   * only paired the voucher's items go with it; without it a settled document is refused. Throws
   * the function's error: `finPurgeRefusal` reads it.
   */
  async purgeInTx(
    tx: FinTx,
    ids: readonly number[],
    options: { release?: boolean } = {},
  ): Promise<{ companyId: number; copy: unknown; released: FinReleasedItem[] }[]> {
    if (ids.length === 0) return [];
    const list = `{${ids.join(',')}}`;
    const { rows } = await tx.execute<{ company_id: string; id: string }>(sql`
      SELECT d.company_id::text AS company_id, d.id::text AS id
        FROM fin.documents d WHERE d.id = ANY (${list}::bigint[]) ORDER BY d.company_id, d.id`);
    const byCompany = new Map<string, string[]>();
    for (const row of rows) {
      byCompany.set(row.company_id, [...(byCompany.get(row.company_id) ?? []), row.id]);
    }
    const result: { companyId: number; copy: unknown; released: FinReleasedItem[] }[] = [];
    for (const [company, own] of byCompany) {
      const { rows: purged } = await tx.execute<{
        copy: { released?: { itemId: number | string; amount: number | string }[] } | null;
      }>(
        sql`SELECT fin.purge_documents(${company}::bigint, ${`{${own.join(',')}}`}::bigint[], ${options.release === true}::boolean) AS copy`,
      );
      const copy = purged[0]?.copy ?? null;
      result.push({
        companyId: Number.parseInt(company, 10),
        copy,
        released: (copy?.released ?? []).map((item) => ({
          itemId: Number.parseInt(String(item.itemId), 10),
          amount: String(item.amount),
        })),
      });
    }
    return result;
  }
}
