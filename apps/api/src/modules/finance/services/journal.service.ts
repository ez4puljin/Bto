import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { LineV1 } from '@tugeel/fin-contract';
import {
  FINANCE_LIMITS,
  type GlRole,
  JOURNAL_SOURCE_DOC_TYPES,
  type JournalCorrectable,
  type JournalSource,
  type JournalSourceDocType,
} from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { eq, inArray, or } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import {
  type FinCallContext,
  type FinEntryOrigin,
  type FinEntrySummary,
  FinError,
  FinJournalPosting,
  FinJournalReader,
  FinReader,
} from '../../../finance-core';
import {
  BTO_SOURCE,
  FIN_DOC_TYPES,
  FIN_SOURCE,
  FinPartiesBridge,
  MANUAL_KEY,
  POSTING_KEY_OF_ROLE,
} from '../../fin-bridge';
import { type Actor, AuditService, type AuthContext, UserNamesService } from '../../identity';
import { CustomersService, SuppliersService } from '../../partners';
import { bankStatementLines, creditNotes, invoices, journalCorrections } from '../schema';
import { reversalDayOfLine } from './bank-line-reversal';
import { FinBooks, staffContext } from './fin-books';
import { FinPosting, translated } from './fin-posting';
import { GlAccountsService } from './gl-accounts.service';
import { TAX_CODE_OF_ROLE } from './intake-lines';
import { MoneyAccountsService } from './money-accounts.service';

/**
 * One side of an entry: the account by role (an automatic entry), by id (a manual entry, a
 * voucher's other account) or through a money account (its account), never two of them.
 */
export interface JournalLineInput {
  role?: GlRole;
  accountId?: number;
  debit: Decimal;
  credit: Decimal;
  customerId?: number | null;
  /** The supplier of a line on the payables (F3, ADR-0091). */
  supplierId?: number | null;
  moneyAccountId?: number | null;
  description?: string | null;
  /** The taxable base of a tax line (VAT_PAYABLE), as the intake's line carries it (ADR-0300). */
  taxBase?: Decimal | null;
}

export interface JournalEntryInput {
  entryDate: string;
  description: string;
  source: JournalSource;
  sourceType?: JournalSourceDocType | null;
  sourceId?: number | null;
  /** The document's warehouses: every line carries their branch when they share one (ADR-0106 #4). */
  warehouseIds?: readonly number[];
  lines: readonly JournalLineInput[];
}

export interface JournalEntryRef {
  id: number;
  number: string;
}

export interface JournalEntrySummary {
  id: number;
  number: string;
  entryDate: string;
  description: string;
  source: JournalSource;
  sourceType: JournalSourceDocType | null;
  sourceId: number | null;
  sourceNumber: string | null;
  reversesId: number | null;
  reversesNumber: string | null;
  reversedById: number | null;
  reversedByNumber: string | null;
  /** Σ debit (= Σ credit). */
  amount: Decimal;
  lineCount: number;
  postedByName: string | null;
  createdAt: Date;
}

export interface JournalLineView {
  id: number;
  lineNo: number;
  accountId: number;
  accountCode: string;
  accountName: string;
  debit: Decimal;
  credit: Decimal;
  customerId: number | null;
  customerName: string | null;
  supplierId: number | null;
  supplierName: string | null;
  moneyAccountId: number | null;
  moneyAccountName: string | null;
  description: string | null;
}

/** The other entry of a correction (ADR-0323), with why it was corrected and by whom. */
export interface JournalCorrectionLink {
  id: number;
  number: string;
  reason: string;
  byName: string | null;
  at: Date;
}

export interface JournalEntryDetail extends JournalEntrySummary {
  lines: JournalLineView[];
  /** Whether «Гүйлгээ засах» takes this entry, or why not (ADR-0323). */
  correctable: JournalCorrectable;
  /** The entry this one was written in place of. */
  corrects: JournalCorrectionLink | null;
  /** The entry written in place of this one. */
  correctedBy: JournalCorrectionLink | null;
  /**
   * Its earlier versions, newest first (ADR-0333): each the entry as it stood before a correction,
   * with that correction's reason, person and time. Empty for an entry never corrected.
   */
  history: JournalCorrectionLink[];
}

export interface JournalQuery {
  from?: string;
  to?: string;
  source?: JournalSource;
  accountId?: number;
  customerId?: number;
  journal?: string;
  /** Leave out an entry taken back on its own day and that reversal (ADR-0326). */
  hideCancelled?: boolean;
  cursor?: string;
  limit?: number;
}

export interface AccountLedgerLine {
  id: number;
  entryId: number;
  entryNumber: string;
  entryDate: string;
  entryDescription: string;
  source: JournalSource;
  lineNo: number;
  debit: Decimal;
  credit: Decimal;
  customerId: number | null;
  customerName: string | null;
  /** The core's party of the line, whatever its kind (a customer, a supplier, a staff member, a typed name). */
  partyId: string | null;
  partyName: string | null;
  description: string | null;
  /** Debit − credit of the account after this line, oldest first. */
  balanceAfter: Decimal;
}

