import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  MinOrderResultDto,
  type PlanFiguresDto,
  PlanCopyResultDto,
  PlanMonthDto,
  PlanMonthQueryDto,
  PlanSetDto,
  PlanSetResultDto,
} from '../dto/purchase-plans.dto';
import {
  assertMonth,
  businessMonth,
  type PlanRow,
  PurchasePlansService,
} from '../services/purchase-plans.service';
import { MANAGE, PRICES } from '../services/support';

const money = (value: Decimal) => value.toFixed(2);
const figures = (
  row: Omit<PlanRow, 'supplierId' | 'supplierCode' | 'supplierName' | 'minOrder'>,
): PlanFiguresDto => ({
  plan: row.plan === null ? null : money(row.plan),
  received: money(row.received),
  ordered: money(row.ordered),
  total: money(row.total),
  receivedPct: row.receivedPct === null ? null : row.receivedPct.toFixed(1),
  totalPct: row.totalPct === null ? null : row.totalPct.toFixed(1),
});

/**
 * «Худалдан авалтын төлөвлөгөө» (ADR-0259): price readers see a month's plans and their
 * fulfilment; managers enter them and copy last month's.
 */
@ApiTags('procurement')
@Controller('procurement/plans')
export class PurchasePlansController {
  constructor(private readonly plans: PurchasePlansService) {}

  @Get()
  @RequirePermission(PRICES)
  @ApiOkResponse({ type: PlanMonthDto })
  async month(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PlanMonthQueryDto,
  ): Promise<PlanMonthDto> {
    const page = await this.plans.month(ctx, query.month ?? businessMonth(), query.supplierId);
    return {
      month: page.month,
      rows: page.rows.map((row) => ({
        supplierId: row.supplierId,
        supplierCode: row.supplierCode,
        supplierName: row.supplierName,
        ...figures(row),
        minOrder: row.minOrder === null ? null : money(row.minOrder),
      })),
      totals: figures(page.totals),
      canEdit: page.canEdit,
    };
  }

  @Put(':month/suppliers/:supplierId')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: PlanSetResultDto })
  async set(
    @CurrentUser() ctx: AuthContext,
    @Param('month') month: string,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: PlanSetDto,
  ): Promise<PlanSetResultDto> {
    assertMonth(month);
    const result = await this.plans.set(
      ctx,
      supplierId,
      month,
      body.amount === null ? null : new Decimal(body.amount),
    );
    return { ...result, plan: result.plan === null ? null : money(result.plan) };
  }

  /** A supplier's smallest order, MNT (ADR-0264); null or 0 removes it. */
  @Put('suppliers/:supplierId/min-order')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: MinOrderResultDto })
  async setMinOrder(
    @CurrentUser() ctx: AuthContext,
    @Param('supplierId', ParseIntPipe) supplierId: number,
    @Body() body: PlanSetDto,
  ): Promise<MinOrderResultDto> {
    const result = await this.plans.setMinOrder(
      ctx,
      supplierId,
      body.amount === null ? null : new Decimal(body.amount),
    );
    return { supplierId, minOrder: result.minOrder === null ? null : money(result.minOrder) };
  }

  /** «Хуулах»: last month's plans into this month where none is entered yet. */
  @Post(':month/copy-previous')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: PlanCopyResultDto })
  copy(@CurrentUser() ctx: AuthContext, @Param('month') month: string): Promise<PlanCopyResultDto> {
    return this.plans.copyPrevious(ctx, month);
  }
}
