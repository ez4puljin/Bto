import { Controller, Get, Query, UseInterceptors } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { ReportGateInterceptor } from '../../../common/reports/report-gate.interceptor';
import { RequirePermission } from '../../identity';
import { WarehouseProgressDto, WarehouseProgressQueryDto } from '../dto/warehouse-progress.dto';
import { WarehouseProgressService } from '../services/warehouse-progress.service';

/**
 * «Агуулахын борлуулалтын биелэлт» (ADR-0427): the management's view of the wholesale sales and
 * the report behind one supplier, rep, customer or category. No costs or profit in it.
 */
@ApiTags('reports')
@Controller('reports/warehouse-progress')
@UseInterceptors(ReportGateInterceptor)
export class WarehouseProgressController {
  constructor(private readonly service: WarehouseProgressService) {}

  @Get()
  @RequirePermission('reports.view')
  @ApiOkResponse({ type: WarehouseProgressDto })
  async read(@Query() query: WarehouseProgressQueryDto): Promise<WarehouseProgressDto> {
    const view = await this.service.progress(query);
    return { ...view, at: view.at.toISOString() };
  }
}