export interface AccountLedgerQuery {
  /** The account's lines of one party only (ADR-0117 #2). */
  partyId?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

/** A party with lines on an account: the account report's party filter (ADR-0117 #2). */
export interface AccountParty {
  partyId: string;
  name: string;
  kind: string;
  lineCount: number;
}

export interface AccountLedgerPage {
  data: AccountLedgerLine[];
  nextCursor: string | null;
  /** Debit − credit before `from` (0 without `from`). */
  opening: Decimal;
}

const MONEY_SCALE = 2;
/** The vouchers' source document types under source FIN (F2, ADR-0090). */
const VOUCHER_DOC_TYPES = [
  FIN_DOC_TYPES.CUSTOMER_RECEIPT.docType,
  FIN_DOC_TYPES.CUSTOMER_REFUND.docType,
] as const;
const MANUAL_DOC_TYPE = FIN_DOC_TYPES.JOURNAL.docType;

/**
 * The general journal (ADR-0060 #7), kept by the Finance Core (F1, ADR-0089; F2, ADR-0090):
 * numbered, balanced, append-only entries in `fin.journal_*`. The documents' entries come from the
 * intake (invoices, credit notes, vouchers); a manual entry is a JOURNAL document of the core's
 * screens, posted as the staff member and reversed by the intake; the POS shift entries still post
 * through F1's façade until H2. Σ debit = Σ credit is checked here, again by the core and once more
 * by the database at commit.
 */
@Injectable()
export class JournalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly accounts: GlAccountsService,
    private readonly moneyAccounts: MoneyAccountsService,
    private readonly customers: CustomersService,
    private readonly suppliers: SuppliersService,
    private readonly names: UserNamesService,
    private readonly posting: FinJournalPosting,
    private readonly reader: FinJournalReader,
    private readonly documents: FinReader,
    private readonly intake: FinPosting,
    private readonly parties: FinPartiesBridge,
    private readonly books: FinBooks,
  ) {}

  /**
   * Posts an automatic entry by role inside the caller's transaction through the core's façade
   * (the POS shift close until H2); 422 JOURNAL_UNBALANCED when Σ differ. The core numbers it.
   */
  async post(tx: Tx, actor: Actor, input: JournalEntryInput): Promise<JournalEntryRef> {
    checkLines(input.lines);
    if (input.lines.some((line) => line.customerId != null)) {
      return this.postWithPartiesInTx(tx, actor, input);
    }
    const explicit = input.lines.flatMap((line, index) =>
      line.accountId === undefined ? [] : [{ id: line.accountId, index }],
    );
    if (explicit.length) {
      await this.accounts.activeByIds(
        explicit.map((own) => own.id),
        (at) => `lines[${explicit[at]?.index ?? at}].accountId`,
        tx,
      );
    }
    const description = checkedDescription(input.description);
    const company = await this.books.company();
    try {
      return await this.posting.postEntryInTx(tx, this.books.source(actor), {
        company,
        entryDate: input.entryDate,
        description,
        sourceDoc:
          input.sourceType && input.sourceId != null
            ? { type: input.sourceType, id: String(input.sourceId) }
            : null,
        branch: await this.intake.branchRefOfWarehousesInTx(tx, input.warehouseIds ?? []),
        lines: input.lines.map((line) => ({
          key: line.role === undefined ? null : POSTING_KEY_OF_ROLE[line.role].code,
          accountId: line.accountId ?? null,
          moneyAccountId: line.moneyAccountId ?? null,
          partyId: null,
          debit: line.debit,
          credit: line.credit,
          description: line.description?.trim() || null,
        })),
      });
    } catch (error) {
      throw translated(error);
    }
  }

  /**
   * ADR-0300: an automatic entry with a line on a customer's party (a till shift's cash and card on
   * the owner's receivable accounts 120104 / 120105) cannot go through the façade, which posts no
   * open item: it goes through the intake as a JOURNAL document of the source's own type, its
   * source document's id its identity (a repeat is the same document). Only a shift close does so.
   */
  private async postWithPartiesInTx(
    tx: Tx,
    actor: Actor,
    input: JournalEntryInput,
  ): Promise<JournalEntryRef> {
    if (input.sourceType !== 'POS_SHIFT' || input.sourceId == null) {
      throw new Error('only a till shift close posts an automatic entry with a party');
    }
    const description = checkedDescription(input.description);
    const lines: LineV1[] = [];
    for (const [index, line] of input.lines.entries()) {
      if (line.role === undefined || line.accountId !== undefined) {
        throw new Error('an automatic entry with a party posts by role only');
      }
      const debit = line.debit.gt(0);
      const taxCode = TAX_CODE_OF_ROLE[line.role];
      lines.push({
        lineNo: index + 1,
        key: POSTING_KEY_OF_ROLE[line.role].code,
        side: debit ? 'DEBIT' : 'CREDIT',
        amount: (debit ? line.debit : line.credit).toFixed(MONEY_SCALE),
        ...(taxCode && line.taxBase
          ? { tax: { code: taxCode, base: line.taxBase.toFixed(MONEY_SCALE), lineCount: 1 } }
          : {}),
        ...(line.customerId != null
          ? { party: await this.partyOfCustomer(tx, actor, line.customerId) }
          : {}),
        ...(line.description?.trim() ? { description: line.description.trim() } : {}),
      });
    }
    const total = input.lines.reduce((sum, line) => sum.plus(line.debit), new Decimal(0));
    const branch = await this.intake.branchRefOfWarehousesInTx(tx, input.warehouseIds ?? []);
    const result = await this.intake.submitInTx(tx, this.books.source(actor), {
      source: {
        system: BTO_SOURCE,
        docType: FIN_DOC_TYPES.POS_SHIFT.docType,
        docId: String(input.sourceId),
      },
      body: {
        action: 'POST',
        documentType: FIN_DOC_TYPES.POS_SHIFT.code,
        documentDate: input.entryDate,
        currency: 'MNT',
        description,
        controlTotal: total.toFixed(MONEY_SCALE),
        lines,
        ...(branch !== null ? { branch } : {}),
      },
    });
    const id = Number.parseInt(result.document?.journalEntryId ?? '', 10);
    const number = result.document?.journalNo ?? null;
    if (!Number.isSafeInteger(id) || number === null) {
      throw new Error('the shift close was not posted');
    }
    return { id, number };
  }

  /** A customer's party as the intake names it, made first when the core has not seen it. */
  private async partyOfCustomer(tx: Tx, actor: Actor, customerId: number) {
    await this.parties.customerPartyInTx(tx, actor, customerId);
    return this.parties.customerPartyIn(tx, customerId);
  }

  /**
   * Reverses a façade entry: the same lines with the sides swapped, dated `entryDate`, naming the
   * original. An entry is reversed once.
   */
  async reverse(
    tx: Tx,
    actor: Actor,
    entryId: number,
    input: { entryDate: string; description: string },
  ): Promise<JournalEntryRef> {
    const company = await this.books.company();
    const original = await this.reader.entry(this.books.source(), { company, id: entryId }, tx);
    if (!original) throw notFound('journal_entry', entryId);
    await this.assertNotReversed(tx, company, entryId, original.number);
    try {
      return await this.posting.reverseEntryInTx(tx, this.books.source(actor), {
        company,
        entryId,
        entryDate: input.entryDate,
        description: checkedDescription(input.description),
      });
    } catch (error) {
      throw translated(error);
    }
  }

  /**
   * A manual entry (`finance.journal.manage`), dated today or earlier: a JOURNAL document of the
   * core's screens, posted as the staff member (source FIN). A line on a cash or bank account names
   * its cash box or bank account, a line on the receivables its customer, a line on the payables its
   * supplier (the controls, ADR-0072 #2; suppliers since F3, ADR-0091): a supplier's payment or a
   * service bill is such an entry (owner, 2026-10-20). `key` is the request's Idempotency-Key: the document's identity.
   */
  async postManual(
    ctx: AuthContext,
    input: { entryDate: string; description: string; lines: readonly JournalLineInput[] },
    key?: string | null,
  ): Promise<JournalEntryDetail> {
    const entryId = await inTransaction(this.db, (tx) => this.postManualInTx(tx, ctx, input, key));
    return this.get(entryId);
  }

  /**
   * The same inside the caller's transaction (a bank statement's line, ADR-0169, whose row is locked
   * first): the new entry's id. The checks come before any write, so a refusal leaves nothing.
   */
  async postManualInTx(
    tx: Tx,
    ctx: AuthContext,
    input: { entryDate: string; description: string; lines: readonly JournalLineInput[] },
    key?: string | null,
    /** Who the core sees posting it; the staff member with their own rights when left out. */
    as?: FinCallContext,
  ): Promise<number> {
    assertNotFuture(input.entryDate);
    checkLines(input.lines);
    const description = checkedDescription(input.description);
    const ids = input.lines.map((line, index) => {
      if (line.accountId === undefined)
        throw invalid(`lines[${index}].accountId`, 'required', 'an account');
      return line.accountId;
    });
    const accounts = await this.accounts.activeByIds(
      ids,
      (index) => `lines[${index}].accountId`,
      tx,
    );
    const money = new Map((await this.moneyAccounts.list(tx)).map((row) => [row.id, row]));
    const lines: LineV1[] = [];
    for (const [index, line] of input.lines.entries()) {
      const account = accounts.get(ids[index] ?? 0);
      if (!account) throw invalid(`lines[${index}].accountId`, 'exists', 'an account');
      const debit = line.debit.gt(0);
      const moneyAccount = line.moneyAccountId == null ? undefined : money.get(line.moneyAccountId);
      if (line.moneyAccountId != null && !moneyAccount) {
        throw invalid(`lines[${index}].moneyAccountId`, 'exists', 'a cash box or bank account');
      }
      if (moneyAccount && moneyAccount.glAccountId !== account.id) {
        throw invalid(
          `lines[${index}].moneyAccountId`,
          'ofAccount',
          "a cash box or bank account of the line's account",
        );
      }
      let party: LineV1['party'];
      if (line.customerId != null && line.supplierId != null) {
        throw invalid(`lines[${index}].supplierId`, 'oneParty', 'a customer or a supplier');
      }
      const side = await this.partnerSide(tx, account.role, line, input.lines);
      if (side.customerId !== null) {
        await this.parties.customerPartyInTx(tx, ctx, side.customerId);
        party = await this.parties.customerPartyIn(tx, side.customerId);
      }
      if (side.supplierId !== null) {
        await this.suppliers.get(side.supplierId, tx);
        await this.parties.supplierPartyInTx(tx, ctx, side.supplierId);
        party = await this.parties.supplierPartyIn(tx, side.supplierId);
      }
      lines.push({
        lineNo: index + 1,
        key: MANUAL_KEY,
        side: debit ? 'DEBIT' : 'CREDIT',
        amount: (debit ? line.debit : line.credit).toFixed(MONEY_SCALE),
        accountCode: account.code,
        ...(moneyAccount ? { moneyAccount: moneyAccount.code } : {}),
        ...(party ? { party } : {}),
        ...(line.description?.trim() ? { description: line.description.trim() } : {}),
      });
    }
    const total = input.lines.reduce((sum, line) => sum.plus(line.debit), new Decimal(0));
    const payableLines = new Set(
      input.lines.flatMap((_, index) =>
        accounts.get(ids[index] ?? 0)?.role === 'AP' ? [index] : [],
      ),
    );
    const result = await this.submitManual(tx, ctx, payableLines, as, {
      source: { system: FIN_SOURCE, docType: MANUAL_DOC_TYPE, docId: key ?? randomUUID() },
      body: {
        action: 'POST',
        documentType: FIN_DOC_TYPES.JOURNAL.code,
        documentDate: input.entryDate,
        currency: 'MNT',
        description,
        controlTotal: total.toFixed(MONEY_SCALE),
        lines,
      },
    });
    const posted = Number.parseInt(result.document?.journalEntryId ?? '0', 10);
    await this.audit.record(tx, ctx, {
      action: 'POST',
      entity: 'journal_entries',
      entityId: posted,
      after: {
        number: result.document?.journalNo ?? null,
        entryDate: input.entryDate,
        lines: input.lines.map((line) => ({
          accountId: line.accountId,
          debit: line.debit.toFixed(MONEY_SCALE),
          credit: line.credit.toFixed(MONEY_SCALE),
        })),
      },
    });
    return posted;
  }

  /**
   * ADR-0306: a supplier and its buyer card are one partner whose payable (role AP, 310101) lives
   * on the supplier and whose receivable (role AR, 120101) on the buyer card. A line on either
   * account that names the other card goes to the right card, so the partner never shows twice.
   */
  private async partnerSide(
    tx: Tx,
    role: string | null,
    line: { accountId?: number; customerId?: number | null; supplierId?: number | null },
    all: readonly { accountId?: number; customerId?: number | null; supplierId?: number | null }[],
  ): Promise<{ customerId: number | null; supplierId: number | null }> {
    const customerId = line.customerId ?? null;
    const supplierId = line.supplierId ?? null;
    // An entry naming both cards of one partner on the same account moves an amount between them
    // on purpose (the accountant's correction of a line booked on the wrong card): it posts as
    // written. Any other line goes to the card that owns the account.
    if (role === 'AP' && customerId !== null) {
      const [link] = await this.customers.partnerLinks([customerId], [], tx);
      if (
        link &&
        !all.some(
          (other) => other.accountId === line.accountId && other.supplierId === link.supplierId,
        )
      ) {
        return { customerId: null, supplierId: link.supplierId };
      }
    }
    if (role === 'AR' && supplierId !== null) {
      const [link] = await this.customers.partnerLinks([], [supplierId], tx);
      if (
        link &&
        !all.some(
          (other) => other.accountId === line.accountId && other.customerId === link.customerId,
        )
      ) {
        return { customerId: link.customerId, supplierId: null };
      }
    }
    return { customerId, supplierId };
  }

  /** Reverses a manual entry by hand (the intake's REVERSE); automatic ones go through their document. */
  async reverseManual(
    ctx: AuthContext,
    entryId: number,
    input: { description: string },
  ): Promise<JournalEntryDetail> {
    const reversalId = await inTransaction(this.db, (tx) =>
      this.reverseManualInTx(tx, ctx, entryId, input),
    );
    return this.get(reversalId);
  }

  /** The day of the live opening, the day the books start from; null while there is none. */
  async openingDay(): Promise<string | null> {
    const live = await this.documents.documents(this.books.source(), {
      company: await this.books.company(),
      typeCodes: [FIN_DOC_TYPES.OPENING.code],
      reversed: false,
      limit: 1,
    });
    return live.rows[0]?.accountingDate ?? null;
  }

  /**
   * The same inside the caller's transaction: the reversing entry's id. A manual entry of a day the
   * opening already holds is taken back on its own day when no date is given (ADR-0325).
   */
  async reverseManualInTx(
    tx: Tx,
    ctx: AuthContext,
    entryId: number,
    /** `accountingDate`: the reversal's date, today when left out (a correction: the original's). */
    input: { description: string; accountingDate?: string },
    as?: FinCallContext,
  ): Promise<number> {
    const reason = checkedDescription(input.description);
    const company = await this.books.company();
    const original = await this.reader.entry(this.books.source(), { company, id: entryId }, tx);
    if (!original) throw notFound('journal_entry', entryId);
    const source = sourceOf(original);
    if ((source !== 'MANUAL' && source !== 'OPENING') || original.documentId === null) {
      throw invalid('entryId', 'manual', 'only a manual or opening entry is reversed by hand');
    }
    await this.assertNotReversed(tx, company, entryId, original.number);
    const ownDay =
      input.accountingDate === undefined && source === 'MANUAL'
        ? reversalDayOfLine(original.entryDate, await this.openingDay())
        : undefined;
    const result = await this.submitManual(tx, ctx, new Set(), as, {
      source: {
        system: FIN_SOURCE,
        docType: original.sourceDocType ?? MANUAL_DOC_TYPE,
        docId: original.sourceDocId ?? '',
      },
      body: {
        action: 'REVERSE',
        accountingDate: input.accountingDate ?? ownDay ?? businessDate(),
        reason,
      },
    });
    const reversed = Number.parseInt(result.document?.journalEntryId ?? '0', 10);
    await this.audit.record(tx, ctx, {
      action: 'POST',
      entity: 'journal_entries',
      entityId: reversed,
      after: { number: result.document?.journalNo ?? null, reverses: original.number },
    });
    return reversed;
  }

  async list(query: JournalQuery): Promise<{
    data: JournalEntrySummary[];
    nextCursor: string | null;
  }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const after = decodeCursor(query.cursor);
    let partyId: string | undefined;
    if (query.customerId) {
      partyId = (await this.parties.partiesOfCustomers([query.customerId])).get(query.customerId);
      if (partyId === undefined) return { data: [], nextCursor: null };
    }
    const rows = await this.reader.entries(this.books.source(), {
      company: await this.books.company(),
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      ...(query.source ? { origin: originOf(query.source) } : {}),
      ...(query.accountId ? { accountId: query.accountId } : {}),
      ...(query.journal ? { journal: query.journal } : {}),
      ...(partyId !== undefined ? { partyId } : {}),
      ...(query.hideCancelled ? { hideCancelled: true } : {}),
      ...(typeof after?.date === 'string' && typeof after?.id === 'number'
        ? { after: { date: after.date, id: after.id } }
        : {}),
      limit,
    });
    const page = toPage(rows, limit, (row) => ({ date: row.entryDate, id: row.id }));
    return { data: await this.summaries(page.data), nextCursor: page.nextCursor };
  }

  async get(id: number): Promise<JournalEntryDetail> {
    const entry = await this.reader.entry(this.books.source(), {
      company: await this.books.company(),
      id,
    });
    if (!entry) throw notFound('journal_entry', id);
    const [summary] = await this.summaries([entry]);
    if (!summary) throw notFound('journal_entry', id);
    const partyIds = entry.lines.flatMap((line) => (line.partyId === null ? [] : [line.partyId]));
    const customerOf = await this.parties.customersOfParties(partyIds);
    const customerNames = await this.customerNames([...customerOf.values()]);
    const supplierOf = await this.parties.suppliersOfParties(partyIds);
    const supplierNames = await this.supplierNames([...supplierOf.values()]);
    const [link] = await this.db
      .select()
      .from(journalCorrections)
      .where(or(eq(journalCorrections.originalEntryId, id), eq(journalCorrections.newEntryId, id)));
    const linkBy = link
      ? ((await this.names.namesOf([link.createdBy])).get(link.createdBy) ?? null)
      : null;
    const linkOf = (other: 'original' | 'new'): JournalCorrectionLink | null =>
      link === undefined
        ? null
        : {
            id: other === 'original' ? link.originalEntryId : link.newEntryId,
            number: other === 'original' ? link.originalNumber : link.newNumber,
            reason: link.reason,
            byName: linkBy,
            at: link.createdAt,
          };
    return {
      ...summary,
      correctable: correctableOf(entry, {
        reversed: summary.reversedById !== null,
        onBankStatement: await this.onBankStatement(id),
      }),
      corrects: link?.newEntryId === id ? linkOf('original') : null,
      // Every version carries the transaction's first number (ADR-0333).
      correctedBy:
        link !== undefined && link.originalEntryId === id
          ? {
              id: link.newEntryId,
              number: summary.number,
              reason: link.reason,
              byName: linkBy,
              at: link.createdAt,
            }
          : null,
      history: (await this.correctionChains([id])).get(id) ?? [],
      lines: entry.lines.map((line) => {
        const customerId = line.partyId === null ? null : (customerOf.get(line.partyId) ?? null);
        const supplierId = line.partyId === null ? null : (supplierOf.get(line.partyId) ?? null);
        return {
          id: line.id,
          lineNo: line.lineNo,
          accountId: line.accountId,
          accountCode: line.accountCode,
          accountName: line.accountName,
          debit: line.debit,
          credit: line.credit,
          customerId,
          customerName: customerId === null ? null : (customerNames.get(customerId) ?? null),
          supplierId,
          supplierName: supplierId === null ? null : (supplierNames.get(supplierId) ?? null),
          moneyAccountId: line.moneyAccountId,
          moneyAccountName: line.moneyAccountName,
          description: line.description,
        };
      }),
    };
  }

  /**
   * ADR-0333: for each of these entries written by a correction, the versions it replaced, newest
   * first (the last is the first version, whose number the entry carries on screen).
   */
  private async correctionChains(
    ids: readonly number[],
  ): Promise<Map<number, JournalCorrectionLink[]>> {
    const chains = new Map<number, JournalCorrectionLink[]>();
    const headOf = new Map<number, number>(ids.map((id) => [id, id]));
    let wanted = [...new Set(ids)];
    const userIds = new Set<number>();
    const steps: { head: number; row: typeof journalCorrections.$inferSelect }[] = [];
    // A chain is as long as the times one transaction was corrected: a few steps at most.
    for (let depth = 0; wanted.length > 0 && depth < 50; depth += 1) {
      const rows = await this.db
        .select()
        .from(journalCorrections)
        .where(inArray(journalCorrections.newEntryId, wanted));
      wanted = [];
      for (const row of rows) {
        const head = headOf.get(row.newEntryId);
        if (head === undefined) continue;
        steps.push({ head, row });
        userIds.add(row.createdBy);
        headOf.set(row.originalEntryId, head);
        wanted.push(row.originalEntryId);
      }
    }
    if (steps.length === 0) return chains;
    const names = await this.names.namesOf([...userIds]);
    for (const { head, row } of steps) {
      const chain = chains.get(head) ?? [];
      chain.push({
        id: row.originalEntryId,
        number: row.originalNumber,
        reason: row.reason,
        byName: names.get(row.createdBy) ?? null,
        at: row.createdAt,
      });
      chains.set(head, chain);
    }
    // Every version is the same transaction: it is named by the first version's number.
    for (const chain of chains.values()) {
      const first = chain.at(-1)?.number;
      if (first !== undefined) for (const link of chain) link.number = first;
    }
    return chains;
  }

  /** Whether a bank statement's line wrote this entry: it is then corrected on the statement. */
  async onBankStatement(entryId: number, executor: Db | Tx = this.db): Promise<boolean> {
    const [line] = await executor
      .select({ id: bankStatementLines.id })
      .from(bankStatementLines)
      .where(eq(bankStatementLines.journalEntryId, entryId))
      .limit(1);
    return line !== undefined;
  }

  /** The numbers of these entries (a document's «Ж-…» fact), by id. */
  async numbersOf(
    ids: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    return this.reader.numbers(
      this.books.source(),
      { company: await this.books.company(), ids },
      this.books.executor(executor),
    );
  }

  /** An account's lines newest first with the balance after each, and the opening balance. */
  async accountLedger(accountId: number, query: AccountLedgerQuery): Promise<AccountLedgerPage> {
    await this.accounts.get(accountId);
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const after = decodeCursor(query.cursor);
    const { rows, opening } = await this.reader.accountLedger(this.books.source(), {
      company: await this.books.company(),
      accountId,
      ...(query.partyId ? { partyId: query.partyId } : {}),
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      ...(typeof after?.date === 'string' &&
      typeof after?.entryId === 'number' &&
      typeof after?.lineNo === 'number'
        ? { after: { date: after.date, entryId: after.entryId, lineNo: after.lineNo } }
        : {}),
      limit,
    });
    const page = toPage(rows, limit, (row) => ({
      date: row.entryDate,
      entryId: row.entryId,
      lineNo: row.lineNo,
    }));
    const customerOf = await this.parties.customersOfParties(
      page.data.flatMap((row) => (row.partyId === null ? [] : [row.partyId])),
    );
    const customerNames = await this.customerNames([...customerOf.values()]);
    return {
      data: page.data.map((row) => {
        const customerId = row.partyId === null ? null : (customerOf.get(row.partyId) ?? null);
        return {
          id: row.id,
          entryId: row.entryId,
          entryNumber: row.entryNumber,
          entryDate: row.entryDate,
          entryDescription: row.entryDescription,
          source: sourceOf(row),
          lineNo: row.lineNo,
          debit: row.debit,
          credit: row.credit,
          customerId,
          customerName: customerId === null ? null : (customerNames.get(customerId) ?? null),
          partyId: row.partyId,
          partyName: row.partyName,
          description: row.description,
          balanceAfter: row.balanceAfter,
        };
      }),
      nextCursor: page.nextCursor,
      opening,
    };
  }

  /** The parties with lines on an account, by name (≤ 200), for the ledger's party filter. */
  async accountParties(accountId: number, q?: string): Promise<AccountParty[]> {
    await this.accounts.get(accountId);
    return this.reader.accountParties(this.books.source(), {
      company: await this.books.company(),
      accountId,
      ...(q ? { q } : {}),
      limit: 200,
    });
  }

  /** Posts a manual entry or its reversal as the staff member, in today's words on a refusal. */
  private async submitManual(
    tx: Tx,
    ctx: AuthContext,
    payableLines: ReadonlySet<number>,
    as: FinCallContext | undefined,
    command: Parameters<FinPosting['submitInTx']>[2],
  ) {
    try {
      return await this.intake.submitInTx(tx, as ?? this.books.user(staffContext(ctx)), command);
    } catch (error) {
      throw manualRefusal(error, payableLines);
    }
  }

  private async assertNotReversed(
    tx: Tx,
    company: string,
    entryId: number,
    number: string,
  ): Promise<void> {
    const already = (
      await this.reader.reversals(this.books.source(), { company, ids: [entryId] }, tx)
    ).get(entryId);
    if (already) {
      throw invalid('entryId', 'notReversed', `entry ${number} is reversed by ${already.number}`);
    }
  }

  private async summaries(rows: readonly FinEntrySummary[]): Promise<JournalEntrySummary[]> {
    if (rows.length === 0) return [];
    const company = await this.books.company();
    const ctx = this.books.source();
    const reversedBy = await this.reader.reversals(ctx, {
      company,
      ids: rows.map((row) => row.id),
    });
    const reverses = await this.reader.numbers(ctx, {
      company,
      ids: rows.flatMap((row) => (row.reversesId === null ? [] : [row.reversesId])),
    });
    const docs = rows.map((row) => sourceDocOf(row));
    const sourceNumbers = await this.sourceNumbers(ctx, company, docs);
    const userIds = rows.flatMap((row) => {
      const id = userIdOf(row.actor.ref);
      return id === null ? [] : [id];
    });
    const names = await this.names.namesOf(userIds);
    const chains = await this.correctionChains(rows.map((row) => row.id));
    return rows.map((row, index) => {
      const doc = docs[index] ?? null;
      const userId = userIdOf(row.actor.ref);
      // ADR-0333: a corrected entry is the first version's transaction, under its number.
      const chain = chains.get(row.id);
      return {
        id: row.id,
        number: chain?.at(-1)?.number ?? row.number,
        entryDate: row.entryDate,
        description: row.description,
        source: sourceOf(row),
        sourceType: doc?.type ?? null,
        sourceId: doc?.id ?? null,
        sourceNumber: doc === null ? null : (sourceNumbers.get(`${doc.type}:${doc.id}`) ?? null),
        reversesId: row.reversesId,
        reversesNumber: row.reversesId === null ? null : (reverses.get(row.reversesId) ?? null),
        reversedById: reversedBy.get(row.id)?.id ?? null,
        reversedByNumber: reversedBy.get(row.id)?.number ?? null,
        amount: row.amount,
        lineCount: row.lineCount,
        postedByName: userId === null ? null : (names.get(userId) ?? null),
        createdAt: row.postedAt,
      };
    });
  }

  /** The numbers of the documents behind automatic entries, by `${type}:${id}`. */
  private async sourceNumbers(
    ctx: FinCallContext,
    company: string,
    docs: readonly ({ type: JournalSourceDocType; id: number } | null)[],
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const idsOf = (type: JournalSourceDocType) =>
      docs.flatMap((doc) => (doc !== null && doc.type === type ? [doc.id] : []));
    const tables = [['INVOICE', invoices] as const, ['CREDIT_NOTE', creditNotes] as const];
    for (const [type, table] of tables) {
      const ids = idsOf(type);
      if (ids.length === 0) continue;
      const rows = await this.db
        .select({ id: table.id, number: table.number })
        .from(table)
        .where(inArray(table.id, ids));
      for (const row of rows) result.set(`${type}:${row.id}`, row.number);
    }
    const payments = idsOf('PAYMENT');
    if (payments.length) {
      const { rows } = await this.documents.documents(ctx, {
        company,
        typeCodes: [
          FIN_DOC_TYPES.CUSTOMER_RECEIPT.code,
          FIN_DOC_TYPES.CUSTOMER_REFUND.code,
          FIN_DOC_TYPES.OTHER_RECEIPT.code,
          FIN_DOC_TYPES.OTHER_PAYMENT.code,
        ],
        ids: payments,
      });
      for (const row of rows) result.set(`PAYMENT:${row.id}`, row.number);
    }
    for (const [id, number] of await this.numbersOf(idsOf('JOURNAL'))) {
      result.set(`JOURNAL:${id}`, number);
    }
    return result;
  }

  private async supplierNames(ids: readonly number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    return new Map(
      (await this.suppliers.getMany([...new Set(ids)])).map((supplier) => [
        supplier.id,
        supplier.name,
      ]),
    );
  }

  private async customerNames(ids: readonly number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    return new Map(
      (await this.customers.getMany([...new Set(ids)])).map((customer) => [
        customer.id,
        customer.name,
      ]),
    );
  }
}

