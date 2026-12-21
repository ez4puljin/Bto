import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { PricingModule } from '../pricing';
import { PrintingModule } from '../printing';
import { MarketingController } from './controllers/marketing.controller';
import { AdImageFlowService } from './services/ad-image-flow.service';
import { ImageSettingsFlowService } from './services/image-settings-flow.service';
import { MarketingGalleryService } from './services/marketing-gallery.service';
import { MarketingUsageService } from './services/marketing-usage.service';
import { ProductFactsService } from './services/product-facts.service';

/**
 * «Маркетингийн зураг» (ADR-0261, docs/modules/marketing.md): advertising pictures made by an image
 * model from the skills of `skills/*.md`; reads products (catalog), their prices (pricing, ADR-0265) and photos
 * (identity's storage) and the supermarket's till prices (printing); facebook reads its gallery.
 */
const SERVICES = [
  ImageSettingsFlowService,
  AdImageFlowService,
  MarketingUsageService,
  MarketingGalleryService,
  ProductFactsService,
];

@Module({
  imports: [IdentityModule, CatalogModule, PricingModule, PrintingModule],
  providers: SERVICES,
  exports: SERVICES,
})
export class MarketingModule {}

@Module({ imports: [MarketingModule], controllers: [MarketingController] })
export class MarketingHttpModule {}
