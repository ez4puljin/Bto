import { Inject, Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { DB } from '../../common/db/db.tokens';
import type { Db } from '../../common/db/db.types';
import { inTransaction } from '../../common/db/transaction';
import { IdentityModule } from '../identity';
import { BarcodesController } from './controllers/barcodes.controller';
import {
  CategoriesController,
  FreightClassesController,
  UomsController,
} from './controllers/masters.controller';
import { ProductsController, ProductUnitsController } from './controllers/products.controller';
import { ProductImagesController, ReadinessController } from './controllers/readiness.controller';
import { syncSystemUoms } from './reference-data';
import { BarcodeService } from './services/barcode.service';
import { CatalogImportService } from './services/catalog-import.service';
import { CatalogRegistrationService } from './services/catalog-registration.service';
import { CatalogService } from './services/catalog.service';
import { CategoriesService } from './services/categories.service';
import { EbarimtReadinessService } from './services/ebarimt-readiness.service';
import { FreightClassesService } from './services/freight-classes.service';
import { ProductBulkService } from './services/product-bulk.service';
import { ProductEbarimtService } from './services/product-ebarimt.service';
import { ProductImagesService } from './services/product-images.service';
import { ProductFiltersService } from './services/product-filters.service';
import { ProductLifecycleService } from './services/product-lifecycle.service';
import { ProductHistoryService } from './services/product-history.service';
import { ProductQueryService } from './services/product-query.service';
import { ProductsService } from './services/products.service';
import { SkuRangesService } from './services/sku-ranges.service';
import { TaxService } from './services/tax.service';
import { UnitConversionService } from './services/unit-conversion.service';
import { ProductBaseUnitService } from './services/product-base-unit.service';
import { UnitsService } from './services/units.service';
import { UomsService } from './services/uoms.service';

const CORE_SERVICES = [
  BarcodeService,
  CatalogImportService,
  CatalogRegistrationService,
  CatalogService,
  CategoriesService,
  EbarimtReadinessService,
  FreightClassesService,
  ProductBulkService,
  ProductEbarimtService,
  ProductImagesService,
  ProductFiltersService,
  ProductLifecycleService,
  ProductQueryService,
  ProductHistoryService,
  ProductsService,
  SkuRangesService,
  TaxService,
  UnitConversionService,
  UnitsService,
  ProductBaseUnitService,
  UomsService,
];

/** Catalog services every process may use (api, worker jobs, imports). */
@Module({ imports: [IdentityModule], providers: CORE_SERVICES, exports: CORE_SERVICES })
export class CatalogModule {}

/** Syncs the system units of measure before the api serves requests. */
@Injectable()
export class CatalogBootstrap implements OnApplicationBootstrap {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationBootstrap(): Promise<void> {
    await inTransaction(this.db, (tx) => syncSystemUoms(tx));
  }
}

/** The HTTP side of the catalog (api only): admin and lookup routes, the boot-time sync. */
@Module({
  imports: [CatalogModule],
  controllers: [
    UomsController,
    CategoriesController,
    FreightClassesController,
    ProductsController,
    ProductUnitsController,
    BarcodesController,
    ProductImagesController,
    ReadinessController,
  ],
  providers: [CatalogBootstrap],
})
export class CatalogHttpModule {}
