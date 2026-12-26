import { ArchiveController } from './controllers/archive.controller';
import { ArchiveService } from './services/archive.service';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { CatalogModule } from '../catalog';
import { IdentityModule, systemActor, WAREHOUSE_CREATED_HOOK } from '../identity';
import { PartnersModule } from '../partners';
import { InventoryAttentionController } from './controllers/attention.controller';
import { BinsController, ProductLocationsController } from './controllers/bins.controller';
import { IssueLinesController, IssuesController } from './controllers/issues.controller';
import { SupplierReturnsController } from './controllers/supplier-returns.controller';
import {
  AdjustmentLinesController,
  AdjustmentsController,
  BinMovesController,
} from './controllers/moves-adjustments.controller';
import { ProductRegistrationsController } from './controllers/product-registrations.controller';
import { ReceiptNotesController } from './controllers/receipt-notes.controller';
import { ReceiptLinesController, ReceiptsController } from './controllers/receipts.controller';
import { StockController } from './controllers/stock.controller';
import { StoreReceivingBatchesController } from './controllers/store-receiving-batches.controller';
import { StoreReceivingsController } from './controllers/store-receivings.controller';
import { StockCountParticipantsController } from './controllers/stock-count-participants.controller';
import { StockCountsController } from './controllers/stock-counts.controller';
import { StocktakesController } from './controllers/stocktakes.controller';
import { LocationMovesController } from './controllers/location-moves.controller';
import { DoorLocksController, DoorVerifyController } from './controllers/door-locks.controller';
import { DoorLocksService } from './services/door-locks.service';
import { TransferRequestsController } from './controllers/transfer-requests.controller';
import { TransferLinesController, TransfersController } from './controllers/transfers.controller';
import { ReconcileJob } from './jobs/reconcile.job';
import { SnapshotMonthlyJob } from './jobs/snapshot-monthly.job';
import { AdjustmentsService } from './services/adjustments.service';
import { InventoryAttentionService } from './services/attention.service';
import { BinMovesService } from './services/bin-moves.service';
import { BinsService } from './services/bins.service';
import { ProductLocationsService } from './services/product-locations.service';
import { ProductAiFlowService } from './services/product-ai-flow.service';
import { ProductRegistrationService } from './services/product-registration.service';
import { PurchaseBooksService } from './services/purchase-books.service';
import { ReceiptNoteFlowService } from './services/receipt-note-flow.service';
import { ReceiptsService } from './services/receipts.service';
import { ReservationService } from './services/reservation.service';
import { SimilarProductsFlowService } from './services/similar-products-flow.service';
import { SimilarProductsService } from './services/similar-products.service';
import { StockPostingService } from './services/stock-posting.service';
import { GoodsIssuesService } from './services/goods-issues.service';
import { SupplierReturnsService } from './services/supplier-returns.service';
import { IssueExpenseTypesService } from './services/issue-expense-types.service';
import { ReceiptPriceQueryService } from './services/receipt-price-query.service';
import { ReceiptPrintedRepairService } from './services/receipt-printed-repair.service';
import { StockQueryService } from './services/stock-query.service';
import { StockCountParticipantsService } from './services/stock-count-participants.service';
import { StockCountRefreshService } from './services/stock-count-refresh.service';
import { StockCountsReaderService } from './services/stock-counts-reader.service';
import { StockCountsService } from './services/stock-counts.service';
import { StocktakesService } from './services/stocktakes.service';
import { ReceivingFiguresService } from './services/receiving-figures.service';
import { StoreReceivingBatchesService } from './services/store-receiving-batches.service';
import { StoreReceivingHallsService } from './services/store-receiving-halls.service';
import { StoreReceivingsService } from './services/store-receivings.service';
import { SystemBinsService } from './services/system-bins.service';
import { LocationMovesService } from './services/location-moves.service';
import { TransferRequestsService } from './services/transfer-requests.service';
import { TransfersService } from './services/transfers.service';

