import { ExpiryMarkdownsQueryService } from './services/expiry-markdowns-query.service';
import { ExpiryMovesService } from './services/expiry-moves.service';
import { ExpirySalesQueryService } from './services/expiry-sales-query.service';
import { ExpiryPosExceptionsService } from './services/expiry-pos-exceptions.service';
import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { InventoryModule } from '../inventory';
import { PartnersModule } from '../partners';
import { ExpiryController } from './controllers/expiry.controller';
import { ExpiryCommerceController } from './controllers/expiry-commerce.controller';
import { ExpiryCommerceService } from './services/expiry-commerce.service';
import { ExpiryCommerceGate } from './services/expiry-commerce-gate.service';
import { ExpiryCarryService } from './services/expiry-carry.service';
import { ExpiryItemsService } from './services/expiry-items.service';
import { ExpiryQueryService } from './services/expiry-query.service';
import { ExpiryViewService } from './services/expiry-view.service';

/**
 * The register of expiry dates (docs/modules/expiry.md, ADR-0172): what someone saw on a shelf. It
 * reads the product's name, main supplier and home warehouse through their owners' public services;
 * it posts nothing and moves no stock. Sale modules consume the separate public commerce port.
 */
@Module({
  imports: [IdentityModule, CatalogModule, PartnersModule, InventoryModule],
  providers: [
    ExpiryMarkdownsQueryService,
    ExpiryMovesService,
    ExpirySalesQueryService,
    ExpiryViewService,
    ExpiryQueryService,
    ExpiryItemsService,
    ExpiryCarryService,
    ExpiryCommerceService,
    ExpiryPosExceptionsService,
    ExpiryCommerceGate,
  ],
  exports: [
    ExpiryMarkdownsQueryService,
    ExpiryMovesService,
    ExpirySalesQueryService,
    ExpiryCommerceService,
    ExpiryPosExceptionsService,
    ExpiryViewService,
    ExpiryQueryService,
    ExpiryItemsService,
    ExpiryCarryService,
  ],
})
export class ExpiryModule {}
@Module({
  imports: [ExpiryModule, IdentityModule],
  controllers: [ExpiryController, ExpiryCommerceController],
})
export class ExpiryHttpModule {}
