import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { receiptLineVat } from '@tugeel/shared/inventory';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { CatalogService, CategoriesService } from '../../catalog';
import { type AuthContext, StaffAccountsService } from '../../identity';
import type { ReceiptBookFacts } from '../../inventory';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import type { ContractPanelDto, SupplierTermsDto } from '../dto/supplier-terms.dto';
import { calculations, terms } from './contract-tables';

const zero = new Decimal(0);
type Saving = { discount: Decimal; vat: Decimal; vatBase: Decimal };
const none: Saving = { discount: zero, vat: zero, vatBase: zero };

/** Inclusive amount, the VAT it takes out and the reduction of the taxable base.
 * Round per receipt line just like a manual purchase discount. */
export function calculateTerms(
  rules: SupplierTermsDto,
  facts: ReceiptBookFacts,
  byLine: Record<string, string> = {},
  alreadyEligible = false,
): Saving {
  if (
    facts.manualDiscount ||
    !rules.enabled ||
    (!alreadyEligible && (facts.date < rules.start || (rules.end && facts.date > rules.end)))
  )
    return none;
  const products = new Map(rules.products.map((item) => [item.productId, item]));
  let discount = zero,
    vat = zero,
    vatBase = zero;
  for (const line of facts.purchaseLines) {
    const item = products.get(line.productId);
    const rate = item?.rate || (item?.group ? rules.groups[item.group - 1]?.rate : rules.rate);
    if (rate === undefined) throw new Error('Missing contract group');
    const amount = line.gross.times(rate).div(100).toDecimalPlaces(2);
    if (amount.isZero()) continue;
    byLine[String(line.lineId)] = amount.toFixed(2);
    discount = discount.plus(amount);
    if (line.vatRate.gt(0)) {
      const reduction = receiptLineVat(line.gross, line.vatRate).minus(
        receiptLineVat(line.gross.minus(amount), line.vatRate),
      );
      vat = vat.plus(reduction);
      vatBase = vatBase.plus(amount.minus(reduction));
    }
  }
  return { discount, vat, vatBase };
}

