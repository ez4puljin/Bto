import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiExcludeController,
  ApiOkResponse,
  ApiQuery,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { QpayInvoiceWire } from '@tugeel/shared/pos';
import type { Response } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { QpayInvoiceCreateDto } from '../dto/pos.dto';
import { CurrentEdge, EdgeTokenGuard } from '../guards/edge-token.guard';
import type { EdgeNode } from '../services/pos-edge-nodes.service';
import { PosQpayFlowService } from '../services/pos-qpay-flow.service';

const WIRE = { schema: { type: 'object', additionalProperties: true } } as const;

/**
 * QPay at the supermarket till (ADR-0290), as the store's edge asks for it: the edge has no QPay
 * credentials, so the centre makes, checks and cancels a till's invoice. Each answer is a
 * `QpayInvoiceWire` of @tugeel/shared/pos. `tillCode` (optional) refuses another till's invoice.
 */
@ApiTags('pos-sync')
@ApiSecurity('edge-token')
@Controller('pos/sync/qpay')
@Public()
@UseGuards(EdgeTokenGuard)
export class PosQpaySyncController {
  constructor(private readonly flow: PosQpayFlowService) {}

  /** A new invoice at QPay for the till; the same `clientId` answers the same invoice. */
  @Post('invoices')
  @HttpCode(200)
  @ApiOkResponse(WIRE)
  create(
    @CurrentEdge() node: EdgeNode,
    @Body() body: QpayInvoiceCreateDto,
  ): Promise<QpayInvoiceWire> {
    return this.flow.create(node, body);
  }

  /**
   * The till's PAID invoices no sale has used (the kiosk offers them to the next payment, like an
   * unused card charge): no QPay call.
   */
  @Get('unused')
  @ApiOkResponse({ schema: { type: 'array', items: WIRE.schema } })
  @ApiQuery({ name: 'tillCode', required: true })
  unused(
    @CurrentEdge() node: EdgeNode,
    @Query('tillCode') tillCode: string,
  ): Promise<QpayInvoiceWire[]> {
    return this.flow.unused(node, tillCode ?? '');
  }

  /** The invoice as the centre keeps it (the kiosk polls this through its edge): no QPay call. */
  @Get('invoices/:clientId')
  @ApiOkResponse(WIRE)
  @ApiQuery({ name: 'tillCode', required: false })
  status(
    @CurrentEdge() node: EdgeNode,
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Query('tillCode') tillCode?: string,
  ): Promise<QpayInvoiceWire> {
    return this.flow.status(node, clientId, tillCode || undefined);
  }

  /** The cashier's «Шалгах»: one payment check at QPay, at most every few seconds. */
  @Post('invoices/:clientId/check')
  @HttpCode(200)
  @ApiOkResponse(WIRE)
  @ApiQuery({ name: 'tillCode', required: false })
  check(
    @CurrentEdge() node: EdgeNode,
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Query('tillCode') tillCode?: string,
  ): Promise<QpayInvoiceWire> {
    return this.flow.check(node, clientId, tillCode || undefined);
  }

  /** The cashier's «Цуцлах»: an unpaid invoice is cancelled at QPay; a paid one is refused. */
  @Post('invoices/:clientId/cancel')
  @HttpCode(200)
  @ApiOkResponse(WIRE)
  @ApiQuery({ name: 'tillCode', required: false })
  cancel(
    @CurrentEdge() node: EdgeNode,
    @Param('clientId', ParseUUIDPipe) clientId: string,
    @Query('tillCode') tillCode?: string,
  ): Promise<QpayInvoiceWire> {
    return this.flow.cancel(node, clientId, tillCode || undefined);
  }
}

/**
 * QPay's callback (ADR-0290): the invoice's secret token in the path, nothing else read. It only
 * starts a payment check; a payment is never taken from the callback itself. An unknown token is
 * 404 with nothing said. Not in the published contract: no Bto client calls it.
 */
@ApiExcludeController()
@Controller('pos/qpay/callback')
export class PosQpayCallbackController {
  constructor(private readonly flow: PosQpayFlowService) {}

  @Get(':token')
  @Public()
  async callbackGet(@Param('token') token: string, @Res() response: Response): Promise<void> {
    await this.answer(token, response);
  }

  @Post(':token')
  @Public()
  @HttpCode(200)
  async callbackPost(@Param('token') token: string, @Res() response: Response): Promise<void> {
    await this.answer(token, response);
  }

  private async answer(token: string, response: Response): Promise<void> {
    const answer = await this.flow.onCallback(token);
    if (answer === null) {
      response.status(404).type('text/plain').send('not found');
      return;
    }
    response.status(200).type('text/plain').send(answer);
  }
}
