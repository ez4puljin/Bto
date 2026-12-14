import { ExpirySalesQueryService } from '../services/expiry-sales-query.service';
import { PageQueryDto } from '../../../common/pagination/page';
import { ExpiryPosExceptionsService } from '../services/expiry-pos-exceptions.service';
import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  ExpirySourceRequestDto,
  ExpirySalesPageDto,
  ExpiryExceptionAcknowledgementDto,
  ExpiryExceptionsDto,
  ExpiryMarkdownRequestDto,
  ExpiryExceptionResolutionDto,
  ExpiryBarcodeQueryDto,
  ExpiryCommerceDto,
  ExpiryReceiptSourcesDto,
  ExpiryContextPricesDto,
  ExpirySaleOfferDto,
  ExpiryMarkdownListQueryDto,
  ExpiryMarkdownPageDto,
  ExpiryMoveRequestDto,
  ExpiryPlacesDto,
} from '../dto/expiry-commerce.dto';
import { ExpiryMovesService } from '../services/expiry-moves.service';
import type { ExpiryPlacesView } from '../services/expiry-moves.service';
import { ExpiryCommerceService } from '../services/expiry-commerce.service';
import { ExpiryMarkdownsQueryService } from '../services/expiry-markdowns-query.service';

const placesDto = (view: ExpiryPlacesView): ExpiryPlacesDto => ({
  warehouseLeft: view.warehouseLeft.toFixed(),
  hallLeft: view.hallLeft.toFixed(),
  moved: view.moved.toFixed(),
  waiting: view.waiting.toFixed(),
  soldRetail: view.soldRetail.toFixed(),
  soldWholesale: view.soldWholesale.toFixed(),
  movable: view.movable.toFixed(),
  hallEmpty: view.hallEmpty,
  halls: view.halls,
  moves: view.moves.map((move) => ({
    ...move,
    qty: move.qty.toFixed(),
    movedQty: move.movedQty?.toFixed() ?? null,
    createdAt: move.createdAt.toISOString(),
  })),
});

@ApiTags('expiry')
@Controller('expiry')
export class ExpiryCommerceController {
  constructor(
    private readonly commerce: ExpiryCommerceService,
    private readonly sales: ExpirySalesQueryService,
    private readonly exceptions: ExpiryPosExceptionsService,
    private readonly markdowns: ExpiryMarkdownsQueryService,
    private readonly moves: ExpiryMovesService,
  ) {}
  /** ADR-0358 #3: where the record's goods are, and its warehouse-to-hall moves. */
  @Get('items/:id/places')
  @Authenticated()
  @ApiOkResponse({ type: ExpiryPlacesDto })
  async places(@Param('id', ParseIntPipe) id: number): Promise<ExpiryPlacesDto> {
    return placesDto(await this.moves.places(id));
  }
  /** «Заал руу шилжүүлэх»: an order on the hall's transfer pipeline. */
  @Post('items/:id/moves')
  @RequirePermission('expiry.items.manage')
  @Idempotent()
  @ApiCreatedResponse({ type: ExpiryPlacesDto })
  async move(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ExpiryMoveRequestDto,
  ): Promise<ExpiryPlacesDto> {
    return placesDto(await this.moves.move(ctx, id, body));
  }
  /** «Хугацаанаас үүссэн» (ADR-0358 #1): read by everyone; loss and people only with their rights. */
  @Get('markdowns')
  @Authenticated()
  @ApiOkResponse({ type: ExpiryMarkdownPageDto })
  markdownList(
    @CurrentUser() ctx: AuthContext,
    @Query() query: ExpiryMarkdownListQueryDto,
  ): Promise<ExpiryMarkdownPageDto> {
    return this.markdowns.list(ctx, query);
  }
  @Get('commerce-exceptions')
  @RequirePermission('inventory.costs.manage')
  @ApiOkResponse({ type: ExpiryExceptionsDto })
  exceptionsList(@CurrentUser() ctx: AuthContext, @Query() query: PageQueryDto) {
    return this.exceptions.list(ctx, query);
  }
  @Post('commerce-exceptions/:id/acknowledge')
  @RequirePermission('inventory.costs.manage', 'expiry.liability.manage', 'pricing.prices.manage')
  @Idempotent()
  @ApiCreatedResponse()
  acknowledge(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ExpiryExceptionAcknowledgementDto,
  ) {
    return this.exceptions.acknowledge(ctx, body.origin, id, body.note);
  }
  @Get('barcodes/:barcode')
  @Authenticated()
  @ApiOkResponse({ type: ExpirySaleOfferDto })
  barcode(@Param('barcode') barcode: string, @Query() query: ExpiryBarcodeQueryDto) {
    return this.commerce.barcodeForPipeline(barcode, query.pipelineId);
  }
  @Get('items/:id/commerce')
  @RequirePermission('inventory.costs.manage')
  @ApiOkResponse({ type: ExpiryCommerceDto })
  detail(@CurrentUser() ctx: AuthContext, @Param('id', ParseIntPipe) id: number) {
    return this.commerce.detailFor(ctx, id);
  }
  @Get('items/:id/sales-history')
  @RequirePermission('inventory.costs.manage')
  @ApiOkResponse({ type: ExpirySalesPageDto })
  salesHistory(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PageQueryDto,
  ) {
    return this.sales.list(ctx, id, query);
  }
  @Get('items/:id/receipt-sources')
  @RequirePermission('inventory.costs.manage')
  @ApiOkResponse({ type: ExpiryReceiptSourcesDto })
  sources(@Param('id', ParseIntPipe) id: number) {
    return this.commerce.sources(id);
  }
  @Get('items/:id/prices')
  @Authenticated()
  @ApiOkResponse({ type: ExpiryContextPricesDto })
  prices(@Param('id', ParseIntPipe) id: number) {
    return this.commerce.prices(id);
  }
  @Put('items/:id/source')
  @RequirePermission('inventory.costs.manage', 'expiry.items.manage')
  @ApiOkResponse({ type: ExpiryCommerceDto })
  source(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ExpirySourceRequestDto,
  ) {
    return this.commerce.setSource(ctx, id, body);
  }
  @Post('items/:id/markdowns')
  @RequirePermission('inventory.costs.manage', 'expiry.liability.manage', 'pricing.prices.manage')
  @Idempotent()
  @ApiCreatedResponse({ type: ExpiryCommerceDto })
  publish(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ExpiryMarkdownRequestDto,
  ) {
    return this.commerce.publish(ctx, id, body);
  }
  @Post('markdowns/:id/stop')
  @RequirePermission('inventory.costs.manage', 'expiry.liability.manage', 'pricing.prices.manage')
  @Idempotent()
  @ApiCreatedResponse({ type: ExpiryCommerceDto })
  stop(@CurrentUser() ctx: AuthContext, @Param('id', ParseIntPipe) id: number) {
    return this.commerce.stop(ctx, id);
  }
  @Post('sale-exceptions/:id/resolve')
  @RequirePermission('inventory.costs.manage', 'expiry.liability.manage', 'pricing.prices.manage')
  @Idempotent()
  @ApiCreatedResponse({ type: ExpiryCommerceDto })
  resolve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ExpiryExceptionResolutionDto,
  ) {
    return this.commerce.resolveException(ctx, id, body.note);
  }
}
