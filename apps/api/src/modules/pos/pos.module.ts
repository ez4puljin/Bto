import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { CatalogModule } from '../catalog';
import { EbarimtModule } from '../ebarimt';
import { FinanceModule, LEDGER_TILLS, VOUCHER_MEMO_LABELS } from '../finance';
import { HrModule } from '../hr';
import { IdentityModule } from '../identity';
import { InventoryModule } from '../inventory';
import { PartnersModule } from '../partners';
import { PricingModule } from '../pricing';
import { DELIVERED_GOODS_USE, SalesModule } from '../sales';
import {
  PosCashiersController,
  PosEdgeLinkController,
  PosEdgeNodesController,
  PosPaymentTypesController,
  PosQuickButtonsController,
  PosReceiptTemplatesController,
  PosSettingsController,
  PosTillsController,
} from './controllers/pos-admin.controller';
import { PosHandinLabelsService } from './services/pos-handin-labels.service';
import { PosLedgerTillsService } from './services/pos-ledger-tills.service';
import { PosConversionsController } from './controllers/pos-conversions.controller';
import { PosOfficeReturnsController } from './controllers/pos-office-returns.controller';
import { PosStockOutsController } from './controllers/pos-stock-outs.controller';
import { PosDevController } from './controllers/pos-dev.controller';
import { PosHandinsController } from './controllers/pos-handins.controller';
import {
  PosLoyaltyMembersController,
  PosLoyaltyTiersController,
  PosSaleLoyaltyController,
} from './controllers/pos-loyalty.controller';
import {
  PosApprovalCodesController,
  PosAttentionController,
  PosDayCountsController,
  PosRejectionsController,
  PosSalesController,
  PosShiftsController,
  PosShortfallsController,
  PosVoidReviewsController,
  PosVoidsController,
} from './controllers/pos-records.controller';
import { PosSyncController } from './controllers/pos-sync.controller';
import {
  PosQpayCallbackController,
  PosQpaySyncController,
} from './controllers/pos-qpay.controller';
import {
  PosSaleVouchersController,
  PosVoucherBatchesController,
} from './controllers/pos-vouchers.controller';
import { EdgeTokenGuard } from './guards/edge-token.guard';
import { PinHasher } from './pin-hasher';
import { PosAcceptService } from './services/pos-accept.service';
import { PosApprovalCodesService } from './services/pos-approval-codes.service';
import { PosCashiersService } from './services/pos-cashiers.service';
import { PosConversionsService } from './services/pos-conversions.service';
import { PosSaleDeletionsService } from './services/pos-sale-deletions.service';
import { PosReturnReceiptsService } from './services/pos-return-receipts.service';
import { PosOfficeReturnsService } from './services/pos-office-returns.service';
import { PosOverstockService } from './services/pos-overstock.service';
import { PosStockDecisionsService } from './services/pos-stock-decisions.service';
import { PosStockOutsService } from './services/pos-stock-outs.service';
import { PosCustomersService } from './services/pos-customers.service';
import { PosDayCountsService } from './services/pos-day-counts.service';
import { PosHallOrdersService } from './services/pos-hall-orders.service';
import { PosHandinsService } from './services/pos-handins.service';
import { HallMinJob } from './jobs/hall-min.job';
import { PosPaymentTypesService } from './services/pos-payment-types.service';
import { PosQpayFlowService } from './services/pos-qpay-flow.service';
import { PosQpayService } from './services/pos-qpay.service';
import { PosDevService } from './services/pos-dev.service';
import { PosEdgeNodesService } from './services/pos-edge-nodes.service';
import { PosLoyaltyService } from './services/pos-loyalty.service';
import { PosQueryService } from './services/pos-query.service';
import { PosQuickButtonsService } from './services/pos-quick-buttons.service';
import { PosReceiptTemplatesService } from './services/pos-receipt-templates.service';
import { PosReplayService } from './services/pos-replay.service';
import { PosCheckFiguresService } from './services/pos-check-figures.service';
import { PosSalesFiguresService } from './services/pos-sales-figures.service';
import { PosSettingsService } from './services/pos-settings.service';
import { PosShiftsService } from './services/pos-shifts.service';
import { PosSnapshotService } from './services/pos-snapshot.service';
import { PosTillsService } from './services/pos-tills.service';
import { PosVoidsService } from './services/pos-voids.service';
import { PosSaleReviewsService } from './services/pos-sale-reviews.service';
import { PosSaleReviewsController } from './controllers/pos-sale-reviews.controller';
import { PosVouchersService } from './services/pos-vouchers.service';

