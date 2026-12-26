import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Authenticated, type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  PriceReviewAnswerDto,
  PriceReviewCountDto,
  PriceReviewKeepDto,
  PriceReviewKeptDto,
  PriceReviewListQueryDto,
  PriceReviewPageDto,
  ReceiptPriceReviewDto,
  ReceivingPriceReviewDto,
  ReceivingPriceReviewQueryDto,
} from '../dto/price-reviews.dto';
import { PriceReviewsService } from '../services/price-reviews.service';

const CLERK = 'pricing.prices.manage';

/** «Үнэ хянах» (ADR-0307): receipt prices waiting for a person. */
@ApiTags('pricing')
@Controller('pricing/reviews')
export class PriceReviewsController {
  constructor(private readonly reviews: PriceReviewsService) {}

  @Get()
  @RequirePermission(CLERK)
  @ApiOkResponse({ type: PriceReviewPageDto })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PriceReviewListQueryDto,
  ): Promise<PriceReviewPageDto> {
    const page = await this.reviews.list(ctx, query);
    return {
      data: page.data.map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        currentPrice: row.currentPrice?.toFixed(0) ?? null,
        proposedPrice: row.proposedPrice?.toFixed(0) ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  }

  @Get('count')
  @RequirePermission(CLERK)
  @ApiOkResponse({ type: PriceReviewCountDto })
  count(): Promise<PriceReviewCountDto> {
    return this.reviews.count();
  }

  /** Who reviewed the prices of one receipt, per product (ADR-0368); read by the receipt's page. */
  @Get('receipts/:receiptId')
  @Authenticated()
  @ApiOkResponse({ type: [ReceiptPriceReviewDto] })
  async ofReceipt(
    @Param('receiptId', ParseIntPipe) receiptId: number,
  ): Promise<ReceiptPriceReviewDto[]> {
    return (await this.reviews.ofReceipt(receiptId)).map((row) => ({
      ...row,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      previousAt: row.previousAt?.toISOString() ?? null,
    }));
  }

  /** The price review of the store's receiving days, per matched note (ADR-0403). */
  @Get('receiving-days')
  @Authenticated()
  @ApiOkResponse({ type: [ReceivingPriceReviewDto] })
  async ofReceivingDays(
    @Query() query: ReceivingPriceReviewQueryDto,
  ): Promise<ReceivingPriceReviewDto[]> {
    const batchIds = query.batchIds.split(',').map((id) => Number.parseInt(id, 10));
    return (await this.reviews.ofReceivingDays(batchIds)).map((row) => ({
      ...row,
      lastReviewedAt: row.lastReviewedAt?.toISOString() ?? null,
    }));
  }

  /** «Хэвээр үлдээх» for many at once. */
  @Post('keep')
  @HttpCode(200)
  @RequirePermission(CLERK)
  @ApiOkResponse({ type: PriceReviewKeptDto })
  keep(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PriceReviewKeepDto,
  ): Promise<PriceReviewKeptDto> {
    return this.reviews.keepMany(ctx, body.eventIds);
  }

  @Post(':eventId')
  @HttpCode(204)
  @RequirePermission(CLERK)
  async answer(
    @CurrentUser() ctx: AuthContext,
    @Param('eventId', ParseIntPipe) eventId: number,
    @Body() body: PriceReviewAnswerDto,
  ): Promise<void> {
    await this.reviews.answer(ctx, eventId, body);
  }
}