const CORE_SERVICES = [
  ArchiveService,
  DoorLocksService,
  TransferRequestsService,
  LocationMovesService,
  AdjustmentsService,
  GoodsIssuesService,
  IssueExpenseTypesService,
  InventoryAttentionService,
  BinMovesService,
  BinsService,
  ProductLocationsService,
  ProductRegistrationService,
  PurchaseBooksService,
  ReservationService,
  ReceiptsService,
  ReceiptPriceQueryService,
  ReceiptPrintedRepairService,
  SimilarProductsService,
  StockPostingService,
  StockQueryService,
  StocktakesService,
  StockCountParticipantsService,
  StockCountRefreshService,
  StockCountsReaderService,
  StockCountsService,
  StoreReceivingsService,
  StoreReceivingBatchesService,
  StoreReceivingHallsService,
  ReceivingFiguresService,
  SupplierReturnsService,
  SystemBinsService,
  TransfersService,
];

/**
 * Inventory services every process may use (api, worker jobs, imports). Binding identity's
 * WAREHOUSE_CREATED_HOOK here makes every new warehouse get its system bins in its creating
 * transaction (identity resolves the hook with ModuleRef, strict: false).
 */
@Module({
  imports: [IdentityModule, CatalogModule, PartnersModule],
  providers: [
    ...CORE_SERVICES,
    { provide: WAREHOUSE_CREATED_HOOK, useExisting: SystemBinsService },
  ],
  exports: CORE_SERVICES,
})
export class InventoryModule {}

/**
 * Creates the system bins of warehouses made before inventory existed and the default expense types
 * of goods issues (ADR-0081), before requests arrive, and books the FIFO changeover once (ADR-0268).
 */
@Injectable()
export class InventoryBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger('Inventory');

  constructor(
    private readonly systemBins: SystemBinsService,
    private readonly expenseTypes: IssueExpenseTypesService,
    private readonly posting: StockPostingService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.systemBins.backfill();
    await this.expenseTypes.ensureDefaults();
    // A refusal of the books never stops the api: the rows wait for the next start.
    try {
      if (await this.posting.bookFifoChangeover(systemActor('inventory:fifo-changeover'))) {
        this.logger.log('FIFO changeover booked');
      }
    } catch (error) {
      this.logger.error({ err: error }, 'FIFO changeover not booked');
    }
  }
}

/**
 * The HTTP side of inventory (api only). ProductAiFlowService, ReceiptNoteFlowService and
 * SimilarProductsFlowService live here and not in InventoryModule: they need the model, picture
 * and scanner gateways, which only the api's root provides.
 */
@Module({
  imports: [InventoryModule, IdentityModule, CatalogModule, PartnersModule],
  controllers: [
    ArchiveController,
    BinsController,
    IssuesController,
    IssueLinesController,
    SupplierReturnsController,
    ProductLocationsController,
    ProductRegistrationsController,
    ReceiptsController,
    ReceiptLinesController,
    ReceiptNotesController,
    BinMovesController,
    AdjustmentsController,
    AdjustmentLinesController,
    StockController,
    StocktakesController,
    // Before the counts: `participation` is not a count's id.
    StockCountParticipantsController,
    StockCountsController,
    StoreReceivingsController,
    StoreReceivingBatchesController,
    TransferRequestsController,
    LocationMovesController,
    DoorLocksController,
    DoorVerifyController,
    TransfersController,
    TransferLinesController,
    InventoryAttentionController,
  ],
  providers: [
    InventoryBootstrap,
    ProductAiFlowService,
    ReceiptNoteFlowService,
    SimilarProductsFlowService,
  ],
})
export class InventoryHttpModule {}

/** Registers the inventory jobs and their schedules once the worker has started (worker only). */
@Injectable()
export class InventoryJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly reconcile: ReconcileJob,
    private readonly snapshotMonthly: SnapshotMonthlyJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.reconcile);
    await this.worker.register(this.snapshotMonthly);
  }
}

/** The worker side of inventory: the nightly reconciliation and the monthly snapshot (ADR-0040). */
@Module({
  imports: [InventoryModule, JobsWorkerModule],
  providers: [ReconcileJob, SnapshotMonthlyJob, InventoryJobsBootstrap],
})
export class InventoryWorkerModule {}
