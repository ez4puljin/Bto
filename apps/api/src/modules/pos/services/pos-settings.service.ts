import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { POS_LIMITS, SALE_REVIEW_DAILY, SALE_REVIEW_HIGH_FROM } from '@tugeel/shared/pos';
import { sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { GlAccountsService, MoneyAccountsService } from '../../finance';
import { AuditService, type AuthContext, OrgService } from '../../identity';
import { CustomersService } from '../../partners';
import { posSettings } from '../schema';

export interface PosSettings {
  storeWarehouseId: number | null;
  storeWarehouseName: string | null;
  handoverMoneyAccountId: number | null;
  handoverMoneyAccountName: string | null;
  /** ADR-0300: the customer the till's cash and card takings stand on (120104 / 120105). */
  tillPartyCustomerId: number | null;
  tillPartyCustomerCode: string | null;
  tillPartyCustomerName: string | null;
  /** ADR-0339: the account handed-in cash is received against; null = the POS_CASH role's. */
  handinGlAccountId: number | null;
  handinGlAccountCode: string | null;
  handinGlAccountName: string | null;
  returnWindowDays: number;
  snapshotIntervalSec: number;
  supervisorRequired: boolean;
  receiptTitle: string | null;
  receiptFooter: string | null;
  ebarimtDistrictCode: string | null;
  ebarimtClassificationCode: string | null;
  /** ADR-0343 (owner 2026-12-14): «Касс камер хяналт»'s boundary and daily quota. */
  saleReviewHighFrom: Decimal;
  saleReviewHighDaily: number;
  saleReviewLowDaily: number;
  updatedAt: Date | null;
}

export interface PosSettingsPatch {
  storeWarehouseId?: number | null;
  handoverMoneyAccountId?: number | null;
  tillPartyCustomerId?: number | null;
  handinGlAccountId?: number | null;
  returnWindowDays?: number;
  snapshotIntervalSec?: number;
  supervisorRequired?: boolean;
  receiptTitle?: string | null;
  receiptFooter?: string | null;
  ebarimtDistrictCode?: string | null;
  ebarimtClassificationCode?: string | null;
  saleReviewHighFrom?: Decimal;
  saleReviewHighDaily?: number;
  saleReviewLowDaily?: number;
}

const DEFAULTS = {
  storeWarehouseId: null,
  handoverMoneyAccountId: null,
  tillPartyCustomerId: null,
  handinGlAccountId: null,
  returnWindowDays: POS_LIMITS.defaultReturnWindowDays,
  snapshotIntervalSec: POS_LIMITS.defaultSnapshotIntervalSec,
  supervisorRequired: true,
  receiptTitle: null,
  receiptFooter: null,
  ebarimtDistrictCode: null,
  ebarimtClassificationCode: null,
  saleReviewHighFrom: new Decimal(SALE_REVIEW_HIGH_FROM),
  saleReviewHighDaily: SALE_REVIEW_DAILY.HIGH,
  saleReviewLowDaily: SALE_REVIEW_DAILY.LOW,
} as const;

/** The store's settings (ADR-0063 #2): one row, the shared defaults until the admin saves it. */
@Injectable()
export class PosSettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly moneyAccounts: MoneyAccountsService,
    private readonly customers: CustomersService,
    private readonly glAccounts: GlAccountsService,
  ) {}

  async get(executor: Db | Tx = this.db): Promise<PosSettings> {
    const [row] = await executor.select().from(posSettings);
    const values = row ?? { ...DEFAULTS, updatedAt: null };
    const warehouse =
      values.storeWarehouseId === null
        ? null
        : await this.org.getWarehouse(values.storeWarehouseId, executor);
    const account =
      values.handoverMoneyAccountId === null
        ? null
        : await this.moneyAccounts.get(values.handoverMoneyAccountId, executor);
    const party =
      values.tillPartyCustomerId === null
        ? undefined
        : (await this.customers.getMany([values.tillPartyCustomerId], executor))[0];
    const handinAccount =
      values.handinGlAccountId === null
        ? null
        : await this.glAccounts.get(values.handinGlAccountId, executor).catch(() => null);
    return {
      storeWarehouseId: values.storeWarehouseId,
      storeWarehouseName: warehouse?.name ?? null,
      handoverMoneyAccountId: values.handoverMoneyAccountId,
      handoverMoneyAccountName: account?.name ?? null,
      tillPartyCustomerId: values.tillPartyCustomerId,
      tillPartyCustomerCode: party?.code ?? null,
      tillPartyCustomerName: party?.name ?? null,
      handinGlAccountId: values.handinGlAccountId,
      handinGlAccountCode: handinAccount?.code ?? null,
      handinGlAccountName: handinAccount?.name ?? null,
      returnWindowDays: values.returnWindowDays,
      snapshotIntervalSec: values.snapshotIntervalSec,
      supervisorRequired: values.supervisorRequired,
      receiptTitle: values.receiptTitle,
      receiptFooter: values.receiptFooter,
      ebarimtDistrictCode: values.ebarimtDistrictCode,
      ebarimtClassificationCode: values.ebarimtClassificationCode,
      saleReviewHighFrom: values.saleReviewHighFrom,
      saleReviewHighDaily: values.saleReviewHighDaily,
      saleReviewLowDaily: values.saleReviewLowDaily,
      updatedAt: values.updatedAt,
    };
  }

  async update(ctx: AuthContext, patch: PosSettingsPatch): Promise<PosSettings> {
    await inTransaction(this.db, async (tx) => {
      const before = await this.get(tx);
      const next = {
        storeWarehouseId:
          patch.storeWarehouseId === undefined ? before.storeWarehouseId : patch.storeWarehouseId,
        handoverMoneyAccountId:
          patch.handoverMoneyAccountId === undefined
            ? before.handoverMoneyAccountId
            : patch.handoverMoneyAccountId,
        tillPartyCustomerId:
          patch.tillPartyCustomerId === undefined
            ? before.tillPartyCustomerId
            : patch.tillPartyCustomerId,
        handinGlAccountId:
          patch.handinGlAccountId === undefined
            ? before.handinGlAccountId
            : patch.handinGlAccountId,
        returnWindowDays: patch.returnWindowDays ?? before.returnWindowDays,
        snapshotIntervalSec: patch.snapshotIntervalSec ?? before.snapshotIntervalSec,
        supervisorRequired: patch.supervisorRequired ?? before.supervisorRequired,
        receiptTitle: keep(patch.receiptTitle, before.receiptTitle),
        receiptFooter: keep(patch.receiptFooter, before.receiptFooter),
        ebarimtDistrictCode: keep(patch.ebarimtDistrictCode, before.ebarimtDistrictCode),
        ebarimtClassificationCode: keep(
          patch.ebarimtClassificationCode,
          before.ebarimtClassificationCode,
        ),
        saleReviewHighFrom: patch.saleReviewHighFrom ?? before.saleReviewHighFrom,
        saleReviewHighDaily: patch.saleReviewHighDaily ?? before.saleReviewHighDaily,
        saleReviewLowDaily: patch.saleReviewLowDaily ?? before.saleReviewLowDaily,
      };
      if (next.saleReviewHighFrom.lte(0) || !next.saleReviewHighFrom.isInteger()) {
        throw invalid('saleReviewHighFrom', 'whole', 'a whole amount above zero');
      }
      if (next.storeWarehouseId !== null) {
        const warehouse = await this.org.getWarehouse(next.storeWarehouseId, tx);
        if (warehouse.kind !== 'STORE') {
          throw new AppError('WAREHOUSE_KIND_NOT_ALLOWED', 'the tills sell from a STORE', {
            kind: warehouse.kind,
          });
        }
      }
      if (next.handoverMoneyAccountId !== null) {
        const account = await this.moneyAccounts.get(next.handoverMoneyAccountId, tx);
        if (account.kind !== 'CASH' || account.status !== 'ACTIVE') {
          throw invalid('handoverMoneyAccountId', 'cash', 'an active cash box');
        }
      }
      if (
        next.tillPartyCustomerId !== null &&
        (await this.customers.getMany([next.tillPartyCustomerId], tx)).length === 0
      ) {
        throw invalid('tillPartyCustomerId', 'exists', 'an existing customer');
      }
      if (next.handinGlAccountId !== null && next.handinGlAccountId !== before.handinGlAccountId) {
        await this.glAccounts.activeByIds([next.handinGlAccountId], () => 'handinGlAccountId', tx);
      }
      await tx
        .insert(posSettings)
        .values({ id: 1, ...next, updatedBy: ctx.userId, updatedAt: sql`now()` })
        .onConflictDoUpdate({
          target: posSettings.id,
          set: { ...next, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_settings',
        entityId: 1,
        before: {
          storeWarehouseId: before.storeWarehouseId,
          handoverMoneyAccountId: before.handoverMoneyAccountId,
          tillPartyCustomerId: before.tillPartyCustomerId,
          handinGlAccountId: before.handinGlAccountId,
          returnWindowDays: before.returnWindowDays,
          snapshotIntervalSec: before.snapshotIntervalSec,
          supervisorRequired: before.supervisorRequired,
          receiptTitle: before.receiptTitle,
          receiptFooter: before.receiptFooter,
          ebarimtDistrictCode: before.ebarimtDistrictCode,
          ebarimtClassificationCode: before.ebarimtClassificationCode,
          saleReviewHighFrom: before.saleReviewHighFrom.toFixed(2),
          saleReviewHighDaily: before.saleReviewHighDaily,
          saleReviewLowDaily: before.saleReviewLowDaily,
        },
        after: { ...next, saleReviewHighFrom: next.saleReviewHighFrom.toFixed(2) },
      });
    });
    return this.get();
  }
}

/** A patched text: unchanged when absent, cleared when blank. */
function keep(value: string | null | undefined, before: string | null): string | null {
  if (value === undefined) return before;
  return value === null || value.trim() === '' ? null : value.trim();
}
