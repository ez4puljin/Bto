import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { JobWorkerService } from '../../common/jobs/worker/job-worker.service';
import { JobsWorkerModule } from '../../common/jobs/worker/jobs-worker.module';
import { CatalogModule } from '../catalog';
import { CUSTOMER_ACCOUNT_GATE, IdentityModule } from '../identity';
import { CustomerAppMonthHoldJob } from './jobs/customer-app-month-hold.job';
import { CustomerAppAccountController } from './controllers/customer-app-account.controller';
import { CustomerCategoriesController } from './controllers/customer-categories.controller';
import {
  CustomerAddressesController,
  CustomerContactsController,
  CustomersController,
} from './controllers/customers.controller';
import {
  ProductSuppliersController,
  SupplierContactsController,
  SuppliersController,
} from './controllers/suppliers.controller';
import { SupplierCategoriesController } from './controllers/supplier-categories.controller';
import { PartnerLinksService } from './services/partner-links.service';
import { PartnerSegmentsService } from './services/partner-segments.service';
import { CustomerContactsService, SupplierContactsService } from './services/contacts.service';
import { CustomerAddressesService } from './services/customer-addresses.service';
import { CustomerCategoriesService } from './services/customer-categories.service';
import { SupplierCategoriesService } from './services/supplier-categories.service';
import {
  CustomerAccountGateService,
  CustomerAppAccountsService,
} from './services/customer-app-accounts.service';
import { CustomerHistoryService } from './services/customer-history.service';
import { CustomersService } from './services/customers.service';
import { ProductSuppliersService } from './services/product-suppliers.service';
import { SuppliersService } from './services/suppliers.service';

const CORE_SERVICES = [
  CustomerAccountGateService,
  CustomerAddressesService,
  CustomerAppAccountsService,
  CustomerCategoriesService,
  SupplierCategoriesService,
  CustomerContactsService,
  CustomerHistoryService,
  CustomersService,
  PartnerLinksService,
  PartnerSegmentsService,
  ProductSuppliersService,
  SupplierContactsService,
  SuppliersService,
];

/**
 * Partners services every process may use (api, worker jobs, imports). It imports CatalogModule
 * for product summaries (ADR-0032), never CatalogHttpModule.
 */
@Module({
  imports: [IdentityModule, CatalogModule],
  providers: [
    ...CORE_SERVICES,
    // identity asks whether a customer may use the app (ADR-0079 #2).
    { provide: CUSTOMER_ACCOUNT_GATE, useExisting: CustomerAccountGateService },
  ],
  exports: [...CORE_SERVICES, CUSTOMER_ACCOUNT_GATE],
})
export class PartnersModule {}

/** The HTTP side of partners (api only). */
@Module({
  imports: [PartnersModule],
  controllers: [
    CustomersController,
    CustomerAppAccountController,
    CustomerCategoriesController,
    CustomerAddressesController,
    CustomerContactsController,
    SuppliersController,
    SupplierCategoriesController,
    SupplierContactsController,
    ProductSuppliersController,
  ],
})
export class PartnersHttpModule {}

/** Registers the month's settlement hold once the worker has started (worker only, ADR-0377). */
@Injectable()
export class PartnersJobsBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly worker: JobWorkerService,
    private readonly monthHold: CustomerAppMonthHoldJob,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.worker.register(this.monthHold);
  }
}

/** The worker side of partners: the month's settlement hold of the stores' app. */
@Module({
  imports: [PartnersModule, JobsWorkerModule],
  providers: [CustomerAppMonthHoldJob, PartnersJobsBootstrap],
})
export class PartnersWorkerModule {}
