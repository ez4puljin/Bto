import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  HallSkipsRequestDto,
  HallSkipsResultDto,
  StockOutChargeRequestDto,
  StockOutChargeResultDto,
  StockOutOrderRequestDto,
  StockOutOrderResultDto,
  StockOutRulesDto,
  StockOutRulesRequestDto,
  StockOutStaffDto,
} from '../dto/stock-outs.dto';
import { PosHallOrdersService } from '../services/pos-hall-orders.service';
import { PosStockOutsService } from '../services/pos-stock-outs.service';

const CHARGE = 'pos.stockouts.charge';

/**
 * «Тасарсан бараа» at the halls (ADR-0337): the peak hours and restock deadline of each hall
 * (`pos.manage`), and the outages charged to the staff chosen by hand (`pos.stockouts.charge`).
 */
@ApiTags('pos')
@Controller('pos/stock-outs')
export class PosStockOutsController {
  constructor(
    private readonly stockOuts: PosStockOutsService,
    private readonly hallOrders: PosHallOrdersService,
  ) {}

  /** «Захиалга үүсгэх»: the ticked outages of one hall onto one order of its transfer pipeline. */
  @Post('orders')
  @RequirePermission('pos.stockouts.order')
  @Idempotent()
  @HttpCode(200)
  @ApiOkResponse({ type: StockOutOrderResultDto })
  order(
    @CurrentUser() ctx: AuthContext,
    @Body() body: StockOutOrderRequestDto,
  ): Promise<StockOutOrderResultDto> {
    return this.hallOrders.orderStockOuts(
      ctx,
      body.warehouseId,
      body.lines.map((line) => ({ productId: line.productId, qty: new Decimal(line.qty) })),
    );
  }

  /** «Заалд гаргахгүй» on «Заалд гараагүй» (ADR-0390), and back. */
  @Post('hall-skips')
  @RequirePermission('pos.stockouts.order')
  @Idempotent()
  @HttpCode(200)
  @ApiOkResponse({ type: HallSkipsResultDto })
  async hallSkips(
    @CurrentUser() ctx: AuthContext,
    @Body() body: HallSkipsRequestDto,
  ): Promise<HallSkipsResultDto> {
    return { changed: await this.stockOuts.setHallSkips(ctx, body.productIds, body.skip) };
  }

  @Get('rules')
  @Authenticated()
  @ApiOkResponse({ type: [StockOutRulesDto] })
  rules(): Promise<StockOutRulesDto[]> {
    return this.stockOuts.rules();
  }

  @Put('rules/:warehouseId')
  @RequirePermission('pos.manage')
  @ApiOkResponse({ type: [StockOutRulesDto] })
  async setRules(
    @CurrentUser() ctx: AuthContext,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: StockOutRulesRequestDto,
  ): Promise<StockOutRulesDto[]> {
    await this.stockOuts.setRules(ctx, warehouseId, {
      peakWindows: body.peakWindows,
      restockHours: body.restockHours ?? null,
    });
    return this.stockOuts.rules();
  }

  @Get('staff')
  @RequirePermission(CHARGE)
  @ApiOkResponse({ type: [StockOutStaffDto] })
  staff(): Promise<StockOutStaffDto[]> {
    return this.stockOuts.staff();
  }

  @Post('charges')
  @RequirePermission(CHARGE)
  @Idempotent()
  @HttpCode(200)
  @ApiOkResponse({ type: StockOutChargeResultDto })
  async charge(
    @CurrentUser() ctx: AuthContext,
    @Body() body: StockOutChargeRequestDto,
  ): Promise<StockOutChargeResultDto> {
    return { ids: await this.stockOuts.charge(ctx, body) };
  }

  @Post('charges/:id/cancel')
  @RequirePermission(CHARGE)
  @Idempotent()
  @HttpCode(204)
  async cancel(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.stockOuts.cancel(ctx, id);
  }
}
