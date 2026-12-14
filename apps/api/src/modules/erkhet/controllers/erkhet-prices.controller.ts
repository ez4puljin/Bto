import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../identity';
import {
  ErkhetLastReceiptPriceDto,
  ErkhetLastReceiptPricesQueryDto,
  toErkhetLastReceiptPriceDto,
} from '../dto/erkhet-prices.dto';
import { ErkhetLastReceiptPricesService } from '../services/erkhet-last-receipt-prices.service';

/** The right of `GET /receipts/last-prices`: both answers are cost data (ADR-0099 #3, ADR-0353). */
const COSTS = 'inventory.costs.manage';

/**
 * Erkhet's last 2026 receipt prices (ADR-0353). The receipt window asks it beside
 * `GET /receipts/last-prices` and shows the newer of the two: inventory may not import erkhet
 * (architecture §4), so the web makes the choice.
 */
@ApiTags('erkhet')
@Controller('erkhet')
export class ErkhetPricesController {
  constructor(private readonly prices: ErkhetLastReceiptPricesService) {}

  @Get('last-receipt-prices')
  @RequirePermission(COSTS)
  @ApiOkResponse({ type: [ErkhetLastReceiptPriceDto] })
  async lastReceiptPrices(
    @Query() query: ErkhetLastReceiptPricesQueryDto,
  ): Promise<ErkhetLastReceiptPriceDto[]> {
    return (await this.prices.of(query.productIds)).map(toErkhetLastReceiptPriceDto);
  }
}
