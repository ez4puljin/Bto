import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import { VoidReviewBodyDto } from '../dto/pos.dto';
import {
  SaleReviewDayQueryDto,
  SaleReviewDetailDto,
  SaleReviewOverviewDto,
  SaleReviewPageDto,
  SaleReviewQueryDto,
  type SaleReviewRowDto,
} from '../dto/sale-reviews.dto';
import {
  PosSaleReviewsService,
  type SaleReviewDetail,
  type SaleReviewRow,
} from '../services/pos-sale-reviews.service';

/** The camera operator's right: the same as the voids' check (ADR-0270, ADR-0343). */
const REVIEW = 'pos.voids.review';

/**
 * «Касс камер хяналт» (ADR-0343, owner 2026-12-12): yesterday's and today's till sales for the
 * camera operator, one sale's goods and payments, «Шалгасан» once, and the day's quota.
 */
@ApiTags('pos')
@Controller('pos/sale-reviews')
export class PosSaleReviewsController {
  constructor(private readonly reviews: PosSaleReviewsService) {}

  @Get('overview')
  @RequirePermission(REVIEW)
  @ApiOkResponse({ type: SaleReviewOverviewDto })
  async overview(@Query() query: SaleReviewDayQueryDto): Promise<SaleReviewOverviewDto> {
    const view = await this.reviews.overview(query.day);
    return { ...view, highFrom: view.highFrom.toFixed(2) };
  }

  @Get()
  @RequirePermission(REVIEW)
  @ApiOkResponse({ type: SaleReviewPageDto })
  async list(@Query() query: SaleReviewQueryDto): Promise<SaleReviewPageDto> {
    const page = await this.reviews.list({
      ...query,
      reviewed: query.reviewed === undefined ? undefined : query.reviewed === 'true',
    });
    return { data: page.data.map(rowDto), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @RequirePermission(REVIEW)
  @ApiOkResponse({ type: SaleReviewDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<SaleReviewDetailDto> {
    return detailDto(await this.reviews.get(id));
  }

  @Post(':id')
  @HttpCode(200)
  @RequirePermission(REVIEW)
  @ApiOkResponse({ type: SaleReviewDetailDto })
  async review(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VoidReviewBodyDto,
  ): Promise<SaleReviewDetailDto> {
    return detailDto(await this.reviews.review(ctx, id, body));
  }
}

function rowDto(row: SaleReviewRow): SaleReviewRowDto {
  return {
    ...row,
    soldAt: row.soldAt.toISOString(),
    total: row.total.toFixed(2),
    tenders: row.tenders.map((tender) => ({
      ...tender,
      amount: tender.amount.toFixed(2),
      tendered: tender.tendered?.toFixed(2) ?? null,
    })),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}

function detailDto(detail: SaleReviewDetail): SaleReviewDetailDto {
  return {
    ...rowDto(detail),
    subtotal: detail.subtotal.toFixed(2),
    discountTotal: detail.discountTotal.toFixed(2),
    approvedByName: detail.approvedByName,
    customerName: detail.customerName,
    lines: detail.lines.map((line) => ({
      ...line,
      qty: line.qty.toFixed(),
      unitPrice: line.unitPrice.toFixed(2),
      discountAmount: line.discountAmount.toFixed(2),
      total: line.total.toFixed(2),
    })),
  };
}
