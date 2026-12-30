import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import type { AuthContext } from '../../identity';
import { ReceiptsService, type ReceiptBookFacts } from '../../inventory';
import type { ContractConfirmationDto, ContractPreviewDto } from '../dto/supplier-terms.dto';
import { SupplierBillsService } from './supplier-bills.service';
import { calculateTerms, SupplierTermsService } from './supplier-terms.service';

@Injectable()
export class SupplierBackfillService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly terms: SupplierTermsService,
    private readonly receipts: ReceiptsService,
    private readonly bills: SupplierBillsService,
  ) {}
  /** Preview is read-only. On acceptance rebuild the same list under locks. No client amounts
   * are used to book the discount, and any stale preview rolls back the entire batch. */
  async run(
    ctx: AuthContext,
    supplierId: number,
    input?: ContractConfirmationDto,
  ): Promise<ContractPreviewDto> {
    return inTransaction(this.db, async (tx) => {
      const rules = await this.terms.forBackfill(ctx, tx, supplierId, !!input);
      if (input && input.revision !== rules.revision) throw new AppError('CONFLICT');
      const ids = await this.receipts.priorBillIds(tx, supplierId, rules.start, rules.end, !!input);
      const recorded = await this.terms.amounts(ids, tx);
      const rows: { facts: ReceiptBookFacts; discount: string }[] = [];
      let total = new Decimal(0);
      const digest = createHash('sha256').update(
        JSON.stringify([supplierId, ctx.userId, rules.revision]),
      );
      for (const id of ids) {
        if (recorded.has(id)) continue;
        const facts = await this.receipts.bookFacts(id, tx);
        if (facts.supplierId !== supplierId || facts.counterAccountCode === '313011')
          throw new AppError('CONFLICT');
        const saving = calculateTerms(rules, facts);
        if (!saving.discount.gt(0)) continue;
        total = total.plus(saving.discount);
        const discount = saving.discount.toFixed(2);
        rows.push({ facts, discount });
        digest.update(
          JSON.stringify([
            id,
            facts.version,
            facts.date,
            facts.bookDate,
            facts.number,
            facts.counterAccountCode,
            facts.totals.payable,
            discount,
            saving.vat,
            saving.vatBase,
          ]),
        );
      }
      const token = digest.digest('hex');
      if (input) {
        if (!rows.length || token !== input.token) throw new AppError('CONFLICT');
        for (const { facts, discount } of rows)
          await this.bills.backfillInTx(tx, ctx, facts, rules.revision, discount);
      }
      return {
        token,
        revision: rules.revision,
        total: total.toFixed(2),
        bills: rows.map(({ facts, discount }) => ({
          date: facts.date,
          number: facts.number,
          gross: facts.totals.payable.toFixed(2),
          discount,
          net: facts.totals.payable.minus(discount).toFixed(2),
        })),
      };
    });
  }
}