@Injectable()
export class SupplierTermsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly accounts: StaffAccountsService,
    private readonly suppliers: SuppliersService,
    private readonly links: ProductSuppliersService,
    private readonly catalog: CatalogService,
    private readonly categories: CategoriesService,
  ) {}
  private async authorize(ctx: AuthContext, supplierId: number, executor: Db | Tx) {
    if (!(await this.accounts.isAdmin(executor, ctx))) throw new AppError('FORBIDDEN');
    await this.suppliers.get(supplierId, executor);
  }
  private async lockRules(tx: Tx, supplierId: number) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('supplier_private.terms'), ${supplierId}::int)`,
    );
  }
  async forBackfill(ctx: AuthContext, tx: Tx, supplierId: number, confirm: boolean) {
    await this.authorize(ctx, supplierId, tx);
    if (confirm) await this.lockRules(tx, supplierId);
    const [current] = await tx
      .select()
      .from(terms)
      .where(eq(terms.supplierId, supplierId))
      .orderBy(desc(terms.revision))
      .limit(1);
    if (!current?.rules.enabled) throw new AppError('CONFLICT');
    return current.rules;
  }
  /** A recorded zero also freezes the original agreement. Never expose the rate. */
  async amounts(ids: readonly number[], executor: Db | Tx = this.db) {
    if (!ids.length) return new Map<number, Decimal>();
    const rows = await executor
      .selectDistinctOn([calculations.receiptId], {
        id: calculations.receiptId,
        amount: calculations.discount,
      })
      .from(calculations)
      .where(inArray(calculations.receiptId, [...new Set(ids)]))
      .orderBy(calculations.receiptId, desc(calculations.version));
    return new Map(rows.map((row) => [row.id, new Decimal(row.amount)]));
  }
  async panel(ctx: AuthContext, supplierId: number): Promise<ContractPanelDto> {
    await this.authorize(ctx, supplierId, this.db);
    const pairs = await this.links.pairs(supplierId);
    const categories = new Map((await this.categories.list()).map((c) => [c.id, c.name]));
    const products = await this.catalog.getMany(pairs.map((p) => p.productId));
    const history = await this.db
      .select()
      .from(terms)
      .where(eq(terms.supplierId, supplierId))
      .orderBy(desc(terms.revision));
    const bills = await this.db
      .selectDistinctOn([calculations.receiptId])
      .from(calculations)
      .where(eq(calculations.supplierId, supplierId))
      .orderBy(calculations.receiptId, desc(calculations.version));
    return {
      items: products.map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        category: categories.get(p.categoryId) ?? '',
      })),
      history: history.map(({ savedAt, savedBy, rules }) => ({
        savedAt: savedAt.toISOString(),
        savedBy,
        rules,
      })),
      bills: bills
        .sort((a, b) => b.date.localeCompare(a.date) || b.receiptId - a.receiptId)
        .map(({ number, date, version, revision, gross, discount, manual }) => ({
          number,
          date,
          version,
          revision,
          gross,
          discount,
          net: new Decimal(gross).minus(discount).toFixed(2),
          manual,
        })),
    };
  }
  async save(
    ctx: AuthContext,
    supplierId: number,
    input: SupplierTermsDto,
  ): Promise<SupplierTermsDto> {
    return inTransaction(this.db, async (tx) => {
      await this.authorize(ctx, supplierId, tx);
      await this.lockRules(tx, supplierId);
      const linked = new Set((await this.links.pairs(supplierId, tx)).map((row) => row.productId));
      const groups = input.groups.map((row) => ({ ...row, name: row.name.trim() }));
      if (input.end && input.end < input.start) throw invalid('end', 'date', 'End before start');
      if (new Set(groups.map((row) => row.name.toLowerCase())).size !== groups.length)
        throw invalid('groups', 'unique', 'Repeated group');
      for (const p of input.products) {
        if (!linked.delete(p.productId) || p.group > groups.length)
          throw invalid('products', 'link', 'Invalid or repeated assignment');
      }
      const [current] = await tx
        .select({ revision: terms.revision })
        .from(terms)
        .where(eq(terms.supplierId, supplierId))
        .orderBy(desc(terms.revision))
        .limit(1);
      if (input.revision !== (current?.revision ?? 0)) throw new AppError('CONFLICT');
      const rules = { ...input, groups, revision: input.revision + 1 };
      const [created] = await tx
        .insert(terms)
        .values({ supplierId, revision: rules.revision, rules, savedBy: ctx.userId })
        .onConflictDoNothing()
        .returning({ revision: terms.revision });
      if (!created) throw new AppError('CONFLICT');
      return rules;
    });
  }
  /** Store only when a contract was in effect at first costing. A later correction
   * must use the original revision even if the supplier's settings changed. A receipt that became
   * another supplier's (ADR-0430) leaves the first one's agreement and takes the other's as at a
   * first costing; the difference is returned. */
  async apply(tx: Tx, facts: ReceiptBookFacts, backfillRevision?: number): Promise<Saving> {
    // A stock-count variance received through the same form is not a supplier bill.
    if (facts.counterAccountCode === '313011') return none;
    const { supplierId, receiptId, number, date, version } = facts;
    const [recorded] = await tx
      .select()
      .from(calculations)
      .where(eq(calculations.receiptId, receiptId))
      .orderBy(desc(calculations.version))
      .limit(1);
    const anew = facts.supplierChanged === true;
    if (anew && recorded) await this.remove(tx, receiptId);
    const last = anew ? undefined : recorded;
    const left: Saving =
      anew && recorded
        ? {
            discount: new Decimal(recorded.discount).negated(),
            vat: new Decimal(recorded.vat).negated(),
            vatBase: new Decimal(recorded.vatBase).negated(),
          }
        : none;
    if (
      last &&
      (supplierId !== last.supplierId || last.version > version || last.version < version - 1)
    )
      throw new AppError('CONFLICT');
    if (backfillRevision !== undefined && last) throw new AppError('CONFLICT');
    if (last?.version === version) {
      if (facts.previous) throw new AppError('CONFLICT');
      return {
        discount: new Decimal(last.discount),
        vat: new Decimal(last.vat),
        vatBase: new Decimal(last.vatBase),
      };
    }
    if (!last && backfillRevision === undefined && !anew && !(facts.firstCosting && version === 1))
      return none;
    const [contract] = await tx
      .select()
      .from(terms)
      .where(
        and(eq(terms.supplierId, supplierId), last ? eq(terms.revision, last.revision) : undefined),
      )
      .orderBy(desc(terms.revision))
      .limit(1);
    if (!contract) {
      if (last) throw new Error('Missing contract revision');
      return left;
    }
    const { rules, revision } = contract;
    if (!last && (!rules.enabled || date < rules.start || (rules.end && date > rules.end)))
      return left;
    if (backfillRevision !== undefined && revision !== backfillRevision)
      throw new AppError('CONFLICT');
    const byLine: Record<string, string> = {};
    // A date correction moves the document without renegotiating its terms (ADR-0419).
    const current = calculateTerms(rules, facts, byLine, !!last);
    await tx.insert(calculations).values({
      supplierId,
      receiptId,
      number,
      date,
      version,
      revision,
      manual: facts.manualDiscount,
      byLine,
      gross: facts.totals.payable.toFixed(2),
      discount: current.discount.toFixed(2),
      vat: current.vat.toFixed(2),
      vatBase: current.vatBase.toFixed(2),
    });
    return {
      discount: current.discount.minus(last?.discount ?? 0).plus(left.discount),
      vat: current.vat.minus(last?.vat ?? 0).plus(left.vat),
      vatBase: current.vatBase.minus(last?.vatBase ?? 0).plus(left.vatBase),
    };
  }
  async redate(tx: Tx, receiptId: number, date: string) {
    await tx.update(calculations).set({ date }).where(eq(calculations.receiptId, receiptId));
  }

  async remove(tx: Tx, receiptId: number) {
    await tx.delete(calculations).where(eq(calculations.receiptId, receiptId));
  }
}
