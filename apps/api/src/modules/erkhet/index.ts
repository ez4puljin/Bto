// The erkhet module (docs/modules/erkhet.md, ADR-0203). Only the composition roots import its
// modules; procurement imports `ErkhetPricesModule` alone, to read Erkhet's last receipt prices
// (ADR-0365).
export { ErkhetHttpModule, ErkhetWorkerModule } from './erkhet.module';
export { ErkhetPricesModule } from './erkhet-prices.module';
export {
  type ErkhetLastReceiptPrice,
  ErkhetLastReceiptPricesService,
} from './services/erkhet-last-receipt-prices.service';
