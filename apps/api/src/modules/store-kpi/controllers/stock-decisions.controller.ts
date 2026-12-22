import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Permission } from '@tugeel/shared/auth';
import { ReportGateInterceptor } from '../../../common/reports/report-gate.interceptor';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import { PosOverstockService } from '../../pos';
import {
  MyStockChargeDto,
  MyStockChargesQueryDto,
  OverstockQueryDto,
  OverstockReportDto,
  StockDecisionMonthDto,
  StockDecisionMonthQueryDto,
  StockDecisionRequestDto,
  StockDecisionResultDto,
  StockLiablePersonDto,
} from '../dto/stock-decisions.dto';
import { StockDecisionsService } from '../services/stock-decisions.service';

const DECIDE = 'pos.stockouts.charge' satisfies Permission;

/** The floor organiser's decisions on the halls' outages and overstock (ADR-0395). */
@ApiTags('store-kpi')
@Controller('store-kpi/stock-decisions')
export class StockDecisionsController {
  constructor(private readonly decisions: StockDecisionsService) {}

  @Post()
  @RequirePermission(DECIDE)
  @Idempotent()
  @HttpCode(200)
  @ApiOkResponse({ type: StockDecisionResultDto })
  decide(
    @CurrentUser() ctx: AuthContext,
    @Body() body: StockDecisionRequestDto,
  ): Promise<StockDecisionResultDto> {
    return this.decisions.decide(ctx, { ...body, note: body.note ?? null });
  }

  @Post(':id/cancel')
  @RequirePermission(DECIDE)
  @Idempotent()
  @HttpCode(204)
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.decisions.cancel(ctx, id);
  }

  @Get()
  @RequirePermission(DECIDE)
  @ApiOkResponse({ type: StockDecisionMonthDto })
  async month(@Query() query: StockDecisionMonthQueryDto): Promise<StockDecisionMonthDto> {
    const month = await this.decisions.month(query.month, query.charged ?? true);
    return {
      ...month,
      rows: month.rows.map((row) => ({ ...row, decidedAt: row.decidedAt.toISOString() })),
    };
  }

  /** What the caller was charged this month, for «Миний KPI» in the staff app. */
  @Get('mine')
  @Authenticated()
  @ApiOkResponse({ type: [MyStockChargeDto] })
  async mine(
    @CurrentUser() ctx: AuthContext,
    @Query() query: MyStockChargesQueryDto,
  ): Promise<MyStockChargeDto[]> {
    const rows = await this.decisions.mine(ctx, query.month);
    return rows.map((row) => ({ ...row, decidedAt: row.decidedAt.toISOString() }));
  }

  /** Whoever the stock KPI is measured for, with what is left of it this month. */
  @Get('people')
  @RequirePermission(DECIDE)
  @ApiOkResponse({ type: [StockLiablePersonDto] })
  people(): Promise<StockLiablePersonDto[]> {
    return this.decisions.people();
  }
}

/** «Илүү нөөц» (ADR-0395); under `/reports` so it runs on the report replica. */
@ApiTags('store-kpi')
@Controller('reports/overstock')
@UseInterceptors(ReportGateInterceptor)
export class OverstockController {
  constructor(private readonly overstock: PosOverstockService) {}

  @Get()
  @RequirePermission(DECIDE)
  @ApiOkResponse({ type: OverstockReportDto })
  async read(@Query() query: OverstockQueryDto): Promise<OverstockReportDto> {
    const report = await this.overstock.report(query);
    return {
      nextOffset: report.nextOffset,
      halls: report.halls.map((hall) => ({ ...hall, amount: hall.amount.toFixed(2) })),
      rows: report.rows.map(({ arrivalId: _, ...row }) => ({
        ...row,
        onHand: row.onHand.toFixed(3),
        soldPerDay: row.soldPerDay.toFixed(3),
        excess: row.excess.toFixed(3),
        amount: row.amount?.toFixed(2) ?? null,
      })),
    };
  }
}
