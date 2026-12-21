import { Controller, Get, Query, UseInterceptors } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ReportGateInterceptor } from '../../../common/reports/report-gate.interceptor';
import { RequirePermission } from '../../identity';
import { ReceivedProductsQueryDto, ReceivedProductsReportDto } from '../dto/received-products.dto';
import { ReceivedProductsService } from '../services/received-products.service';

/**
 * «Агуулахад буусан бараа» (owner 2026-12-21): the products received in a period with their
 * picture, code and warehouse price; the web draws the PDF sent to customers from it. No costs.
 */
@ApiTags('reports')
@Controller('reports/received-products')
@UseInterceptors(ReportGateInterceptor)
export class ReceivedProductsController {
  constructor(private readonly received: ReceivedProductsService) {}

  @Get()
  @RequirePermission('reports.view')
  @ApiOkResponse({ type: ReceivedProductsReportDto })
  list(@Query() query: ReceivedProductsQueryDto): Promise<ReceivedProductsReportDto> {
    return this.received.report(query);
  }
}
