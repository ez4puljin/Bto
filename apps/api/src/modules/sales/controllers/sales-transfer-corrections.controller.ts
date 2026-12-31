import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  TransferCorrectionDetailDto,
  TransferCorrectionFoundDto,
  TransferCorrectionHistoryDto,
  TransferCorrectionRequestDto,
  TransferCorrectionRequestLineDto,
  TransferDocumentQueryDto,
  TransferDocumentRequestDto,
} from '../dto/sales-transfer-corrections.dto';
import { READ } from '../services/sales-access.service';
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
      orderedQty: line.orderedQty.toFixed(),
      movedQty: line.movedQty.toFixed(),
      qty: line.qty.toFixed(),
    })),
  })),
  corrections: detail.corrections.map(historyDto),
});

const lineOf = (line: TransferCorrectionRequestLineDto) => ({
  transferId: line.transferId,
  productId: line.productId,
  expectedQty: new Decimal(line.expectedQty),
  qty: new Decimal(line.qty),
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

  /** The orders of a movement document with what they hold now and their history (ADR-0432). */
  @Get('document')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [TransferCorrectionDetailDto] })
  async document(
    @CurrentUser() ctx: AuthContext,
    @Query() query: TransferDocumentQueryDto,
  ): Promise<TransferCorrectionDetailDto[]> {
    const ids = query.orderIds.split(',').map((id) => Number.parseInt(id, 10));
    return (await this.corrections.documents(ctx, ids)).map(detailDto);
  }

  /** A movement document edited in place: every order's changed quantities, or none of them. */
  @Post('document')
  @HttpCode(200)
  @RequirePermission(CORRECT)
  @Idempotent()
  @ApiOkResponse({ type: [TransferCorrectionDetailDto] })
  async postDocument(
    @CurrentUser() ctx: AuthContext,
    @Body() body: TransferDocumentRequestDto,
  ): Promise<TransferCorrectionDetailDto[]> {
    const edited = await this.corrections.postDocument(ctx, {
      note: body.note,
      lines: body.lines.map((line) => ({ orderId: line.orderId, ...lineOf(line) })),
    });
    return edited.map(detailDto);
  }

  /** The changed quantities of one order's transfers, edited in place (ADR-0432). */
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
        lines: body.lines.map(lineOf),
      }),
    );
  }
}
