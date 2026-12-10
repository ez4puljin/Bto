import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { InventoryModule } from '../inventory';
import { PartnersModule } from '../partners';
import { PricingModule } from '../pricing';
import { SalesModule } from '../sales';
import { ErxesController } from './controllers/erxes.controller';
import { ErxesStockController } from './controllers/erxes-stock.controller';
import { ERXES_FETCH, type ErxesFetch } from './erxes.client';
import { ErxesStockReadJob } from './jobs/erxes-stock-read.job';
import { ErxesDealsService } from './services/erxes-deals.service';
import { ErxesProductFactsFlowService } from './services/erxes-product-facts-flow.service';
import { ErxesProductMatchService } from './services/erxes-product-match.service';
import { ErxesSettingsFlowService } from './services/erxes-settings-flow.service';
import {
  DEFAULT_STOCK_PACE,
  ERXES_STOCK_PACE,
  ErxesStockRunFlowService,
} from './services/erxes-stock-run-flow.service';
import { ErxesStockService } from './services/erxes-stock.service';

const IMPORTS = [IdentityModule, PartnersModule, CatalogModule, SalesModule, InventoryModule];

/** The module's own way out to erxes; tests replace ERXES_FETCH with a scripted fetch. */
const FETCH = {
  provide: ERXES_FETCH,
  useValue: ((url, init) => fetch(url, init)) satisfies ErxesFetch,
};

const PROVIDERS = [
  FETCH,
  { provide: ERXES_STOCK_PACE, useValue: DEFAULT_STOCK_PACE },
  ErxesSettingsFlowService,
  ErxesProductMatchService,
  ErxesDealsService,
  ErxesStockService,
  ErxesStockRunFlowService,
];

/**
 * erxes in the api (docs/modules/erxes.md): the saved sign-in, the order panel's section of an
 * order copied from a deal while the copy ran (ADR-0218; stopped by ADR-0324) and Erkhet's stock
 * read (ADR-0221). Nobody imports this module.
 */
@Module({
  imports: IMPORTS,
  providers: PROVIDERS,
  controllers: [ErxesController, ErxesStockController],
})
export class ErxesHttpModule {}

/**
 * How erxes files and prices a product (ADR-0223), for «Эрхэт тулгалт» (erkhet imports this
 * module): the saved sign-in and `ErxesProductFactsFlowService`, which only reads erxes.
 */
@Module({
  imports: [IdentityModule, CatalogModule, PricingModule],
  providers: [FETCH, ErxesSettingsFlowService, ErxesProductFactsFlowService],
  exports: [ErxesProductFactsFlowService],
})
export class ErxesFactsModule {}

/** Registers the stock read once the worker has started (worker only). */
@Injectable()
export class ErxesJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly stockRead: ErxesStockReadJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.stockRead);
  }
}

/** The worker's side: Erkhet's stock reads (ADR-0221). */
@Module({
  imports: [...IMPORTS, JobsWorkerModule],
  providers: [...PROVIDERS, ErxesStockReadJob, ErxesJobsBootstrap],
})
export class ErxesWorkerModule {}