function checkLines(lines: readonly JournalLineInput[]): void {
  if (lines.length < 2) throw invalid('lines', 'min', 'an entry has at least two lines');
  if (lines.length > FINANCE_LIMITS.maxJournalLines) {
    throw invalid('lines', 'max', `at most ${FINANCE_LIMITS.maxJournalLines} lines`);
  }
  let debit = new Decimal(0);
  let credit = new Decimal(0);
  lines.forEach((line, index) => {
    const path = `lines[${index}]`;
    for (const [side, value] of [
      ['debit', line.debit],
      ['credit', line.credit],
    ] as const) {
      if (value.isNegative() || value.decimalPlaces() > MONEY_SCALE) {
        throw invalid(`${path}.${side}`, 'money', 'a non-negative amount with 2 decimals');
      }
    }
    if (line.debit.isZero() === line.credit.isZero()) {
      throw invalid(path, 'oneSide', 'a line is either a debit or a credit');
    }
    debit = debit.plus(line.debit);
    credit = credit.plus(line.credit);
  });
  if (!debit.eq(credit)) {
    throw new AppError('JOURNAL_UNBALANCED', 'the debits and the credits differ', {
      debit: debit.toFixed(MONEY_SCALE),
      credit: credit.toFixed(MONEY_SCALE),
    });
  }
}

