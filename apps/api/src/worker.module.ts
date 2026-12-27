import { Module } from '@nestjs/common';
import { DbModule } from './common/db/db.module';
import { JobsModule } from './common/jobs/jobs.module';
import { JobsWorkerModule } from './common/jobs/worker/jobs-worker.module';
import { CoreModule } from './core.module';
import { CountPayrollModule } from './count-payroll.module';
import { ExpiryCommerceModule } from './expiry-commerce.module';
import { SupplierPricingModule } from './supplier-pricing.module';
import { HealthCoreModule } from './health/health.module';
import { WorkerHealthServer } from './health/worker-health.server';
import { EbarimtIntegrationModule } from './integrations/ebarimt';
import { ElevenLabsIntegrationModule } from './integrations/elevenlabs';
import { ErkhetIntegrationModule } from './integrations/erkhet';
import { SmsIntegrationModule } from './integrations/sms';
import { EbarimtCheckWorkerModule } from './modules/ebarimt-check';
import { ErkhetWorkerModule } from './modules/erkhet';
import { ErxesWorkerModule } from './modules/erxes';
import { FinBridgeModule } from './modules/fin-bridge';
import { FinanceWorkerModule } from './modules/finance';
import { IdentityWorkerModule } from './modules/identity';
import { ImportsWorkerModule } from './modules/imports';
import { InventoryWorkerModule } from './modules/inventory';
import { NotificationsWorkerModule } from './modules/notifications';
import { PhoneAgentWorkerModule } from './modules/phone-agent';
import { PosWorkerModule } from './modules/pos';
import { PrintingWorkerModule } from './modules/printing';
import { ReportingWorkerModule } from './modules/reporting';
import { FacilityWorkerModule } from './modules/facility';
import { PartnersWorkerModule } from './modules/partners';
import { StockProblemsWorkerModule } from './modules/stock-problems';
import { StoreKpiModule } from './modules/store-kpi';

/** The pg-boss worker (ROLE=worker): job handlers and their schedules (ADR-0040), no public HTTP. */
@Module({
  imports: [
    CoreModule.forRoot('worker'),
    ExpiryCommerceModule,
    CountPayrollModule,
    // A pay line recomputed here reads the same automatic KPI measures as in the api (ADR-0386).
    StoreKpiModule,
    SupplierPricingModule,
    DbModule,
    JobsModule,
    JobsWorkerModule,
    HealthCoreModule,
    IdentityWorkerModule,
    InventoryWorkerModule,
    ImportsWorkerModule,
    FinanceWorkerModule,
    // Imports create customers in the worker: their Finance Core parties follow (ADR-0084).
    FinBridgeModule,
    NotificationsWorkerModule,
    ReportingWorkerModule,
    // The checks of Erkhet's lists (ADR-0203): the worker signs in to Erkhet and compares.
    ErkhetIntegrationModule,
    ErkhetWorkerModule,
    // Erkhet's stock read through erxes (ADR-0221); the copy of erxes's deals stopped (ADR-0324).
    ErxesWorkerModule,
    // Settlement SMS (ADR-0216): the worker sends the batches through WeSend.
    SmsIntegrationModule,
    // e-Barimt's purchase receipts (ADR-0228): the worker pulls them every night at 01:30.
    EbarimtIntegrationModule,
    EbarimtCheckWorkerModule,
    // «Асуудалтай бараа» (ADR-0230): the worker builds the morning sheets at 07:00.
    FacilityWorkerModule,
    PartnersWorkerModule,
    StockProblemsWorkerModule,
    // The phone AI order line (ADR-0232): the worker fills a finished call's transcript from
    // ElevenLabs and closes the calls a dead bridge left open.
    ElevenLabsIntegrationModule,
    PhoneAgentWorkerModule,
    // The halls' automatic orders from their minimums (ADR-0330), hourly 09:05–21:05.
    PosWorkerModule,
    // A hall movement's papers on the warehouses' own printers (ADR-0411).
    PrintingWorkerModule,
  ],
  providers: [WorkerHealthServer],
})
export class WorkerModule {}
