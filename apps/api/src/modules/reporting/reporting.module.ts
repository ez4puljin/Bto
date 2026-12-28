import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { IdentityModule } from '../identity';
import { BookReportsController } from './controllers/book-reports.controller';
import { ReceivedProductsController } from './controllers/received-products.controller';
import { ReportViewsController } from './controllers/report-views.controller';
import { ReportsController } from './controllers/reports.controller';
import { StockOutsController } from './controllers/stock-outs.controller';
import { WarehouseProgressController } from './controllers/warehouse-progress.controller';
import { ReportingRefreshJob } from './jobs/refresh.job';
import { AgingService } from './services/aging.service';
import { BoardLedgerService } from './services/board-ledger.service';
import { BookOptionsService } from './services/book-options.service';
import { DashboardService } from './services/dashboard.service';
import { PriceGainService } from './services/price-gain.service';
import { ProductSalesService } from './services/product-sales.service';
import { ProfitBoardService } from './services/profit-board.service';
import { ProfitService } from './services/profit.service';
import { ReceivedProductsService } from './services/received-products.service';
import { RefreshService } from './services/refresh.service';
import { ReportContext } from './services/report-context';
import { ReportViewsService } from './services/report-views.service';
import { StockBalanceService } from './services/stock-balance.service';
import { StockDocumentsService } from './services/stock-documents.service';
import { HallUnsentService } from './services/hall-unsent.service';
import { StockOutsService } from './services/stock-outs.service';
import { StockReportService } from './services/stock-report.service';
import { SupplierReportService } from './services/supplier-report.service';
import { SupplierSalesService } from './services/supplier-sales.service';
import { WarehouseProgressService } from './services/warehouse-progress.service';

/**
 * Management reports (ADR-0108, docs/modules/reporting.md): read only, imported by nobody. Other
 * modules' data through SQL over their tables and the views of schema `reporting` (the Finance
 * Core's only through those views, architecture §3.1 rule 4).
 */
const SERVICES = [
  ReportContext,
  RefreshService,
  DashboardService,
  AgingService,
  ProfitService,
  ProfitBoardService,
  BoardLedgerService,
  StockReportService,
  HallUnsentService,
  StockOutsService,
  SupplierReportService,
  SupplierSalesService,
  PriceGainService,
  BookOptionsService,
  StockBalanceService,
  ProductSalesService,
  StockDocumentsService,
  ReportViewsService,
  ReceivedProductsService,
  WarehouseProgressService,
];

@Module({ imports: [IdentityModule], providers: SERVICES, exports: SERVICES })
export class ReportingModule {}

/** The HTTP side of the reports. */
@Module({
  imports: [ReportingModule],
  controllers: [
    ReportsController,
    BookReportsController,
    ReportViewsController,
    StockOutsController,
    ReceivedProductsController,
    WarehouseProgressController,
  ],
})
export class ReportingHttpModule {}

/** Registers the refresh of the daily totals once the worker has started (worker only). */
@Injectable()
export class ReportingJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly refresh: ReportingRefreshJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.refresh);
  }
}

/** The worker side: the 15-minute refresh of the daily sales totals (ADR-0108 #6). */
@Module({
  imports: [ReportingModule, JobsWorkerModule],
  providers: [ReportingRefreshJob, ReportingJobsBootstrap],
})
export class ReportingWorkerModule {}