/** A manual line the controls refuse, as the field the accountant must fill (ADR-0072 #2). */
function manualRefusal(error: unknown, payableLines: ReadonlySet<number>): unknown {
  if (!(error instanceof FinError)) return translated(error);
  const path = typeof error.params?.path === 'string' ? error.params.path : '';
  const index = /lines\.(\d+)/.exec(path)?.[1];
  if (index !== undefined && error.code === 'FIN_MONEY_ACCOUNT_REQUIRED') {
    return invalid(`lines[${index}].moneyAccountId`, 'required', 'a cash box or bank account');
  }
  if (index !== undefined && error.code === 'FIN_PARTY_REQUIRED') {
    return payableLines.has(Number.parseInt(index, 10))
      ? invalid(`lines[${index}].supplierId`, 'required', 'a supplier')
      : invalid(`lines[${index}].customerId`, 'required', 'a customer');
  }
  if (index !== undefined && error.code === 'FIN_ACCOUNT_INACTIVE') {
    return invalid(`lines[${index}].accountId`, 'active', 'the account is inactive');
  }
  return translated(error);
}

/**
 * Whether «Гүйлгээ засах» takes an entry (ADR-0323): only a manual entry of the core's own screens
 * (source FIN, a JOURNAL document) that still stands and that no bank statement's line wrote.
 * Everything else is corrected where it was made.
 */
