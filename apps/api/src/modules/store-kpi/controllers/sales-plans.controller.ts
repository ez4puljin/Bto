import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Permission } from '@tugeel/shared/auth';
import { AppError } from '../../../common/errors/app-error';
import { type AuthContext, Authenticated, CurrentUser, RequirePermission } from '../../identity';
import {
  SalesPlanMonthDto,
  SalesPlanMonthQueryDto,
  SalesPlanPlacesRequestDto,
  SalesPlanRequestDto,
  SalesPlanSeriesDto,
  SalesPlanSeriesQueryDto,
} from '../dto/sales-plans.dto';
import { type SalesPlanMonth, SalesPlansService } from '../services/sales-plans.service';

const VIEW = 'pos.plans.view' satisfies Permission;
const MANAGE = 'pos.plans.manage' satisfies Permission;

/** Whoever types the plans sees them too. */
function assertViewer(ctx: AuthContext): void {
  if (ctx.permissions.has(VIEW) || ctx.permissions.has(MANAGE)) return;
  throw new AppError('FORBIDDEN', 'the sales plans need pos.plans.view', { permission: VIEW });
}

const toMonth = (month: SalesPlanMonth): SalesPlanMonthDto => ({
  ...month,
  places: month.places.map((place) => ({
    ...place,
    entries: place.entries.map((entry) => ({
      ...entry,
      plan: entry.plan && {
        ...entry.plan,
        approvedAt: entry.plan.approvedAt?.toISOString() ?? null,
      },
    })),
  })),
});

/** «Борлуулалтын төлөвлөгөө» (ADR-0386): the tills' sales plans, their progress and their chart. */
@ApiTags('store-kpi')
@Controller('store-kpi/sales-plans')
export class SalesPlansController {
  constructor(private readonly plans: SalesPlansService) {}

  /** `pos.plans.view` or `manage`, as the chart below. */
  @Get()
  @Authenticated()
  @ApiOkResponse({ type: SalesPlanMonthDto })
  async month(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesPlanMonthQueryDto,
  ): Promise<SalesPlanMonthDto> {
    assertViewer(ctx);
    return toMonth(await this.plans.month(query.month));
  }

  @Get('series')
  @Authenticated()
  @ApiOkResponse({ type: SalesPlanSeriesDto })
  async series(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesPlanSeriesQueryDto,
  ): Promise<SalesPlanSeriesDto> {
    assertViewer(ctx);
    return { points: await this.plans.series({ ...query, userId: query.userId ?? null }) };
  }

  @Put()
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: SalesPlanMonthDto })
  async save(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesPlanRequestDto,
  ): Promise<SalesPlanMonthDto> {
    return toMonth(
      await this.plans.save(ctx, {
        ...body,
        userId: body.userId ?? null,
        reason: body.reason ?? null,
      }),
    );
  }

  @Put('places')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: SalesPlanMonthDto })
  async savePlaces(
    @CurrentUser() ctx: AuthContext,
    @Query() query: SalesPlanMonthQueryDto,
    @Body() body: SalesPlanPlacesRequestDto,
  ): Promise<SalesPlanMonthDto> {
    await this.plans.savePlaces(ctx, body.places);
    return toMonth(await this.plans.month(query.month));
  }
}
