import { Injectable } from '@nestjs/common';
import type { EdgePrintSecrets } from '@tugeel/shared/pos';

/** A till's shift keeps at most this many receipts' secrets; the oldest go first (a copy then). */
const PER_TILL = 3000;

/**
 * The only place the lottery and the QR data live (ADR-0065, CLAUDE.md NEVER): this process's
 * memory, never the database, a file or a log. Since ADR-0299 (owner 2026-12-07) every receipt a
 * till issued in its open shift reprints with them, from the sales history too, as often as the
 * cashier asks, until that till's shift closes; before it only the till's last receipt did.
 * A **late** receipt (PosAPI was away at the sale and the edge issued it afterwards) waits in
 * «e-Баримт» until its first print, then reprints like the others.
 * A restart forgets everything: every reprint is then a copy («ХУУЛБАР»).
 */
@Injectable()
export class PrintableCache {
  /** Per till, its shift's receipts in the order they were issued. */
  private readonly shift = new Map<string, Map<string, EdgePrintSecrets>>();
  /** The late receipts not printed yet, with their till. */
  private readonly late = new Map<string, string>();

  rememberLast(tillCode: string, clientId: string, secrets: EdgePrintSecrets): void {
    let receipts = this.shift.get(tillCode);
    if (!receipts) {
      receipts = new Map();
      this.shift.set(tillCode, receipts);
    }
    receipts.set(clientId, secrets);
    while (receipts.size > PER_TILL) {
      const oldest = receipts.keys().next().value as string;
      receipts.delete(oldest);
      this.late.delete(oldest);
    }
  }

  rememberLate(tillCode: string, clientId: string, secrets: EdgePrintSecrets): void {
    this.rememberLast(tillCode, clientId, secrets);
    this.late.set(clientId, tillCode);
  }

  /**
   * The secrets to print `clientId` with at `tillCode`: a receipt of that till's open shift, or a
   * late receipt at any till; null when it is to be printed as a copy.
   */
  take(tillCode: string, clientId: string): EdgePrintSecrets | null {
    const lateTill = this.late.get(clientId);
    if (lateTill !== undefined) {
      this.late.delete(clientId);
      return this.shift.get(lateTill)?.get(clientId) ?? null;
    }
    return this.shift.get(tillCode)?.get(clientId) ?? null;
  }

  /** The late receipts still waiting for their first print, with the till that sold them. */
  ready(): { clientId: string; tillCode: string }[] {
    return [...this.late].map(([clientId, tillCode]) => ({ clientId, tillCode }));
  }

  /** The till's shift closed: its receipts and its late receipts are gone. */
  forgetTill(tillCode: string): void {
    this.shift.delete(tillCode);
    for (const [clientId, till] of this.late) {
      if (till === tillCode) this.late.delete(clientId);
    }
  }
}