export function correctableOf(
  row: Pick<FinEntrySummary, 'system' | 'sourceDocType' | 'reversesId' | 'documentId'>,
  state: { reversed: boolean; onBankStatement: boolean },
): JournalCorrectable {
  if (row.reversesId !== null) return 'REVERSAL';
  if (
    row.system !== FIN_SOURCE ||
    row.sourceDocType !== MANUAL_DOC_TYPE ||
    row.documentId === null
  ) {
    return 'SOURCE';
  }
  if (state.reversed) return 'REVERSED';
  if (state.onBankStatement) return 'BANK_STATEMENT';
  return 'YES';
}

/** Today's `source` of an entry, from where the core says it came from (ADR-0089 #3, ADR-0090). */
function sourceOf(row: {
  system: string;
  sourceDocType: string | null;
  reversesId: number | null;
}): JournalSource {
  if (row.system === FIN_SOURCE) {
    if (row.sourceDocType === 'OPENING') return 'OPENING';
    if ((VOUCHER_DOC_TYPES as readonly (string | null)[]).includes(row.sourceDocType)) {
      return row.reversesId === null ? 'AUTO_PAYMENT' : 'AUTO_VOID';
    }
    return 'MANUAL';
  }
  if (row.reversesId !== null) return 'AUTO_VOID';
  switch (row.sourceDocType) {
    case FIN_DOC_TYPES.SALES_INVOICE.docType:
      return 'AUTO_INVOICE';
    case FIN_DOC_TYPES.SALES_RETURN.docType:
      return 'AUTO_CREDIT_NOTE';
    case 'POS_SHIFT':
      return 'AUTO_POS_SHIFT';
    case 'POS_RETURN':
      return 'AUTO_POS_RETURN';
    default:
      return 'MANUAL';
  }
}

