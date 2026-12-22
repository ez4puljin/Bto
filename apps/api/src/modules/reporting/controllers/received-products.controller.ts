import { Body, Controller, Get, HttpCode, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { PageQueryDto } from '../../../common/pagination/page';
import {
  ReportGateInterceptor,
  UngatedReport,
} from '../../../common/reports/report-gate.interceptor';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  ReceivedPdfListDto,
  ReceivedPdfRequestDto,
  ReceivedProductsQueryDto,
  ReceivedProductsReportDto,
  ReceivedReceiptsQueryDto,
  ReceivedReceiptsReportDto,
} from '../dto/received-products.dto';
import { ReceivedProductsService } from '../services/received-products.service';

/**
 * «Агуулахад буусан бараа» (owner 2026-12-21): the products received in a period with their
 * picture, code and warehouse price; the web draws the PDF sent to customers from it. Since
 * 2026-12-23 the PDF is made of ticked receipts and every download is kept. No costs.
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

  /** The period's receipts: where, who received them, where their prices stand. */
  @Get('receipts')
  @RequirePermission('reports.view')
  @ApiOkResponse({ type: ReceivedReceiptsReportDto })
  receipts(@Query() query: ReceivedReceiptsQueryDto): Promise<ReceivedReceiptsReportDto> {
    return this.received.receipts(query);
  }

  /** Who downloaded the PDFs, when and with which conditions. */
  @Get('pdfs')
  @UngatedReport()
  @RequirePermission('reports.view')
  @ApiOkResponse({ type: ReceivedPdfListDto })
  async pdfs(@Query() query: PageQueryDto): Promise<ReceivedPdfListDto> {
    const page = await this.received.pdfs(query.cursor, query.limit);
    return {
      ...page,
      data: page.data.map((pdf) => ({ ...pdf, downloadedAt: pdf.downloadedAt.toISOString() })),
    };
  }

  @Post('pdfs')
  @UngatedReport()
  @HttpCode(204)
  @RequirePermission('reports.view')
  @Idempotent()
  @ApiNoContentResponse()
  async recordPdf(
    @CurrentUser() ctx: AuthContext,
    @Body() body: ReceivedPdfRequestDto,
  ): Promise<void> {
    await this.received.recordPdf(ctx, body);
  }
}
