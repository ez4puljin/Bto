// Public API of the printing module (docs/modules/printing.md, ADR-0226): its HTTP module, which
// the api's AppModule loads, and the label follow-up's counts, which notifications' morning job
// reads (ADR-0288). Named exports only (ESLint G2).
export { PrintingHttpModule, PrintingModule, PrintingWorkerModule } from './printing.module';
export { type LabelFollowUpCounts, LabelFollowUpService } from './services/label-follow-up.service';
// «Маркетингийн зураг» (owner 2026-12-21): the supermarket's prices of chosen products.
export { PriceLabelsService } from './services/price-labels.service';
export type { LabelItem } from './services/till-prices.service';
