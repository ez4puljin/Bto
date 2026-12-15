import { Inject, Injectable } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { notFound } from '../../../common/errors/app-error';
import type { Permission } from '@tugeel/shared/auth';
import {
  type Actor,
  actorUserId,
  type AuthContext,
  AuditService,
  UserNamesService,
} from '../../identity';
import { archivedDocuments } from '../schema';

/** The kinds of document «Архив» holds (ADR-0362); receivables follow. */
export const ARCHIVE_KINDS = ['GOODS_RECEIPT', 'MONEY_TRANSACTION', 'POS_SALE'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

/** The right that covers each kind: its holder sees those copies and deletes them for good. */
export const ARCHIVE_KIND_RIGHT = {
  GOODS_RECEIPT: 'inventory.receipts.manage',
  MONEY_TRANSACTION: 'finance.payments.record',
  // ADR-0367: a till's sale deleted at the office.
  POS_SALE: 'pos.sales.delete',
} as const satisfies Record<ArchiveKind, Permission>;

/** The kinds these rights cover. */
export function archiveKindsOf(permissions: ReadonlySet<string>): ArchiveKind[] {
  return ARCHIVE_KINDS.filter((kind) => permissions.has(ARCHIVE_KIND_RIGHT[kind]));
}

export interface ArchivedDocument {
  id: number;
  kind: string;
  docId: number;
  number: string | null;
  docDate: string | null;
  party: string | null;
  amount: Decimal | null;
  reason: string;
  /** How many lines the document had. */
  lines: number;
  archivedBy: string | null;
  archivedAt: Date;
}

/**
 * «Архив» (ADR-0362, owner 2026-12-15): a deleted document has already left every ledger, with
 * nothing reversed; what is kept here is a whole copy of the rows it had. Deleting it here removes
 * that copy for good.
 */
@Injectable()
export class ArchiveService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly userNames: UserNamesService,
  ) {}

  /** Keeps the copy of a document its owner has just taken out of the ledgers, in that transaction. */
  async addInTx(
    tx: Tx,
    actor: Actor,
    entry: {
      kind: ArchiveKind;
      docId: number;
      number: string | null;
      docDate: string | null;
      party: string | null;
      amount: Decimal | null;
      reason: string;
      payload: unknown;
    },
  ): Promise<number> {
    const [row] = await tx
      .insert(archivedDocuments)
      .values({ ...entry, createdBy: actorUserId(actor) })
      .returning({ id: archivedDocuments.id });
    if (!row) throw new Error('archive insert returned no row');
    return row.id;
  }

  /** The copies of these kinds, newest first. */
  async list(kinds: readonly ArchiveKind[], limit = 200): Promise<ArchivedDocument[]> {
    if (kinds.length === 0) return [];
    const rows = await this.db
      .select({
        id: archivedDocuments.id,
        kind: archivedDocuments.kind,
        docId: archivedDocuments.docId,
        number: archivedDocuments.number,
        docDate: archivedDocuments.docDate,
        party: archivedDocuments.party,
        amount: archivedDocuments.amount,
        reason: archivedDocuments.reason,
        lines: sql<number>`coalesce(jsonb_array_length(${archivedDocuments.payload}->'stock'->'lines'), jsonb_array_length(${archivedDocuments.payload}->'sale'->'lines'), 0)::int`,
        createdBy: archivedDocuments.createdBy,
        createdAt: archivedDocuments.createdAt,
      })
      .from(archivedDocuments)
      .where(inArray(archivedDocuments.kind, [...kinds]))
      .orderBy(desc(archivedDocuments.id))
      .limit(limit);
    const names = await this.userNames.namesOf(
      rows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
      this.db,
    );
    return rows.map(({ createdBy, createdAt, ...row }) => ({
      ...row,
      archivedBy: createdBy === null ? null : (names.get(createdBy) ?? null),
      archivedAt: createdAt,
    }));
  }

  /**
   * Deletes an archived copy for good: the audit log keeps who did it and what it was. A copy of a
   * kind outside `kinds` (the caller's rights) is not found.
   */
  remove(ctx: AuthContext, id: number, kinds: readonly ArchiveKind[]): Promise<void> {
    if (kinds.length === 0) throw notFound('archived document', id);
    return inTransaction(this.db, async (tx) => {
      // No row lock first: the app role may not UPDATE this table, so it may not lock a row either.
      const [row] = await tx
        .delete(archivedDocuments)
        .where(and(eq(archivedDocuments.id, id), inArray(archivedDocuments.kind, [...kinds])))
        .returning({
          id: archivedDocuments.id,
          kind: archivedDocuments.kind,
          docId: archivedDocuments.docId,
          number: archivedDocuments.number,
          docDate: archivedDocuments.docDate,
          party: archivedDocuments.party,
          amount: archivedDocuments.amount,
          reason: archivedDocuments.reason,
        });
      if (!row) throw notFound('archived document', id);
      await this.audit.record(tx, ctx, {
        action: 'DELETE',
        entity: 'archived_documents',
        entityId: id,
        before: { ...row, amount: row.amount?.toString() ?? null },
        after: { deleted: true },
      });
    });
  }
}
