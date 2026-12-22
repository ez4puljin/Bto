import { Controller, Get, Query, UseInterceptors } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  ReportGateInterceptor,
  UngatedReport,
} from '../../../common/reports/report-gate.interceptor';
import { type AuthContext, Authenticated, CurrentUser } from '../../identity';
import type { TillProductSales } from '../../pos';
import {
  SalesProgressDto,
  type SalesProgressProductDto,
  SalesProgressProductsDto,
  SalesProgressProductsQueryDto,
  SalesProgressQueryDto,
  SalesProgressStatusDto,
} from '../dto/sales-progress.dto';
import { SalesProgressService } from '../services/sales-progress.service';

const toProduct = (row: TillProductSales): SalesProgressProductDto => ({
  ...row,
  qty: row.qty.toFixed(3),
  net: row.net.toFixed(2),
});

/**
 * «Борлуулалтын биелэлт» (ADR-0394): the plans' progress, the tills' sales and the best sellers.
 * Every staff member may read it (owner 2026-12-23); under `/reports` so it runs on the report
 * replica, off the office's primary api.
 */
@ApiTags('store-kpi')
@Controller('reports/sales-progress')
@UseInterceptors(ReportGateInterceptor)
export class SalesProgressController {
  constructor(private readonly progress: SalesProgressService) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: SalesProgressDto })
  read(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesProgressQueryDto,
  ): Promise<SalesProgressDto> {
    return this.progress.progress(ctx, query.period);
  }

  @Get('products')
  @Authenticated()
  @ApiOkResponse({ type: SalesProgressProductsDto })
  async products(@Query() query: SalesProgressProductsQueryDto): Promise<SalesProgressProductsDto> {
    const view = await this.progress.products(query.period, query.tillId ?? null);
    return {
      ...view,
      byAmount: view.byAmount.map(toProduct),
      byQty: view.byQty.map(toProduct),
    };
  }

  /** The staff app's menu: whether the screen is this person's. */
  @Get('status')
  @Authenticated()
  @UngatedReport()
  @ApiOkResponse({ type: SalesProgressStatusDto })
  async status(@CurrentUser() ctx: AuthContext): Promise<SalesProgressStatusDto> {
    return { concerned: await this.progress.concerns(ctx) };
  }
}
