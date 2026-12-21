import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { SettlementGroup } from '@tugeel/shared/finance';
import type { Decimal } from '@tugeel/shared/money';
import { normalizeMnPhone } from '@tugeel/shared/phone';
import {
  type CustomerKind,
  cleanTaxNumber,
  isConsumerNo,
  isTinFor,
  normalizeRegNo,
} from '@tugeel/shared/taxpayer';
import { normalizeName, searchKeys } from '@tugeel/shared/text';
import { conditionDays, type SegmentCondition } from '@tugeel/shared/segments';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn, onBusinessDays } from '../../../common/db/days';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import {
  type Actor,
  type AuthContext,
  AuditService,
  CustomerAccountsService,
  type CustomerUserStatus,
} from '../../identity';
import {
  CUSTOMER_CHANGED_HOOK,
  CUSTOMER_DEBT_READER,
  type CustomerChangedHook,
  type CustomerDebtReader,
  type CustomerOverdue,
  type CustomerPartyFacts,
} from '../hooks';
import { customerAddresses, customerContacts, customers, type PARTNER_STATUSES } from '../schema';
import { type AddressInput, CustomerAddressesService } from './customer-addresses.service';
import { CustomerCategoriesService, categoryTreeSql } from './customer-categories.service';
import {
  advisoryLock,
  codeOnOtherSide,
  freeOfOtherSide,
  LOCKS,
  nextNumericCode,
  optionalText,
  partnerSearch,
} from './support';

type CustomerRow = typeof customers.$inferSelect;
type AddressRow = typeof customerAddresses.$inferSelect;
type ContactRow = typeof customerContacts.$inferSelect;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

export interface CustomerInput {
  /** Omitted: the next free number. */
  code?: string;
  kind: CustomerKind;
  name: string;
  regNo?: string | null;
  tin?: string | null;
  consumerNo?: string | null;
  phone?: string | null;
  vatPayer?: boolean;
  cityPayer?: boolean;
  note?: string | null;
  /** The office's category (ADR-0107); null = none. */
  categoryId?: number | null;
  /** When its invoices fall due (ADR-0101): chosen at creation, then changed only with the credit. */
  settlementGroup: SettlementGroup;
  /** The first delivery address, created as the default one. */
  address?: AddressInput | null;
  /** The supplier this card is the buying side of (ADR-0306); only PartnerLinksService sets it. */
  supplierId?: number;
}

/** A customer as `directory()` lists it. */
export interface CustomerDirectoryEntry {
  id: number;
  code: string;
  name: string;
  status: PartnerStatus;
  kind: CustomerKind;
  categoryId: number | null;
  settlementGroup: SettlementGroup;
  /** The supplier it is the buying side of (ADR-0306). */
  supplierId: number | null;
}

export type CustomerPatch = Partial<
  Omit<CustomerInput, 'address' | 'settlementGroup' | 'supplierId'>
> & {
  status?: PartnerStatus;
};

export interface CreditInput {
  /** null = not decided yet (owner answer 2026-10-11). */
  creditLimit: Decimal | null;
  settlementGroup: SettlementGroup;
  creditHold: boolean;
  creditHoldReason: string | null;
}

export interface CreditTerms {
  creditLimit: Decimal | null;
  /** The invoices' due dates follow it (ADR-0101; `settlementDueDate` of @tugeel/shared/finance). */
  settlementGroup: SettlementGroup;
  creditHold: boolean;
}

/** A customer as the till's feed carries it (ADR-0109). */
export interface TillCustomer {
  id: number;
  code: string;
  name: string;
  tin: string | null;
  regNo: string | null;
  phone: string | null;
  creditHold: boolean;
  creditLimit: Decimal | null;
}

/** The customer row read under `lockForUpdate`: what an order confirmation decides on. */
export interface LockedCustomer {
  id: number;
  status: PartnerStatus;
  creditLimit: Decimal | null;
  settlementGroup: SettlementGroup;
  creditHold: boolean;
}

export interface CustomerQuery {
  q?: string;
  kind?: CustomerKind;
  status?: PartnerStatus;
  creditHold?: boolean;
  settlementGroup?: SettlementGroup;
  /** One category (ADR-0107). */
  categoryId?: number;
  /** Companies without a TIN: receipts wait for it (SPEC §6.10). */
  tinPending?: boolean;
  /** No GPS point on the default address. */
  gpsMissing?: boolean;
  /** The customer app account (ADR-0079 #11): ACTIVE, DISABLED, or NONE for stores without one. */
  app?: CustomerUserStatus | 'NONE';
  cursor?: string;
  limit?: number;
}

export interface CustomerSummary {
  id: number;
  code: string;
  kind: CustomerKind;
  name: string;
  regNo: string | null;
  tin: string | null;
  phone: string | null;
  status: PartnerStatus;
  creditHold: boolean;
  tinPending: boolean;
  address: string | null;
  hasGps: boolean;
}

