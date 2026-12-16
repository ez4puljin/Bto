import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  ErkhetStockOverviewDto,
  ErkhetStockRowsPageDto,
  ErkhetStockRowsQueryDto,
  ErkhetStockStartDto,
  StartErkhetStockRunDto,
  toStockOverviewDto,
  toStockStartDto,
} from '../dto/erkhet-stock.dto';
import { ErkhetStockService } from '../services/erkhet-stock.service';

const READ = 'erkhet.sync.read';
const SETTINGS = 'erkhet.settings.manage';

/**
 * «Барааны үлдэгдлийн тулгалт» (ADR-0370): Bto's opening stock held against Erkhet's closing stock
 * of the opening day, per location. No route here reaches Erkhet: a run is the worker's. Starting
 * one may post opening adjustments, so it asks the settings right.
 */
@ApiTags('erkhet')
@Controller('erkhet/stock')
export class ErkhetStockController {
  constructor(private readonly stock: ErkhetStockService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: ErkhetStockOverviewDto })
  async overview(): Promise<ErkhetStockOverviewDto> {
    return toStockOverviewDto(await this.stock.overview());
  }

  @Get('rows')
  @RequirePermission(READ)
  @ApiOkResponse({ type: ErkhetStockRowsPageDto })
  async rows(@Query() query: ErkhetStockRowsQueryDto): Promise<ErkhetStockRowsPageDto> {
    return (await this.stock.rows(query)) ?? { runId: null, total: 0, data: [] };
  }

  @Post('runs')
  @HttpCode(200)
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: ErkhetStockStartDto })
  async start(
    @CurrentUser() ctx: AuthContext,
    @Body() body: StartErkhetStockRunDto,
  ): Promise<ErkhetStockStartDto> {
    return toStockStartDto(await this.stock.start(ctx, body));
  }
}
