import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { SyncEventWire, SyncOutcomeWire } from '@tugeel/shared/pos';
import { and, asc, count, eq, inArray, lt, sql } from 'drizzle-orm';
import { EDGE_DB, type EdgeDb, type EdgeTx } from '../db/edge-db';
import { edgeOutbox } from '../db/schema';

/**
 * How many times a document the centre refused for a shift it does not know is sent again with
 * its shift (ADR-0284); after that it stays REJECTED for the admin.
 */
export const SHIFT_HEAL_LIMIT = 5;

/** The shift a document belongs to, when the centre's refusal can be its shift's absence. */
export function shiftOf(event: SyncEventWire): string | null {
  switch (event.kind) {
    case 'SALE':
    case 'RETURN':
      return event.sale.shiftClientId;
    case 'VOID':
      return event.voided.shiftClientId;
    case 'SHIFT_CLOSED':
      return event.clientId;
    default:
      return null;
  }
}

export interface PendingEvent {
  seq: number;
  payload: SyncEventWire;
}

/**
 * What the centre has still to hear (ADR-0063 #4): every document goes in with the change that
 * made it (one edge transaction), and leaves in the order it went in.
 */
@Injectable()
export class OutboxService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OutboxService.name);

  constructor(@Inject(EDGE_DB) private readonly db: EdgeDb) {}

  /**
   * ADR-0284: documents refused before this edge learnt to heal (or while it was down) are given
   * their chance once at start: a refusal for the shift's state is sent again with the shift.
   */
  async onApplicationBootstrap(): Promise<void> {
    const healed = await this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ seq: edgeOutbox.seq, payload: edgeOutbox.payload })
        .from(edgeOutbox)
        .where(
          and(
            eq(edgeOutbox.status, 'REJECTED'),
            eq(edgeOutbox.code, 'POS_SHIFT_STATE_INVALID'),
            lt(edgeOutbox.attempts, SHIFT_HEAL_LIMIT),
          ),
        )
        .orderBy(asc(edgeOutbox.seq));
      let count = 0;
      for (const row of rows) {
        if (await this.healShift(tx, row.seq, row.payload)) count += 1;
      }
      // Owner 2026-12-08: a weighed line's whole-MNT amount (0.123 kg → 677₮) was refused by a
      // centre that wanted 676.50₮; the centre now takes it, so such a document goes out again.
      const retried = await tx
        .update(edgeOutbox)
        .set({
          status: 'PENDING',
          lastError: 'refused for its amounts; sent again after the whole-MNT fix',
        })
        .where(
          and(
            eq(edgeOutbox.status, 'REJECTED'),
            eq(edgeOutbox.code, 'POS_TOTALS_MISMATCH'),
            inArray(edgeOutbox.kind, ['SALE', 'RETURN', 'VOID']),
            lt(edgeOutbox.attempts, SHIFT_HEAL_LIMIT),
          ),
        )
        .returning({ seq: edgeOutbox.seq });
      count += retried.length;
      if (count > 0) await this.healReceiptStatuses(tx);
      return count;
    });
    if (healed > 0) this.logger.warn({ healed }, 'refused documents sent again with their shift');
  }

  /** Inside the transaction that made the document; a repeat of the same document is ignored. */
  async enqueue(tx: EdgeTx, event: SyncEventWire): Promise<void> {
    await tx
      .insert(edgeOutbox)
      .values({ kind: event.kind, clientId: event.clientId, payload: event })
      .onConflictDoNothing({ target: [edgeOutbox.kind, edgeOutbox.clientId] });
  }

  async pending(limit: number): Promise<PendingEvent[]> {
    return this.db
      .select({ seq: edgeOutbox.seq, payload: edgeOutbox.payload })
      .from(edgeOutbox)
      .where(eq(edgeOutbox.status, 'PENDING'))
      .orderBy(asc(edgeOutbox.seq))
      .limit(limit);
  }

  /** The centre's answers, matched by kind and client id. */
  async settle(
    batch: readonly PendingEvent[],
    results: readonly SyncOutcomeWire[],
    serverTime?: string,
  ): Promise<void> {
    const byKey = new Map(results.map((result) => [`${result.kind}:${result.clientId}`, result]));
    await this.db.transaction(async (tx) => {
      let healed = false;
      for (const event of batch) {
        const result = byKey.get(`${event.payload.kind}:${event.payload.clientId}`);
        if (!result) continue;
        if (
          result.status === 'REJECTED' &&
          result.code === 'POS_SHIFT_STATE_INVALID' &&
          result.params?.status === 'MISSING' &&
          (await this.healShift(tx, event.seq, event.payload))
        ) {
          healed = true;
          continue;
        }
        await tx
          .update(edgeOutbox)
          .set(
            result.status === 'REJECTED'
              ? { status: 'REJECTED', code: result.code, attempts: sql`${edgeOutbox.attempts} + 1` }
              : {
                  status: 'SENT',
                  sentAt: serverTime ? new Date(serverTime) : new Date(),
                  attempts: sql`${edgeOutbox.attempts} + 1`,
                },
          )
          .where(eq(edgeOutbox.seq, event.seq));
      }
      if (healed) await this.healReceiptStatuses(tx);
    });
  }

  /**
   * ADR-0284: the centre does not know the document's shift (its data was cleared, or the shift's
   * own event was lost). The shift's SHIFT_OPENED goes out again — its earlier place in the order
   * puts it first — and the document after it. A shift the centre already has answers DUPLICATE.
   * False when the shift's event is not on this edge or the document was tried often enough.
   */
  private async healShift(tx: EdgeTx, seq: number, payload: SyncEventWire): Promise<boolean> {
    const shift = shiftOf(payload);
    if (!shift) return false;
    const [row] = await tx
      .select({ attempts: edgeOutbox.attempts })
      .from(edgeOutbox)
      .where(eq(edgeOutbox.seq, seq));
    if (!row || row.attempts + 1 >= SHIFT_HEAL_LIMIT) return false;
    const [opened] = await tx
      .update(edgeOutbox)
      .set({ status: 'PENDING', code: null })
      .where(and(eq(edgeOutbox.kind, 'SHIFT_OPENED'), eq(edgeOutbox.clientId, shift)))
      .returning({ seq: edgeOutbox.seq });
    if (!opened) return false;
    await tx
      .update(edgeOutbox)
      .set({
        status: 'PENDING',
        code: 'POS_SHIFT_STATE_INVALID',
        attempts: sql`${edgeOutbox.attempts} + 1`,
        lastError: 'the centre did not know its shift; sent again with the shift',
      })
      .where(eq(edgeOutbox.seq, seq));
    return true;
  }

  /**
   * A receipt's status the centre refused because its sale was missing goes out again once its
   * sale is pending again (it comes after the sale in the order).
   */
  private async healReceiptStatuses(tx: EdgeTx): Promise<void> {
    const refused = await tx
      .select({ seq: edgeOutbox.seq, payload: edgeOutbox.payload })
      .from(edgeOutbox)
      .where(
        and(
          eq(edgeOutbox.kind, 'RECEIPT_STATUS'),
          eq(edgeOutbox.status, 'REJECTED'),
          lt(edgeOutbox.attempts, SHIFT_HEAL_LIMIT),
        ),
      );
    const sales = refused.flatMap((row) =>
      row.payload.kind === 'RECEIPT_STATUS' ? [row.payload.receiptStatus.saleClientId] : [],
    );
    if (sales.length === 0) return;
    const pending = await tx
      .select({ clientId: edgeOutbox.clientId })
      .from(edgeOutbox)
      .where(
        and(
          inArray(edgeOutbox.kind, ['SALE', 'RETURN']),
          inArray(edgeOutbox.clientId, sales),
          eq(edgeOutbox.status, 'PENDING'),
        ),
      );
    const waiting = new Set(pending.map((row) => row.clientId));
    const again = refused.filter(
      (row) =>
        row.payload.kind === 'RECEIPT_STATUS' &&
        waiting.has(row.payload.receiptStatus.saleClientId),
    );
    if (again.length === 0) return;
    await tx
      .update(edgeOutbox)
      .set({ status: 'PENDING', code: null, lastError: 'sent again after its sale' })
      .where(
        inArray(
          edgeOutbox.seq,
          again.map((row) => row.seq),
        ),
      );
  }

  /** A batch the centre did not take (offline, an error it asks to retry): counted, kept pending. */
  async failed(batch: readonly PendingEvent[], error: string): Promise<void> {
    if (batch.length === 0) return;
    const first = batch[0];
    const last = batch[batch.length - 1];
    if (!first || !last) return;
    await this.db
      .update(edgeOutbox)
      .set({ attempts: sql`${edgeOutbox.attempts} + 1`, lastError: error.slice(0, 500) })
      .where(
        and(
          eq(edgeOutbox.status, 'PENDING'),
          sql`${edgeOutbox.seq} BETWEEN ${first.seq} AND ${last.seq}`,
        ),
      );
  }

  async counts(): Promise<{ pending: number; rejected: number }> {
    const rows = await this.db
      .select({ status: edgeOutbox.status, n: count() })
      .from(edgeOutbox)
      .groupBy(edgeOutbox.status);
    const of = (status: string) => rows.find((row) => row.status === status)?.n ?? 0;
    return { pending: of('PENDING'), rejected: of('REJECTED') };
  }
}