const SERVICES = [
  PinHasher,
  PosHandinLabelsService,
  PosLedgerTillsService,
  PosSettingsService,
  PosEdgeNodesService,
  PosTillsService,
  PosCashiersService,
  PosShiftsService,
  PosHandinsService,
  PosVoidsService,
  PosSaleReviewsService,
  PosSalesFiguresService,
  PosCheckFiguresService,
  PosApprovalCodesService,
  PosQuickButtonsService,
  PosReceiptTemplatesService,
  PosCustomersService,
  PosVouchersService,
  PosPaymentTypesService,
  PosDayCountsService,
  PosLoyaltyService,
  PosQpayService,
  PosAcceptService,
  PosReplayService,
  PosQueryService,
  PosDevService,
  PosSnapshotService,
  PosConversionsService,
  PosStockOutsService,
  PosOverstockService,
  PosStockDecisionsService,
  PosHallOrdersService,
  PosReturnReceiptsService,
  PosOfficeReturnsService,
  PosSaleDeletionsService,
];

/**
 * The supermarket POS on the centre (docs/modules/pos.md, ADR-0063, ADR-0064): the store's edge
 * replays its documents here; stock goes through inventory, money through finance; a credit sale
 * (ADR-0109) locks its customer through partners and counts the open orders through sales.
 */
@Module({
  imports: [
    IdentityModule,
    HrModule,
    CatalogModule,
    PricingModule,
    InventoryModule,
    FinanceModule,
    PartnersModule,
    SalesModule,
    EbarimtModule,
  ],
  providers: [
    ...SERVICES,
    EdgeTokenGuard,
    // ADR-0314: a posted conversion used its goods; a transfer correction never lowers them.
    { provide: DELIVERED_GOODS_USE, useExisting: PosConversionsService },
    // Owner 2026-12-14: an old till hand-in reads «<hall> - <till> бэлэн мөнгө» in the reports.
    { provide: VOUCHER_MEMO_LABELS, useExisting: PosHandinLabelsService },
    // Owner 2026-12-17: the ledger reports name a till's sale, return or close by its till.
    { provide: LEDGER_TILLS, useExisting: PosLedgerTillsService },
  ],
  exports: [...SERVICES, DELIVERED_GOODS_USE, VOUCHER_MEMO_LABELS, LEDGER_TILLS],
})
export class PosModule {}

/**
 * The HTTP side (api only): the admin routes, the edge's sync routes and the test till; QPay's
 * flow (ADR-0290) lives here, beside the api's QpayIntegrationModule.
 */
@Module({
  imports: [PosModule, EbarimtModule],
  providers: [PosQpayFlowService],
  controllers: [
    PosSettingsController,
    PosEdgeLinkController,
    PosEdgeNodesController,
    PosTillsController,
    PosCashiersController,
    PosShiftsController,
    PosSalesController,
    PosShortfallsController,
    PosRejectionsController,
    PosVoidsController,
    PosVoidReviewsController,
    PosSaleReviewsController,
    PosApprovalCodesController,
    PosQuickButtonsController,
    PosVoucherBatchesController,
    PosSaleVouchersController,
    PosLoyaltyMembersController,
    PosLoyaltyTiersController,
    PosSaleLoyaltyController,
    PosPaymentTypesController,
    PosReceiptTemplatesController,
    PosAttentionController,
    PosDayCountsController,
    PosHandinsController,
    PosSyncController,
    PosQpaySyncController,
    PosQpayCallbackController,
    PosConversionsController,
    PosStockOutsController,
    PosOfficeReturnsController,
    PosDevController,
  ],
})
export class PosHttpModule {}

/** Registers the halls' hourly automatic order once the worker has started (ADR-0330). */
@Injectable()
export class PosJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly hallMin: HallMinJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.hallMin);
  }
}

/**
 * The worker's side (ADR-0330): the halls' automatic orders from their minimums. It reads the
 * hall's settings and orders through sales' own create path.
 */
@Module({
  imports: [IdentityModule, CatalogModule, InventoryModule, SalesModule, JobsWorkerModule],
  providers: [PosHallOrdersService, HallMinJob, PosJobsBootstrap],
})
export class PosWorkerModule {}