/** An active customer with a GPS point: a store on the rep app's map. */
export interface LocatedCustomer {
  id: number;
  code: string;
  name: string;
  phone: string | null;
  /** The manual credit hold (no new orders) and its reason, set only while on hold. */
  creditHold: boolean;
  creditHoldReason: string | null;
  /** The overdue receivable (ADR-0101: a reminder, never a block); null when nothing is overdue. */
  overdue: CustomerOverdue | null;
  /** The address whose point this is: the default one, else the oldest active one with a point. */
  addressId: number;
  address: string | null;
  lat: Decimal;
  lng: Decimal;
}

/** A contact shown on a list row: the customer's or supplier's first one. */
export interface ListContact {
  name: string | null;
  phone: string | null;
}

/** A row of the customer list screen: the summary plus every other field (ADR-0037). */
export interface CustomerListItem extends CustomerSummary {
  consumerNo: string | null;
  vatPayer: boolean;
  cityPayer: boolean;
  /** null = the payer flags were never checked. */
  taxStatusSource: CustomerRow['taxStatusSource'];
  creditLimit: Decimal | null;
  settlementGroup: SettlementGroup;
  creditHoldReason: string | null;
  /** The overdue receivable (ADR-0101: a reminder, never a block); null when nothing is overdue. */
  overdue: CustomerOverdue | null;
  categoryId: number | null;
  categoryName: string | null;
  note: string | null;
  /** The point of the default address. */
  gps: { lat: Decimal; lng: Decimal } | null;
  contact: ListContact | null;
  /** The customer app account's status; null when the store has none (ADR-0079 #11). */
  appAccount: CustomerUserStatus | null;
}

export interface CustomerDetail extends Omit<
  CustomerRow,
  'searchText' | 'searchPhonetic' | 'searchVersion'
> {
  tinPending: boolean;
  addresses: AddressRow[];
  contacts: ContactRow[];
}

/** The audit snapshot of a customer row: no derived search keys. */
export function customerAuditView(row: CustomerRow) {
  const { searchText: _text, searchPhonetic: _phonetic, searchVersion: _version, ...rest } = row;
  return rest;
}

/**
 * Customers (SPEC §5.3, §6.2, §6.10; docs/modules/partners.md): every store is its own customer.
 * Credit fields change only through setCredit (partners.credit.manage); reads go through
 * `visibleTo`, the single place that will scope sales reps to their zones in delivery 7. A new
 * customer, or a change of its kind, name, TIN or register number, reaches its Finance Core party
 * through CUSTOMER_CHANGED_HOOK in the same transaction (ADR-0084). Overdue amounts come from
 * finance through CUSTOMER_DEBT_READER (ADR-0101).
 */
