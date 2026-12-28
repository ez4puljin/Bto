import { Module } from '@nestjs/common';
import { SalesDocumentTemplatesController } from './controllers/sales-document-templates.controller';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { InventoryModule } from '../inventory';
import { PartnersModule } from '../partners';
import { PricingModule } from '../pricing';
import { SalesBoardsController } from './controllers/sales-boards.controller';
import { SalesOrdersController } from './controllers/sales-orders.controller';
import { SalesPicksController } from './controllers/sales-picks.controller';
import { SalesVoiceController } from './controllers/sales-voice.controller';
import { VoicePickFlowService } from './services/voice-pick-flow.service';
import { SalesBatchesController } from './controllers/sales-batches.controller';
import { SalesBatchesService } from './services/sales-batches.service';
import { SalesLoadingController } from './controllers/sales-loading.controller';
import { RepVisitsController, SalesRepVisitsController } from './controllers/rep-visits.controller';
import { RepVisitsService } from './services/rep-visits.service';
import { SalesLoadingService } from './services/sales-loading.service';
import {
  SalesPipelinesController,
  SalesStagesController,
} from './controllers/sales-pipelines.controller';
import { SalesRepController } from './controllers/sales-rep.controller';
import { SalesSettingsController } from './controllers/sales-settings.controller';
import { SalesAccessService } from './services/sales-access.service';
import { SalesBoardOverviewService } from './services/sales-board-overview.service';
import { SalesBoardsService } from './services/sales-boards.service';
import { SalesOrderExportService } from './services/sales-order-export.service';
import { SalesReprintService } from './services/sales-reprint.service';
import { SalesOrderQueryService } from './services/sales-order-query.service';
import { SalesEbarimtBuyerFlowService } from './services/sales-ebarimt-buyer-flow.service';
import { SalesOrdersService } from './services/sales-orders.service';
import { SalesCardAdvanceService } from './services/sales-card-advance.service';
import { TransferPapersService } from './services/transfer-papers.service';
import { SalesPicksService } from './services/sales-picks.service';
import { SalesDocumentTemplatesService } from './services/sales-document-templates.service';
import { SalesPipelinesService } from './services/sales-pipelines.service';
import { SalesRepOfflineService } from './services/sales-rep-offline.service';
import { SalesRepOrdersService } from './services/sales-rep-orders.service';
import { SalesRepShopService } from './services/sales-rep-shop.service';
import { StaffAppAssortmentsController } from './controllers/staff-app-assortments.controller';
import { StaffAppAssortmentsService } from './services/staff-app-assortments.service';
import { CustomerOrdersService } from './services/customer-orders.service';
import { SalesSettingsService } from './services/sales-settings.service';
import { AppSettingsService } from './services/app-settings.service';
import { AppSettingsController } from './controllers/app-settings.controller';
import { SalesRepLiveStockController } from './controllers/live-stock.controller';
import { LiveStockHub } from './services/live-stock.hub';
import { SalesTransferCorrectionsController } from './controllers/sales-transfer-corrections.controller';
import { SalesTransferCorrectionsService } from './services/sales-transfer-corrections.service';
import { SalesTransferChecksController } from './controllers/sales-transfer-checks.controller';
import { SalesTransferBoardService } from './services/sales-transfer-board.service';
import { SalesTransferChecksService } from './services/sales-transfer-checks.service';

/**
 * Sales (docs/modules/sales.md, ADR-0055, ADR-0056, ADR-0057): customer orders on boards,
 * pipelines and stages. Finance binds the credit checker and the sale sink (ADR-0060 #1,
 * `hooks.ts`); without it every order passes and a sale ends DELIVERED.
 */
@Module({
  imports: [IdentityModule, CatalogModule, PartnersModule, InventoryModule, PricingModule],
  providers: [
    SalesAccessService,
    SalesBoardOverviewService,
    SalesBoardsService,
    SalesDocumentTemplatesService,
    SalesPipelinesService,
    SalesSettingsService,
    AppSettingsService,
    StaffAppAssortmentsService,
    SalesOrderQueryService,
    SalesOrderExportService,
    SalesReprintService,
    SalesOrdersService,
    SalesCardAdvanceService,
    TransferPapersService,
    SalesPicksService,
    SalesBatchesService,
    SalesTransferBoardService,
    SalesLoadingService,
    SalesTransferCorrectionsService,
    SalesTransferChecksService,
    RepVisitsService,
    SalesRepOrdersService,
    SalesRepShopService,
    SalesRepOfflineService,
    CustomerOrdersService,
  ],
  exports: [
    SalesAccessService,
    SalesBoardOverviewService,
    SalesBoardsService,
    SalesDocumentTemplatesService,
    SalesPipelinesService,
    SalesSettingsService,
    AppSettingsService,
    StaffAppAssortmentsService,
    SalesOrderQueryService,
    SalesOrderExportService,
    SalesReprintService,
    SalesOrdersService,
    SalesCardAdvanceService,
    SalesPicksService,
    SalesBatchesService,
    SalesTransferBoardService,
    SalesLoadingService,
    SalesTransferCorrectionsService,
    SalesTransferChecksService,
    RepVisitsService,
    SalesRepOrdersService,
    SalesRepShopService,
    SalesRepOfflineService,
    CustomerOrdersService,
  ],
})
export class SalesModule {}

/**
 * The apps' live stock hub (ADR-0173 #4), api only: one LISTEN connection per api process. The
 * HTTP modules of sales and customer import it, so the worker, the edge and the CLIs never hold it.
 */
@Module({
  imports: [SalesModule],
  providers: [LiveStockHub],
  exports: [LiveStockHub],
})
export class SalesLiveModule {}

/** The HTTP side of sales (api only). */
@Module({
  imports: [SalesModule, SalesLiveModule],
  controllers: [
    SalesOrdersController,
    SalesBoardsController,
    SalesPipelinesController,
    SalesDocumentTemplatesController,
    SalesStagesController,
    SalesSettingsController,
    AppSettingsController,
    StaffAppAssortmentsController,
    SalesRepController,
    SalesRepLiveStockController,
    SalesPicksController,
    SalesTransferCorrectionsController,
    SalesTransferChecksController,
    SalesBatchesController,
    SalesLoadingController,
    SalesRepVisitsController,
    RepVisitsController,
    SalesVoiceController,
  ],
  // ADR-0302: the board's VAT-receipt buyer, looked up between transactions (api only); ADR-0380:
  // voice picking's recogniser and model, called with no transaction open.
  providers: [SalesEbarimtBuyerFlowService, VoicePickFlowService],
})
export class SalesHttpModule {}