/** The core's origin filter of a `source`. */
function originOf(source: JournalSource): FinEntryOrigin {
  switch (source) {
    case 'MANUAL':
      return { system: FIN_SOURCE, docType: [MANUAL_DOC_TYPE] };
    case 'OPENING':
      return { system: FIN_SOURCE, docType: 'OPENING' };
    case 'AUTO_VOID':
      return {
        system: [BTO_SOURCE, FIN_SOURCE],
        docType: [
          FIN_DOC_TYPES.SALES_INVOICE.docType,
          FIN_DOC_TYPES.SALES_RETURN.docType,
          'POS_SHIFT',
          'POS_RETURN',
          ...VOUCHER_DOC_TYPES,
        ],
        reversal: true,
      };
    case 'AUTO_INVOICE':
      return { system: BTO_SOURCE, docType: FIN_DOC_TYPES.SALES_INVOICE.docType, reversal: false };
    case 'AUTO_PAYMENT':
      return { system: FIN_SOURCE, docType: [...VOUCHER_DOC_TYPES], reversal: false };
    case 'AUTO_CREDIT_NOTE':
      return { system: BTO_SOURCE, docType: FIN_DOC_TYPES.SALES_RETURN.docType, reversal: false };
    case 'AUTO_POS_SHIFT':
      return { system: BTO_SOURCE, docType: 'POS_SHIFT', reversal: false };
    case 'AUTO_POS_RETURN':
      return { system: BTO_SOURCE, docType: 'POS_RETURN', reversal: false };
  }
}