@Injectable()
export class CustomersService implements OnModuleInit {
  private changedHook: CustomerChangedHook | null = null;
  private debtReader: CustomerDebtReader | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly addresses: CustomerAddressesService,
    private readonly appAccounts: CustomerAccountsService,
    private readonly categories: CustomerCategoriesService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    try {
      this.changedHook = this.moduleRef.get<CustomerChangedHook>(CUSTOMER_CHANGED_HOOK, {
        strict: false,
      });
    } catch {
      this.changedHook = null;
    }
    try {
      this.debtReader = this.moduleRef.get<CustomerDebtReader>(CUSTOMER_DEBT_READER, {
        strict: false,
      });
    } catch {
      this.debtReader = null;
    }
  }

  /**
   * The overdue receivables of these customers (ADR-0101 #7: shown in red, never a block); empty
   * while finance is not loaded (the worker, tests of partners alone).
   */
  async overdueOf(ids: readonly number[]): Promise<Map<number, CustomerOverdue>> {
    if (!this.debtReader || ids.length === 0) return new Map();
    return this.debtReader.overdueOf([...new Set(ids)]);
  }

  /** The rows a user may read; every customer until sales reps arrive (delivery 7). */
  visibleTo(_ctx: AuthContext): SQL {
    return sql`true`;
  }

  /**
   * The suggested code of a new customer (ADR-0107 #3): with a category that has customers, the
   * category's largest code plus one (same width), stepping over codes other categories took;
   * otherwise the largest code of all plus one.
   */
  async nextCode(categoryId?: number | null, executor: Db | Tx = this.db): Promise<string> {
    if (categoryId) {
      const [last] = await executor
        .select({ code: customers.code })
        .from(customers)
        .where(eq(customers.categoryId, categoryId))
        .orderBy(desc(sql`length(${customers.code})`), desc(customers.code))
        .limit(1);
      if (last) return this.firstFreeAfter(last.code, executor);
    }
    return nextNumericCode(executor, 'customers');
  }

  /**
   * The first code after `code` that no customer has, keeping its width; past the width's last
   * number the largest code of all plus one.
   */
  private async firstFreeAfter(code: string, executor: Db | Tx): Promise<string> {
    const width = code.length;
    const text = (value: bigint) => value.toString().padStart(width, '0');
    let candidate = BigInt(code) + 1n;
    for (;;) {
      if (text(candidate).length !== width) return nextNumericCode(executor, 'customers');
      // Codes of one width sort as numbers: the taken run from the candidate on, a batch at a time.
      const taken = await executor
        .select({ code: customers.code })
        .from(customers)
        .where(
          sql`length(${customers.code}) = ${width} AND ${customers.code} >= ${text(candidate)}`,
        )
        .orderBy(asc(customers.code))
        .limit(500);
      for (const row of taken) {
        if (row.code !== text(candidate))
          return freeOfOtherSide(executor, 'customers', text(candidate));
        candidate += 1n;
      }
      if (taken.length < 500 && text(candidate).length === width) {
        return freeOfOtherSide(executor, 'customers', text(candidate));
      }
    }
  }

  create(actor: Actor, input: CustomerInput): Promise<CustomerDetail> {
    return inTransaction(this.db, async (tx) => {
      const id = await this.createInTx(tx, actor, input);
      return this.get(id, tx);
    });
  }

  /** One customer and its first address in the caller's transaction; returns the new id. */
  async createInTx(tx: Tx, actor: Actor, input: CustomerInput): Promise<number> {
    const values = this.validated(input.kind, {
      regNo: input.regNo,
      tin: input.tin,
      consumerNo: input.consumerNo,
      phone: input.phone,
    });
    if (input.categoryId) await this.categories.assertActive(tx, input.categoryId);
    await advisoryLock(tx, LOCKS.customerCode);
    const code = input.code ?? (await this.nextCode(input.categoryId, tx));
    // One partner is on one list (ADR-0306): a supplier's buying side is made through its link.
    if (input.supplierId === undefined && (await codeOnOtherSide(tx, 'customers', code))) {
      throw new AppError('PARTNER_CODE_TAKEN', `code ${code} is a supplier's`, { code });
    }
    const name = normalizeName(input.name);
    const keys = searchKeys(name, [code]);
    const payerChecked = input.vatPayer !== undefined || input.cityPayer !== undefined;
    const [row] = await tx
      .insert(customers)
      .values({
        code,
        kind: input.kind,
        name,
        searchText: keys.strict,
        searchPhonetic: keys.phonetic,
        searchVersion: keys.version,
        regNo: values.regNo ?? null,
        tin: values.tin ?? null,
        tinSource: values.tin ? 'MANUAL' : null,
        consumerNo: values.consumerNo ?? null,
        phone: values.phone ?? null,
        vatPayer: input.vatPayer ?? false,
        cityPayer: input.cityPayer ?? false,
        taxStatusSource: payerChecked ? 'MANUAL' : null,
        taxStatusCheckedAt: payerChecked ? sql`now()` : null,
        settlementGroup: input.settlementGroup,
        categoryId: input.categoryId ?? null,
        note: optionalText(input.note) ?? null,
        supplierId: input.supplierId ?? null,
      })
      .returning();
    if (!row) throw new Error('customer insert returned no row');
    await this.audit.record(tx, actor, {
      action: 'CREATE',
      entity: 'customers',
      entityId: row.id,
      after: customerAuditView(row),
    });
    await this.changedHook?.onCustomerChanged(tx, actor, partyFacts(row));
    if (input.address) {
      await this.addresses.addInTx(tx, actor, row.id, input.address, { isDefault: true });
    }
    return row.id;
  }

  update(actor: Actor, id: number, patch: CustomerPatch): Promise<CustomerDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.updateInTx(tx, actor, id, patch);
      return this.get(id, tx);
    });
  }

  async updateInTx(tx: Tx, actor: Actor, id: number, patch: CustomerPatch): Promise<void> {
    const before = await this.lockRow(tx, id);
    if (patch.categoryId && patch.categoryId !== before.categoryId) {
      await this.categories.assertActive(tx, patch.categoryId);
    }
    const kind = patch.kind ?? before.kind;
    const values = this.validated(kind, {
      regNo: patch.regNo === undefined ? before.regNo : patch.regNo,
      tin: patch.tin === undefined ? before.tin : patch.tin,
      consumerNo: patch.consumerNo === undefined ? before.consumerNo : patch.consumerNo,
      phone: patch.phone === undefined ? before.phone : patch.phone,
    });
    const code = patch.code ?? before.code;
    if (code !== before.code && (await codeOnOtherSide(tx, 'customers', code))) {
      throw new AppError('PARTNER_CODE_TAKEN', `code ${code} is a supplier's`, { code });
    }
    const name = patch.name === undefined ? before.name : normalizeName(patch.name);
    const keys = searchKeys(name, [code]);
    const payerChanged = patch.vatPayer !== undefined || patch.cityPayer !== undefined;
    const tinChanged = (values.tin ?? null) !== before.tin;
    const [after] = await tx
      .update(customers)
      .set({
        code,
        kind,
        name,
        searchText: keys.strict,
        searchPhonetic: keys.phonetic,
        searchVersion: keys.version,
        regNo: values.regNo ?? null,
        tin: values.tin ?? null,
        ...(tinChanged ? { tinSource: values.tin ? 'MANUAL' : null } : {}),
        consumerNo: values.consumerNo ?? null,
        phone: values.phone ?? null,
        ...(payerChanged
          ? {
              vatPayer: patch.vatPayer ?? before.vatPayer,
              cityPayer: patch.cityPayer ?? before.cityPayer,
              taxStatusSource: 'MANUAL' as const,
              taxStatusCheckedAt: sql`now()`,
            }
          : {}),
        ...(patch.note === undefined ? {} : { note: optionalText(patch.note) ?? null }),
        ...(patch.categoryId === undefined ? {} : { categoryId: patch.categoryId }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        updatedAt: sql`now()`,
      })
      .where(eq(customers.id, id))
      .returning();
    if (!after) throw notFound('customer', id);
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'customers',
      entityId: id,
      before: customerAuditView(before),
      after: customerAuditView(after),
    });
    if (
      after.kind !== before.kind ||
      after.name !== before.name ||
      after.tin !== before.tin ||
      after.regNo !== before.regNo
    ) {
      await this.changedHook?.onCustomerChanged(tx, actor, partyFacts(after));
    }
    // An inactive customer cannot use the app (ADR-0079 #2): its sessions end with the change.
    if (before.status === 'ACTIVE' && after.status !== 'ACTIVE') {
      await this.appAccounts.endSessionsOfCustomerInTx(tx, actor, id, 'CUSTOMER_INACTIVE');
    }
  }

  setCredit(actor: Actor, id: number, input: CreditInput): Promise<CustomerDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.setCreditInTx(tx, actor, id, input);
      return this.get(id, tx);
    });
  }

  /** Credit limit, settlement group and credit hold (partners.credit.manage, ADR-0101 #8). */
  async setCreditInTx(tx: Tx, actor: Actor, id: number, input: CreditInput): Promise<void> {
    const reason = optionalText(input.creditHoldReason) ?? null;
    if (reason !== null && !input.creditHold) {
      throw invalid('creditHoldReason', 'creditHold', 'a reason is kept only while on hold');
    }
    const before = await this.lockRow(tx, id);
    const [after] = await tx
      .update(customers)
      .set({
        creditLimit: input.creditLimit,
        settlementGroup: input.settlementGroup,
        creditHold: input.creditHold,
        creditHoldReason: reason,
        updatedAt: sql`now()`,
      })
      .where(eq(customers.id, id))
      .returning();
    if (!after) throw notFound('customer', id);
    const credit = (row: CustomerRow) => ({
      creditLimit: row.creditLimit?.toFixed(2) ?? null,
      settlementGroup: row.settlementGroup,
      creditHold: row.creditHold,
      creditHoldReason: row.creditHoldReason,
    });
    await this.audit.record(tx, actor, {
      action: 'CREDIT',
      entity: 'customers',
      entityId: id,
      before: credit(before),
      after: credit(after),
    });
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<CustomerDetail> {
    const [row] = await executor.select().from(customers).where(eq(customers.id, id));
    if (!row) throw notFound('customer', id);
    // One query at a time: inside a transaction the executor is a single connection.
    const addresses = await this.addresses.ofCustomer(id, executor);
    const contacts = await executor
      .select()
      .from(customerContacts)
      .where(eq(customerContacts.customerId, id))
      .orderBy(asc(customerContacts.id));
    return {
      ...customerAuditView(row),
      tinPending: isTinPending(row),
      addresses,
      contacts,
    };
  }

  async getMany(ids: readonly number[], executor: Db | Tx = this.db): Promise<CustomerSummary[]> {
    if (ids.length === 0) return [];
    const rows = await executor
      .select(this.summaryColumns())
      .from(customers)
      .where(inArray(customers.id, [...ids]));
    return rows.map(toSummary);
  }

  /**
   * The supplier ↔ buyer-card links (ADR-0306) touching these customers or suppliers, so one
   * partner's two cards read as one in a report: 120101 on the buyer card, 310101 on the supplier.
   */
  async partnerLinks(
    customerIds: readonly number[],
    supplierIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<{ customerId: number; supplierId: number }[]> {
    if (customerIds.length === 0 && supplierIds.length === 0) return [];
    const rows = await executor
      .select({ customerId: customers.id, supplierId: customers.supplierId })
      .from(customers)
      .where(
        and(
          isNotNull(customers.supplierId),
          or(
            customerIds.length ? inArray(customers.id, [...customerIds]) : sql`false`,
            supplierIds.length ? inArray(customers.supplierId, [...supplierIds]) : sql`false`,
          ),
        ),
      );
    return rows.flatMap((row) =>
      row.supplierId === null ? [] : [{ customerId: row.customerId, supplierId: row.supplierId }],
    );
  }

  /**
   * The ids of the customers in these groups and in every group below them (a report filter,
   * ADR-0133; several groups and their sub-groups since ADR-0379).
   */
  async idsInCategories(
    categoryIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<number[]> {
    if (categoryIds.length === 0) return [];
    const rows = await executor
      .select({ id: customers.id })
      .from(customers)
      .where(sql`${customers.categoryId} IN (${categoryTreeSql(categoryIds)})`);
    return rows.map((row) => row.id);
  }

  async list(
    ctx: AuthContext,
    query: CustomerQuery,
  ): Promise<{ data: CustomerSummary[]; nextCursor: string | null }> {
    const page = await this.pageRows(ctx, query);
    return { data: page.data.map(toSummary), nextCursor: page.nextCursor };
  }

  /**
   * The customer list screen's rows (ADR-0037): every field of the customer, the point of its
   * default address and its first contact, read with one statement each for the whole page.
   */
  async listItems(
    ctx: AuthContext,
    query: CustomerQuery,
    within: readonly number[] | null = null,
  ): Promise<{ data: CustomerListItem[]; nextCursor: string | null }> {
    if (within?.length === 0) return { data: [], nextCursor: null };
    const page = await this.pageRows(ctx, query, within);
    const ids = page.data.map((row) => row.id);
    if (ids.length === 0) return { data: [], nextCursor: page.nextCursor };
    const points = await this.db
      .select({
        customerId: customerAddresses.customerId,
        lat: customerAddresses.lat,
        lng: customerAddresses.lng,
      })
      .from(customerAddresses)
      .where(
        and(
          inArray(customerAddresses.customerId, ids),
          eq(customerAddresses.isDefault, true),
          isNotNull(customerAddresses.lat),
        ),
      );
    const contacts = await this.db
      .selectDistinctOn([customerContacts.customerId], {
        customerId: customerContacts.customerId,
        name: customerContacts.name,
        phone: customerContacts.phone,
      })
      .from(customerContacts)
      .where(inArray(customerContacts.customerId, ids))
      .orderBy(asc(customerContacts.customerId), asc(customerContacts.id));
    const appOf = await this.appAccounts.statusOf(ids);
    const overdueOf = await this.overdueOf(ids);
    const pointOf = new Map(points.map((point) => [point.customerId, point]));
    const contactOf = new Map(contacts.map((contact) => [contact.customerId, contact]));
    return {
      data: page.data.map((row) => {
        const point = pointOf.get(row.id);
        const contact = contactOf.get(row.id);
        return {
          ...toSummary(row),
          consumerNo: row.consumerNo,
          vatPayer: row.vatPayer,
          cityPayer: row.cityPayer,
          taxStatusSource: row.taxStatusSource,
          creditLimit: row.creditLimit,
          settlementGroup: row.settlementGroup,
          creditHoldReason: row.creditHoldReason,
          overdue: overdueOf.get(row.id) ?? null,
          categoryId: row.categoryId,
          categoryName: row.categoryName,
          note: row.note,
          gps: point?.lat && point.lng ? { lat: point.lat, lng: point.lng } : null,
          contact: contact ? { name: contact.name, phone: contact.phone } : null,
          appAccount: appOf.get(row.id) ?? null,
        };
      }),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Every ACTIVE customer the caller may read that has an active address with a GPS point, with
   * that point: the default address's when it has one, otherwise the oldest active address's.
   * By name, then id.
   */
  async located(ctx: AuthContext, executor: Db | Tx = this.db): Promise<LocatedCustomer[]> {
    const rows = await executor
      .selectDistinctOn([customers.id], {
        id: customers.id,
        code: customers.code,
        name: customers.name,
        phone: customers.phone,
        creditHold: customers.creditHold,
        creditHoldReason: customers.creditHoldReason,
        addressId: customerAddresses.id,
        address: customerAddresses.address,
        lat: customerAddresses.lat,
        lng: customerAddresses.lng,
      })
      .from(customers)
      .innerJoin(customerAddresses, eq(customerAddresses.customerId, customers.id))
      .where(
        and(
          this.visibleTo(ctx),
          eq(customers.status, 'ACTIVE'),
          isNull(customerAddresses.archivedAt),
          isNotNull(customerAddresses.lat),
          isNotNull(customerAddresses.lng),
        ),
      )
      .orderBy(asc(customers.id), desc(customerAddresses.isDefault), asc(customerAddresses.id));
    const overdueOf = await this.overdueOf(rows.map((row) => row.id));
    return rows
      .flatMap((row) =>
        row.lat && row.lng
          ? [
              {
                id: row.id,
                code: row.code,
                name: row.name,
                phone: row.phone,
                creditHold: row.creditHold,
                creditHoldReason: row.creditHoldReason,
                overdue: overdueOf.get(row.id) ?? null,
                addressId: row.addressId,
                address: row.address,
                lat: row.lat,
                lng: row.lng,
              },
            ]
          : [],
      )
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  }

  /** True when the customer exists and the caller may read it (`visibleTo`). */
  async isVisible(ctx: AuthContext, id: number, executor: Db | Tx = this.db): Promise<boolean> {
    const [row] = await executor
      .select({ id: customers.id })
      .from(customers)
      .where(and(this.visibleTo(ctx), eq(customers.id, id)));
    return row !== undefined;
  }

  /** Every customer the caller may read: the universe of a negative condition (ADR-0049 #3). */
  allIds(ctx: AuthContext, executor: Db | Tx = this.db): Promise<number[]> {
    return this.idsOf(ctx, sql`true`, executor);
  }

  /**
   * The customers one segment condition keeps among those the caller may read, ascending
   * (ADR-0049 #3): search, kind, status, credit hold, a company without a TIN, a default address
   * without a GPS point, the day it was registered.
   */
  idsWhere(
    ctx: AuthContext,
    condition: SegmentCondition,
    executor: Db | Tx = this.db,
  ): Promise<number[]> {
    const where = customerCondition(condition);
    return where ? this.idsOf(ctx, where, executor) : Promise.resolve([]);
  }

  private async idsOf(ctx: AuthContext, where: SQL, executor: Db | Tx): Promise<number[]> {
    const rows = await executor
      .select({ id: customers.id })
      .from(customers)
      .where(and(this.visibleTo(ctx), where))
      .orderBy(asc(customers.id));
    return rows.map((row) => row.id);
  }

  /** One keyset page of customers (search rank, name, id) with every column the lists show. */
  private async pageRows(
    ctx: AuthContext,
    query: CustomerQuery,
    within: readonly number[] | null = null,
  ) {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [this.visibleTo(ctx)];
    if (within) filters.push(idIn(customers.id, within));
    if (query.kind) filters.push(eq(customers.kind, query.kind));
    if (query.status) filters.push(eq(customers.status, query.status));
    if (query.creditHold !== undefined) filters.push(eq(customers.creditHold, query.creditHold));
    if (query.settlementGroup) filters.push(eq(customers.settlementGroup, query.settlementGroup));
    // A group with everything below it (ADR-0379): «Мөрөн сум» shows its zones' customers too.
    if (query.categoryId) {
      filters.push(sql`${customers.categoryId} IN (${categoryTreeSql([query.categoryId])})`);
    }
    if (query.tinPending)
      filters.push(sql`${customers.kind} = 'COMPANY' AND ${customers.tin} IS NULL`);
    if (query.gpsMissing) {
      filters.push(sql`NOT EXISTS (SELECT 1 FROM customer_addresses a
        WHERE a.customer_id = customers.id AND a.is_default AND a.lat IS NOT NULL)`);
    }
    // The app accounts live in identity: their customer ids, never a join (ADR-0079 #11).
    if (query.app === 'NONE') {
      const linked = await this.appAccounts.customerIdsWithAccount();
      filters.push(sql`NOT (${idIn(customers.id, linked)})`);
    } else if (query.app) {
      filters.push(idIn(customers.id, await this.appAccounts.customerIdsWithAccount(query.app)));
    }
    const searched = partnerSearch(customers, query.q);
    if (searched) filters.push(searched.match);
    // Without a search every row ranks 0; a bare 0 in ORDER BY would mean "column 0".
    const rank = searched?.rank ?? sql`0`;
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number' && typeof after.rank === 'number') {
      filters.push(
        sql`(${rank}, ${customers.name}, ${customers.id}) > (${after.rank}, (SELECT name FROM ${customers} WHERE id = ${after.id}), ${after.id})`,
      );
    }
    const rows = await this.db
      .select({
        ...this.summaryColumns(),
        consumerNo: customers.consumerNo,
        vatPayer: customers.vatPayer,
        cityPayer: customers.cityPayer,
        taxStatusSource: customers.taxStatusSource,
        creditLimit: customers.creditLimit,
        settlementGroup: customers.settlementGroup,
        creditHoldReason: customers.creditHoldReason,
        categoryId: customers.categoryId,
        categoryName: sql<string | null>`(SELECT c.name FROM customer_categories c
          WHERE c.id = customers.category_id)`,
        note: customers.note,
        rank: sql<number>`${rank}`,
      })
      .from(customers)
      .where(and(...filters))
      .orderBy(...(searched ? [searched.rank] : []), asc(customers.name), asc(customers.id))
      .limit(limit + 1);
    return toPage(rows, limit, (row) => ({ id: row.id, rank: row.rank }));
  }

  /**
   * The ACTIVE customers a phone number belongs to (ADR-0232 #4): the customer's own phone or one
   * of its contacts', compared in the stored E.164 form (`normalizeMnPhone`). By id; a number two
   * stores share answers both, and the caller decides what several mean. Empty for a number that
   * is not a Mongolian mobile number.
   */
  async findByPhone(
    phone: string,
    executor: Db | Tx = this.db,
  ): Promise<{ id: number; name: string }[]> {
    const stored = normalizeMnPhone(phone);
    if (stored === null) return [];
    return executor
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(
        and(
          eq(customers.status, 'ACTIVE'),
          or(
            eq(customers.phone, stored),
            inArray(
              customers.id,
              executor
                .select({ id: customerContacts.customerId })
                .from(customerContacts)
                .where(eq(customerContacts.phone, stored)),
            ),
          ),
        ),
      )
      .orderBy(asc(customers.id))
      .limit(5);
  }

  /** CUSTOMER_INACTIVE (409) for a deactivated customer; NOT_FOUND for an unknown one. */
  async assertActive(tx: Db | Tx, id: number): Promise<void> {
    const [row] = await tx
      .select({ status: customers.status })
      .from(customers)
      .where(eq(customers.id, id));
    if (!row) throw notFound('customer', id);
    if (row.status !== 'ACTIVE') {
      throw new AppError('CUSTOMER_INACTIVE', `customer ${id} is inactive`, { id });
    }
  }

  /**
   * Locks a customer for a credit decision (SPEC §6.2 #3, architecture §5.5) and returns what the
   * decision reads. FOR NO KEY UPDATE serialises credit checks and edits without blocking the
   * foreign-key checks of new orders, addresses or ledger rows that reference the customer.
   */
  async lockForUpdate(tx: Tx, id: number): Promise<LockedCustomer> {
    const [row] = await tx
      .select({
        id: customers.id,
        status: customers.status,
        creditLimit: customers.creditLimit,
        settlementGroup: customers.settlementGroup,
        creditHold: customers.creditHold,
      })
      .from(customers)
      .where(eq(customers.id, id))
      .for('no key update');
    if (!row) throw notFound('customer', id);
    return row;
  }

  /**
   * Every ACTIVE customer as the supermarket's tills may charge it (ADR-0109): who it is, its
   * numbers for the search and its credit terms, by code.
   */
  async activeForTill(executor: Db | Tx = this.db): Promise<TillCustomer[]> {
    return executor
      .select({
        id: customers.id,
        code: customers.code,
        name: customers.name,
        tin: customers.tin,
        regNo: customers.regNo,
        phone: customers.phone,
        creditHold: customers.creditHold,
        creditLimit: customers.creditLimit,
      })
      .from(customers)
      .where(eq(customers.status, 'ACTIVE'))
      .orderBy(asc(customers.code), asc(customers.id));
  }

  /** The credit terms: limit, hold and the settlement group the due dates follow (ADR-0101). */
  async creditTerms(id: number, executor: Db | Tx = this.db): Promise<CreditTerms> {
    const [row] = await executor
      .select({
        creditLimit: customers.creditLimit,
        settlementGroup: customers.settlementGroup,
        creditHold: customers.creditHold,
      })
      .from(customers)
      .where(eq(customers.id, id));
    if (!row) throw notFound('customer', id);
    return row;
  }

  /** Customers by id with every field (an import revert compares what it changed). */
  async findByIds(ids: readonly number[], executor: Db | Tx = this.db) {
    if (ids.length === 0) return [];
    const rows = await executor
      .select()
      .from(customers)
      .where(inArray(customers.id, [...new Set(ids)]));
    return rows.map(customerAuditView);
  }

  /** Customers by code, for the Excel import (week 4): idempotent re-import keyed on the code. */
  /** Active customers whose name is one of these, case folded (the issues import, ADR-0081). */
  async findActiveByNames(names: readonly string[], executor: Db | Tx = this.db) {
    const lowered = [...new Set(names.map((name) => name.trim().toLowerCase()))].filter(Boolean);
    if (lowered.length === 0) return [];
    return executor
      .select({ id: customers.id, code: customers.code, name: customers.name })
      .from(customers)
      .where(
        and(
          eq(customers.status, 'ACTIVE'),
          inArray(sql<string>`lower(${customers.name})`, lowered),
        ),
      );
  }

  /**
   * Every customer by what a check against another system's list compares (ADR-0203): the code,
   * the name, the status, and what a new customer of the same category would take.
   */
  directory(executor: Db | Tx = this.db): Promise<CustomerDirectoryEntry[]> {
    return executor
      .select({
        id: customers.id,
        code: customers.code,
        name: customers.name,
        status: customers.status,
        kind: customers.kind,
        categoryId: customers.categoryId,
        settlementGroup: customers.settlementGroup,
        supplierId: customers.supplierId,
      })
      .from(customers)
      .orderBy(asc(customers.id));
  }

  async findByCodes(codes: readonly string[], executor: Db | Tx = this.db) {
    if (codes.length === 0) return [];
    const rows = await executor
      .select()
      .from(customers)
      .where(inArray(customers.code, [...codes]));
    return rows.map(customerAuditView);
  }

  private async lockRow(tx: Tx, id: number): Promise<CustomerRow> {
    const [row] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, id))
      .for('no key update');
    if (!row) throw notFound('customer', id);
    return row;
  }

  /** Normalised identifiers and the kind-specific rules of @tugeel/shared/taxpayer. */
  private validated(
    kind: CustomerKind,
    input: Pick<CustomerInput, 'regNo' | 'tin' | 'consumerNo' | 'phone'>,
  ): Pick<CustomerInput, 'regNo' | 'tin' | 'consumerNo' | 'phone'> {
    const regNo = optionalText(input.regNo);
    const tin = optionalText(input.tin);
    const consumerNo = optionalText(input.consumerNo);
    const phone = optionalText(input.phone);
    const cleanTin = tin ? cleanTaxNumber(tin) : tin;
    if (cleanTin && !isTinFor(kind, cleanTin)) {
      throw invalid(
        'tin',
        kind === 'COMPANY' ? 'company' : 'individual',
        'TIN length does not fit the kind',
      );
    }
    const cleanConsumer = consumerNo ? cleanTaxNumber(consumerNo) : consumerNo;
    if (cleanConsumer && kind !== 'INDIVIDUAL') {
      throw invalid('consumerNo', 'kind', 'only citizens have a consumer number');
    }
    if (cleanConsumer && !isConsumerNo(cleanConsumer)) {
      throw invalid('consumerNo', 'format', 'a consumer number has 8 digits');
    }
    const cleanPhone = phone ? normalizeMnPhone(phone) : phone;
    if (phone && !cleanPhone) throw invalid('phone', 'format', 'a Mongolian mobile number');
    return {
      regNo: regNo ? normalizeRegNo(regNo) : regNo,
      tin: cleanTin,
      consumerNo: cleanConsumer,
      phone: cleanPhone,
    };
  }

  private summaryColumns() {
    return {
      id: customers.id,
      code: customers.code,
      kind: customers.kind,
      name: customers.name,
      regNo: customers.regNo,
      tin: customers.tin,
      phone: customers.phone,
      status: customers.status,
      creditHold: customers.creditHold,
      address: sql<string | null>`(SELECT a.address FROM customer_addresses a
        WHERE a.customer_id = customers.id AND a.is_default)`,
      hasGps: sql<boolean>`EXISTS (SELECT 1 FROM customer_addresses a
        WHERE a.customer_id = customers.id AND a.is_default AND a.lat IS NOT NULL)`,
    };
  }
}

/** What a customer's Finance Core party follows (CUSTOMER_CHANGED_HOOK). */
function partyFacts(row: CustomerRow): CustomerPartyFacts {
  return { id: row.id, kind: row.kind, name: row.name, tin: row.tin, regNo: row.regNo };
}

function isTinPending(row: { kind: CustomerKind; tin: string | null }): boolean {
  return row.kind === 'COMPANY' && row.tin === null;
}

function toSummary(row: Omit<CustomerSummary, 'tinPending'>): CustomerSummary {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    name: row.name,
    regNo: row.regNo,
    tin: row.tin,
    phone: row.phone,
    status: row.status,
    creditHold: row.creditHold,
    tinPending: isTinPending(row),
    address: row.address,
    hasGps: row.hasGps,
  };
}

