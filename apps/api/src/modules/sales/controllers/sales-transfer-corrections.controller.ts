import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  TransferCorrectionDetailDto,
  TransferCorrectionFoundDto,
  TransferCorrectionHistoryDto,
  TransferCorrectionRequestDto,
} from '../dto/sales-transfer-corrections.dto';
import {
  type CorrectionHistory,
  SalesTransferCorrectionsService,
  type TransferCorrectionDetail,
} from '../services/sales-transfer-corrections.service';

const CORRECT = 'sales.transfers.correct';

const historyDto = (row: CorrectionHistory): TransferCorrectionHistoryDto => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  lines: row.lines.map((line) => ({
    ...line,
    qtyBefore: line.qtyBefore.toFixed(),
    qtyAfter: line.qtyAfter.toFixed(),
  })),
});

const detailDto = (detail: TransferCorrectionDetail): TransferCorrectionDetailDto => ({
  ...detail,
  deliveredAt: detail.deliveredAt?.toISOString() ?? null,
  transfers: detail.transfers.map((transfer) => ({
    ...transfer,
    receivedAt: transfer.receivedAt?.toISOString() ?? null,
    lines: transfer.lines.map((line) => ({
      ...line,
      movedQty: line.movedQty.toFixed(),
      qty: line.qty.toFixed(),
    })),
  })),
  corrections: detail.corrections.map(historyDto),
});

/** «Хөдөлгөөний засвар» (ADR-0314): a transfer order's moved quantities, corrected afterwards. */
@ApiTags('sales')
@Controller('sales-transfer-corrections')
export class SalesTransferCorrectionsController {
  constructor(private readonly corrections: SalesTransferCorrectionsService) {}

  /** The latest corrections, newest first. */
  @Get()
  @RequirePermission(CORRECT)
  @ApiOkResponse({ type: [TransferCorrectionHistoryDto] })
  async recent(): Promise<TransferCorrectionHistoryDto[]> {
    return (await this.corrections.recent()).map(historyDto);
  }

  /** The transferred order of a document number, among the TRANSFER pipelines only. */
  @Get('find')
  @RequirePermission(CORRECT)
  @ApiOkResponse({ type: TransferCorrectionFoundDto })
  async find(
    @CurrentUser() ctx: AuthContext,
    @Query('number') number: string,
  ): Promise<TransferCorrectionFoundDto> {
    const found = await this.corrections.find(ctx, typeof number === 'string' ? number : '');
    return { order: found ? detailDto(found) : null };
  }

  /** «Гүйлгээ хийх»: the changed quantities move as transfers of their own. */
  @Post(':orderId')
  @HttpCode(200)
  @RequirePermission(CORRECT)
  @Idempotent()
  @ApiOkResponse({ type: TransferCorrectionDetailDto })
  async post(
    @CurrentUser() ctx: AuthContext,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() body: TransferCorrectionRequestDto,
  ): Promise<TransferCorrectionDetailDto> {
    return detailDto(
      await this.corrections.post(ctx, orderId, {
        note: body.note,
        lines: body.lines.map((line) => ({
          transferId: line.transferId,
          productId: line.productId,
          expectedQty: new Decimal(line.expectedQty),
          qty: new Decimal(line.qty),
        })),
      }),
    );
  }
}