/** The document behind an automatic entry as today's API names it (none on a reversal). */
function sourceDocOf(row: FinEntrySummary): { type: JournalSourceDocType; id: number } | null {
  const source = sourceOf(row);
  if (source === 'AUTO_VOID' || source === 'MANUAL' || source === 'OPENING') return null;
  if (source === 'AUTO_PAYMENT') {
    return row.documentId === null ? null : { type: 'PAYMENT', id: row.documentId };
  }
  if (row.sourceDocId === null || !/^\d+$/.test(row.sourceDocId)) return null;
  const type: JournalSourceDocType | undefined =
    source === 'AUTO_INVOICE'
      ? 'INVOICE'
      : source === 'AUTO_CREDIT_NOTE'
        ? 'CREDIT_NOTE'
        : JOURNAL_SOURCE_DOC_TYPES.find((own) => own === row.sourceDocType);
  return type === undefined ? null : { type, id: Number.parseInt(row.sourceDocId, 10) };
}

/** The users.id of a `user:<id>` actor ref, or null for Bto itself or a job. */
function userIdOf(ref: string): number | null {
  const match = /^user:(\d+)$/.exec(ref);
  return match?.[1] === undefined ? null : Number.parseInt(match[1], 10);
}

function checkedDescription(value: string): string {
  const description = value.trim();
  if (description.length === 0 || description.length > FINANCE_LIMITS.maxDescription) {
    throw invalid('description', 'length', `1 to ${FINANCE_LIMITS.maxDescription} characters`);
  }
  return description;
}

/** A document date is today or earlier (Ulaanbaatar). */
export function assertNotFuture(date: string, path = 'entryDate'): void {
  if (date > businessDate()) throw invalid(path, 'notFuture', 'today or earlier');
}
