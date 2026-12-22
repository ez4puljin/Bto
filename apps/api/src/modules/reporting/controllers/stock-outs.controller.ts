import { Controller, Get, Query, UseInterceptors } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ReportGateInterceptor } from '../../../common/reports/report-gate.interceptor';
import { Authenticated } from '../../identity';
import {
  HallUnsentQueryDto,
  HallUnsentReportDto,
  StockOutChargesDto,
  StockOutChargesQueryDto,
  StockOutReportDto,
  StockOutsQueryDto,
} from '../dto/stock-outs.dto';
import { HallUnsentService } from '../services/hall-unsent.service';
import { StockOutsService } from '../services/stock-outs.service';

/**
 * «Тасарсан бараа» (ADR-0334): what ran out at a product's home warehouse or a hall, and for how
 * long. Read by every user like the stock and the low-stock list (no costs); under `/reports` so it
 * runs on the report replica, off the office's primary api.
 */
@ApiTags('reports')
@Controller('reports/stock-outs')
@UseInterceptors(ReportGateInterceptor)
export class StockOutsController {
  constructor(
    private readonly stockOuts: StockOutsService,
    private readonly hallUnsent: HallUnsentService,
  ) {}

  @Get()
  @Authenticated()
  @ApiOkResponse({ type: StockOutReportDto })
  list(@Query() query: StockOutsQueryDto): Promise<StockOutReportDto> {
    return this.stockOuts.report(query);
  }

  /** «Заалд гараагүй» (ADR-0390): in stock at home, never held by a hall. */
  @Get('unsent')
  @Authenticated()
  @ApiOkResponse({ type: HallUnsentReportDto })
  unsent(@Query() query: HallUnsentQueryDto): Promise<HallUnsentReportDto> {
    return this.hallUnsent.report(query);
  }

  /** «Хариуцлага» (ADR-0337): the halls' outages charged to staff over the last days. */
  @Get('charges')
  @Authenticated()
  @ApiOkResponse({ type: StockOutChargesDto })
  charges(@Query() query: StockOutChargesQueryDto): Promise<StockOutChargesDto> {
    return this.stockOuts.charges(query);
  }
}
