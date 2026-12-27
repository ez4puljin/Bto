import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { PosModule } from '../pos';
import { PricingModule } from '../pricing';
import { SalesModule, TRANSFER_PAPER_PRINTER } from '../sales';
import {
  PickPrintsController,
  PriceLabelsController,
  PrintBridgeController,
  PrintStationsController,
} from './controllers/printing.controller';
import { TransferPapersJob } from './jobs/transfer-papers.job';
import { LabelFollowUpService } from './services/label-follow-up.service';
import { PickPrintsService } from './services/pick-prints.service';
import { PriceLabelsService } from './services/price-labels.service';
import { PrintJobsService } from './services/print-jobs.service';
import { PrintStationsService } from './services/print-stations.service';
import { TillPricesService } from './services/till-prices.service';
import { TransferPapersPrintService } from './services/transfer-papers.service';
import { WarehousePrintersService } from './services/warehouse-printers.service';

/**
 * Price labels on 80 mm receipt printers (docs/modules/printing.md, ADR-0226): a till's prices
 * (pricing, catalog) for a staff member a till names (pos), drawn on the server and sent to the
 * phone, to a LAN printer or to a Windows PC's bridge; and the orders' picking slips on each
 * warehouse's own printer (sales, ADR-0410). It answers sales' `TRANSFER_PAPER_PRINTER`: a hall
 * movement's papers print by themselves (ADR-0411).
 */
@Module({
  imports: [IdentityModule, CatalogModule, PricingModule, PosModule, SalesModule],
  providers: [
    TillPricesService,
    PrintStationsService,
    PrintJobsService,
    PriceLabelsService,
    LabelFollowUpService,
    PickPrintsService,
    WarehousePrintersService,
    TransferPapersPrintService,
    { provide: TRANSFER_PAPER_PRINTER, useExisting: TransferPapersPrintService },
  ],
  exports: [
    TillPricesService,
    PrintStationsService,
    PrintJobsService,
    PriceLabelsService,
    LabelFollowUpService,
    PickPrintsService,
    WarehousePrintersService,
    TransferPapersPrintService,
    TRANSFER_PAPER_PRINTER,
  ],
})
export class PrintingModule {}

/** The HTTP side (api only). */
@Module({
  imports: [PrintingModule],
  controllers: [
    PriceLabelsController,
    PickPrintsController,
    PrintStationsController,
    PrintBridgeController,
  ],
})
export class PrintingHttpModule {}

/** Prints the hall movements' papers as they are asked for (ADR-0411; worker only). */
@Injectable()
export class PrintingJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly papers: TransferPapersJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.papers);
  }
}

@Module({
  imports: [PrintingModule, JobsWorkerModule],
  providers: [TransferPapersJob, PrintingJobsBootstrap],
})
export class PrintingWorkerModule {}
