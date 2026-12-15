import { Module } from '@nestjs/common';
import { ErkhetLastReceiptPricesService } from './services/erkhet-last-receipt-prices.service';

/**
 * Erkhet's last 2026 receipt prices, read only (ADR-0353, ADR-0365): the one piece of erkhet that
 * another module imports. Procurement shows them in the purchase order window where Bto has no
 * newer receipt price of its own. It needs nothing but the database.
 */
@Module({
  providers: [ErkhetLastReceiptPricesService],
  exports: [ErkhetLastReceiptPricesService],
})
export class ErkhetPricesModule {}
