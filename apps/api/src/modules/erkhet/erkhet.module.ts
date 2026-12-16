import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { CatalogModule } from '../catalog';
import { ErxesFactsModule } from '../erxes';
import { FinBridgeModule } from '../fin-bridge';
import { FinanceModule } from '../finance';
import { IdentityModule } from '../identity';
import { InventoryModule } from '../inventory';
import { PartnersModule } from '../partners';
import { PricingModule } from '../pricing';
import { ErkhetController } from './controllers/erkhet.controller';
import { ErkhetLedgerController } from './controllers/erkhet-ledger.controller';
import { ErkhetOpeningController } from './controllers/erkhet-opening.controller';
import { ErkhetPricesController } from './controllers/erkhet-prices.controller';
import { ErkhetStockController } from './controllers/erkhet-stock.controller';
import { ErkhetPricesModule } from './erkhet-prices.module';
import { ErkhetLedgerJob, ErkhetLedgerNightlyJob } from './jobs/erkhet-ledger.job';
import { ErkhetNightlyJob } from './jobs/erkhet-nightly.job';
import { ErkhetOpeningJob, ErkhetOpeningNightlyJob } from './jobs/erkhet-opening.job';
import { ErkhetStockJob } from './jobs/erkhet-stock.job';
import { ErkhetSyncJob } from './jobs/erkhet-sync.job';
import { ErkhetApplyService } from './services/erkhet-apply.service';
import { ErkhetDetailsService } from './services/erkhet-details.service';
import { ErkhetLedgerFlowService } from './services/erkhet-ledger-flow.service';
import { ErkhetInventoryFlowService } from './services/erkhet-inventory-flow.service';
import { ErkhetLedgerService } from './services/erkhet-ledger.service';
import { ErkhetOpeningFlowService } from './services/erkhet-opening-flow.service';
import { ErkhetOpeningService } from './services/erkhet-opening.service';
import { ErkhetRunFlowService } from './services/erkhet-run-flow.service';
import { ErkhetSettingsFlowService } from './services/erkhet-settings-flow.service';
import { ErkhetStockFlowService } from './services/erkhet-stock-flow.service';
import { ErkhetStockService } from './services/erkhet-stock.service';
import { ErkhetSyncService } from './services/erkhet-sync.service';

// fin-bridge posts the copies of Erkhet's transactions; finance reverses Bto's own documents that
// would count twice beside them (ADR-0219).
const IMPORTS = [
  IdentityModule,
  PartnersModule,
  CatalogModule,
  PricingModule,
  FinBridgeModule,
  FinanceModule,
];

/**
 * «Эрхэт тулгалт» in the api (docs/modules/erkhet.md, ADR-0203): the sign-in, starting a check,
 * reading what it found and bringing Bto to Erkhet. Nobody imports this module. `ErkhetGateway`
 * comes from the global ErkhetIntegrationModule of the composition root.
 */
@Module({
  // ADR-0223: «Bto-д нэмэх» files a product as erxes files it (read only).
  imports: [...IMPORTS, ErxesFactsModule, ErkhetPricesModule],
  providers: [
    ErkhetSettingsFlowService,
    ErkhetSyncService,
    ErkhetApplyService,
    ErkhetLedgerService,
    ErkhetInventoryFlowService,
    ErkhetOpeningService,
    ErkhetStockService,
  ],
  controllers: [
    ErkhetController,
    ErkhetLedgerController,
    ErkhetOpeningController,
    ErkhetPricesController,
    ErkhetStockController,
  ],
})
export class ErkhetHttpModule {}

/** Registers the erkhet jobs and the night's schedule once the worker has started (worker only). */
@Injectable()
export class ErkhetJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly sync: ErkhetSyncJob,
    private readonly nightly: ErkhetNightlyJob,
    private readonly ledger: ErkhetLedgerJob,
    private readonly ledgerNightly: ErkhetLedgerNightlyJob,
    private readonly opening: ErkhetOpeningJob,
    private readonly openingNightly: ErkhetOpeningNightlyJob,
    private readonly stock: ErkhetStockJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.sync);
    await this.worker.register(this.nightly);
    await this.worker.register(this.ledger);
    await this.worker.register(this.ledgerNightly);
    await this.worker.register(this.opening);
    await this.worker.register(this.openingNightly);
    await this.worker.register(this.stock);
  }
}

/** The worker's side: the check itself, the night's schedule and the full sync after it. */
@Module({
  // ADR-0277: the full sync after the night's check files new products as erxes files them.
  // ADR-0370: the stock tie-out reads and corrects the opening stock through inventory.
  imports: [...IMPORTS, InventoryModule, ErxesFactsModule, JobsWorkerModule],
  providers: [
    ErkhetSettingsFlowService,
    ErkhetSyncService,
    ErkhetApplyService,
    ErkhetDetailsService,
    ErkhetRunFlowService,
    ErkhetLedgerService,
    ErkhetLedgerFlowService,
    ErkhetSyncJob,
    ErkhetNightlyJob,
    ErkhetLedgerJob,
    ErkhetLedgerNightlyJob,
    ErkhetOpeningService,
    ErkhetOpeningFlowService,
    ErkhetOpeningJob,
    ErkhetOpeningNightlyJob,
    ErkhetStockFlowService,
    ErkhetStockJob,
    ErkhetJobsBootstrap,
  ],
})
export class ErkhetWorkerModule {}
