// Public API of the marketing module (docs/modules/marketing.md, ADR-0261). Only the composition root
// and facebook (ADR-0276) import it; named exports only (ESLint G2 rejects `export *`).
export { MarketingHttpModule, MarketingModule } from './marketing.module';
// ADR-0276: facebook reads a kept picture to publish it on the company's Page.
export { MarketingGalleryService } from './services/marketing-gallery.service';
