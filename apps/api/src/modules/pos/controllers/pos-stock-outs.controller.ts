import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  StockOutChargeRequestDto,
  StockOutChargeResultDto,
  StockOutRulesDto,
  StockOutRulesRequestDto,
  StockOutStaffDto,
} from '../dto/stock-outs.dto';
import { PosStockOutsService } from '../services/pos-stock-outs.service';

const CHARGE = 'pos.stockouts.charge';

/**
 * «Тасарсан бараа» at the halls (ADR-0337): the peak hours and restock deadline of each hall
 * (`pos.manage`), and the outages charged to the staff chosen by hand (`pos.stockouts.charge`).
 */
@ApiTags('pos')
@Controller('pos/stock-outs')
export class PosStockOutsController {
  constructor(private readonly stockOuts: PosStockOutsService) {}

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
