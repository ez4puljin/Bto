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
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  TransferCheckConfirmDto,
  TransferCheckCountsDto,
  TransferCheckDetailDto,
  TransferCheckListQueryDto,
  TransferCheckReturnDto,
  TransferCheckSummaryDto,
} from '../dto/sales-transfer-checks.dto';
import {
  type TransferCheckDetail,
  SalesTransferChecksService,
  type TransferCheckSummary,
} from '../services/sales-transfer-checks.service';

/**
 * The hall checks with this right; a keeper reads and confirms with it or with the picking right
 * (the service checks which side the write scope makes one, ADR-0375).
 */
const CHECK = 'sales.transfers.check';

const iso = (value: Date | null) => value?.toISOString() ?? null;

const summaryDto = (row: TransferCheckSummary): TransferCheckSummaryDto => ({
  ...row,
  deliveredAt: row.deliveredAt.toISOString(),
  countedAt: iso(row.countedAt),
  confirmedAt: iso(row.confirmedAt),
});

const detailDto = (detail: TransferCheckDetail): TransferCheckDetailDto => ({
  ...summaryDto(detail),
  transferNumbers: detail.transferNumbers,
  lines: detail.lines.map((line) => ({
    ...line,
    orderedQty: line.orderedQty.toFixed(),
    sentQty: line.sentQty.toFixed(),
    arrivedQty: line.arrivedQty?.toFixed() ?? null,
    countedAt: iso(line.countedAt),
  })),
});

/**
 * «Хөдөлгөөн тулгах» (ADR-0375): the hall's seller checks what a transfer order's warehouse sent,
 * by scan; a difference waits for that warehouse's keeper.
 */
@ApiTags('sales')
@Controller('sales-transfer-checks')
export class SalesTransferChecksController {
  constructor(private readonly checks: SalesTransferChecksService) {}

  /** The parts of the caller's halls and warehouses: a day's, or today's with every open one. */
  @Get()
  @Authenticated()
  @ApiOkResponse({ type: [TransferCheckSummaryDto] })
  async list(
    @CurrentUser() ctx: AuthContext,
    @Query() query: TransferCheckListQueryDto,
  ): Promise<TransferCheckSummaryDto[]> {
    return (await this.checks.list(ctx, query)).map(summaryDto);
  }

  @Get(':orderId/:warehouseId')
  @Authenticated()
  @ApiOkResponse({ type: TransferCheckDetailDto })
  async get(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<TransferCheckDetailDto> {
    return detailDto(await this.checks.get(ctx, orderId, warehouseId));
  }

  /** The seller's counts as they scan; a null quantity takes a count back. */
  @Put(':orderId/:warehouseId/counts')
  @RequirePermission(CHECK)
  @ApiOkResponse({ type: TransferCheckDetailDto })
  async counts(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: TransferCheckCountsDto,
  ): Promise<TransferCheckDetailDto> {
    return detailDto(
      await this.checks.saveCounts(
        ctx,
        orderId,
        warehouseId,
        body.lines.map((line) => ({
          productId: line.productId,
          qty: line.qty === null ? null : new Decimal(line.qty),
        })),
      ),
    );
  }

  /** «Батлах» of the hall: what was not scanned did not arrive. */
  @Post(':orderId/:warehouseId/submit')
  @HttpCode(200)
  @RequirePermission(CHECK)
  @Idempotent()
  @ApiOkResponse({ type: TransferCheckDetailDto })
  async submit(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
  ): Promise<TransferCheckDetailDto> {
    return detailDto(await this.checks.submit(ctx, orderId, warehouseId));
  }

  /** The keeper's confirm: the counted quantities become what moved. */
  @Post(':orderId/:warehouseId/confirm')
  @HttpCode(200)
  @Authenticated()
  @Idempotent()
  @ApiOkResponse({ type: TransferCheckDetailDto })
  async confirm(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: TransferCheckConfirmDto,
  ): Promise<TransferCheckDetailDto> {
    return detailDto(await this.checks.confirm(ctx, orderId, warehouseId, body.note));
  }

  /** The keeper sends the count back to the hall with a reason. */
  @Post(':orderId/:warehouseId/return')
  @HttpCode(200)
  @Authenticated()
  @Idempotent()
  @ApiOkResponse({ type: TransferCheckDetailDto })
  async returnCount(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('warehouseId', ParseIntPipe) warehouseId: number,
    @Body() body: TransferCheckReturnDto,
  ): Promise<TransferCheckDetailDto> {
    return detailDto(await this.checks.returnCount(ctx, orderId, warehouseId, body.reason));
  }
}