/** A company without a TIN (the list's «ТТД дутуу»). */
const TIN_PENDING = sql`${customers.kind} = 'COMPANY' AND ${customers.tin} IS NULL`;
/** The default address has a GPS point. */
const HAS_GPS = sql`EXISTS (SELECT 1 FROM customer_addresses a
  WHERE a.customer_id = customers.id AND a.is_default AND a.lat IS NOT NULL)`;

/** One positive segment condition on customers as SQL; null keeps none (ADR-0049 #3). */
function customerCondition(condition: SegmentCondition): SQL | null {
  const yes = condition.op === 'YES';
  switch (condition.field) {
    case 'search':
      return condition.text ? (partnerSearch(customers, condition.text)?.match ?? null) : null;
    case 'kind':
      return condition.values?.length
        ? sql`${customers.kind} IN (${sql.join(
            condition.values.map((value) => sql`${value}`),
            sql`, `,
          )})`
        : null;
    case 'status':
      return condition.values?.length
        ? sql`${customers.status} IN (${sql.join(
            condition.values.map((value) => sql`${value}`),
            sql`, `,
          )})`
        : null;
    case 'creditHold':
      return eq(customers.creditHold, yes);
    case 'tinPending':
      return yes ? TIN_PENDING : sql`NOT (${TIN_PENDING})`;
    case 'gpsMissing':
      return yes ? sql`NOT ${HAS_GPS}` : HAS_GPS;
    case 'createdAt':
      return onBusinessDays(customers.createdAt, conditionDays(condition, businessDate()));
    default:
      return null;
  }
}
