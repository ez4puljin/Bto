import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog';
import { IdentityModule } from '../identity';
import { MarketingController } from './controllers/marketing.controller';
import { AdImageFlowService } from './services/ad-image-flow.service';
import { ImageSettingsFlowService } from './services/image-settings-flow.service';
import { MarketingGalleryService } from './services/marketing-gallery.service';
import { MarketingUsageService } from './services/marketing-usage.service';

/**
 * «Маркетингийн зураг» (ADR-0261, docs/modules/marketing.md): advertising pictures made by an image
 * model from the skills of `skills/*.md`; reads products (catalog) and their photos (identity's
 * storage); nobody imports it.
 */
const SERVICES = [
  ImageSettingsFlowService,
  AdImageFlowService,
  MarketingUsageService,
  MarketingGalleryService,
];

@Module({ imports: [IdentityModule, CatalogModule], providers: SERVICES, exports: SERVICES })
export class MarketingModule {}

@Module({ imports: [MarketingModule], controllers: [MarketingController] })
export class MarketingHttpModule {}
