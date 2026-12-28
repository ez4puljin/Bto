import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Public } from '../../../common/auth/public.decorator';
import { systemActor } from '../../identity';
import type { RelayClaimResponse } from '@tugeel/shared/mn';
import { Decimal } from '@tugeel/shared/money';
import type {
  ApprovalCodeConsumedWire,
  ApprovalCodeIssuedWire,
  CashierPinChangedWire,
  CreditCheckResponseWire,
  CustomerFeedResponseWire,
  LoyaltyFeedResponseWire,
  SnapshotResponseWire,
  VoucherFeedResponseWire,
} from '@tugeel/shared/pos';
import {
  ApprovalCodeConsumeDto,
  ApprovalCodeIssueDto,
  CashierPinChangeDto,
  CreditCheckDto,
  HeartbeatDto,
  HeartbeatResponseDto,
  SnapshotQueryDto,
  SyncBatchDto,
  SyncResponseDto,
} from '../dto/pos.dto';
import {
  EbarimtRelayResultDto,
  EbarimtRelayResultResponseDto,
  EbarimtRelayService,
  EbarimtRelayClaimDto,
} from '../../ebarimt';
import { CurrentEdge, EdgeTokenGuard } from '../guards/edge-token.guard';
import { PosAcceptService } from '../services/pos-accept.service';
import { PosApprovalCodesService } from '../services/pos-approval-codes.service';
import { PosCashiersService } from '../services/pos-cashiers.service';
import { PosCustomersService } from '../services/pos-customers.service';
import { PosLoyaltyService } from '../services/pos-loyalty.service';
import { PosVouchersService } from '../services/pos-vouchers.service';
import { type EdgeNode, PosEdgeNodesService } from '../services/pos-edge-nodes.service';
import { PosReturnReceiptsService } from '../services/pos-return-receipts.service';
import { PosSettingsService } from '../services/pos-settings.service';
import { PosSnapshotService } from '../services/pos-snapshot.service';
import { outcomeDto, settingsDto } from './mappers';
import { toSyncEvent } from './to-docs';

/**
 * What the store's edge calls (ADR-0063 #4): `@Public()` for the staff guard, the node's own token
 * for this guard. Documents are applied in the order sent, each in its own transaction; a batch
 * whose document fails for a reason the edge can cure by waiting is answered with that error, and
 * the edge sends the batch again (applied documents answer DUPLICATE then).
 */
@ApiTags('pos-sync')
@ApiSecurity('edge-token')
@Controller('pos/sync')
@Public()
@UseGuards(EdgeTokenGuard)
export class PosSyncController {
  constructor(
    private readonly accept: PosAcceptService,
    private readonly nodes: PosEdgeNodesService,
    private readonly settings: PosSettingsService,
    private readonly snapshots: PosSnapshotService,
    private readonly customers: PosCustomersService,
    private readonly vouchers: PosVouchersService,
    private readonly loyalty: PosLoyaltyService,
    private readonly relay: EbarimtRelayService,
    private readonly returnReceipts: PosReturnReceiptsService,
    private readonly approvalCodes: PosApprovalCodesService,
    private readonly cashiers: PosCashiersService,
  ) {}

  /**
   * ADR-0360: a cashier's own new PIN, typed at a till of this edge with the old one; the centre
   * checks the old PIN again and keeps the new hash, which reaches the edges in the next snapshot.
   * `POS_PIN_INVALID` / `POS_CASHIER_LOCKED` / `POS_PIN_WEAK` / `POS_CASHIER_INACTIVE` otherwise.
   */
  @Post('cashier-pin')
  @HttpCode(200)
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async changeCashierPin(
    @CurrentEdge() node: EdgeNode,
    @Body() body: CashierPinChangeDto,
  ): Promise<CashierPinChangedWire> {
    const changed = await this.cashiers.changeOwnPin(node, body);
    return { pinSetAt: changed.pinSetAt.toISOString() };
  }

  /**
   * ADR-0270: a code typed at a till for a void, taken once; answers whose it was, or
   * `POS_APPROVAL_CODE_INVALID`. `ApprovalCodeConsumedWire` of @tugeel/shared/pos.
   */
  @Post('approval-codes/consume')
  @HttpCode(200)
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  consumeApprovalCode(
    @CurrentEdge() node: EdgeNode,
    @Body() body: ApprovalCodeConsumeDto,
  ): Promise<ApprovalCodeConsumedWire> {
    return this.approvalCodes.consume(node, body);
  }

  /**
   * ADR-0294: a senior cashier's one-minute code in force, for the till's own menu; `FORBIDDEN`
   * for anyone not shown codes. `ApprovalCodeIssuedWire` of @tugeel/shared/pos.
   */
  @Post('approval-codes/issue')
  @HttpCode(200)
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async issueApprovalCode(@Body() body: ApprovalCodeIssueDto): Promise<ApprovalCodeIssuedWire> {
    const view = await this.approvalCodes.currentForTill(body.userId);
    return {
      code: view.code,
      expiresAt: view.expiresAt.toISOString(),
      serverTime: view.serverTime.toISOString(),
    };
  }

  /**
   * The customers a till may charge (ADR-0109), apart from the snapshot so a balance moving does
   * not resend the catalog; `CustomerFeedResponseWire` of @tugeel/shared/pos.
   */
  @Get('customers')
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async customerFeed(@Query() query: SnapshotQueryDto): Promise<CustomerFeedResponseWire> {
    const feed = await this.customers.feed();
    return query.since === feed.version
      ? { changed: false, version: feed.version }
      : { changed: true, feed };
  }

  /** The credit check before a till's credit sale, under the customer's lock; writes nothing. */
  /**
   * The codes a till may take (ADR-0110), apart from the snapshot like the customers;
   * `VoucherFeedResponseWire` of @tugeel/shared/pos.
   */
  @Get('vouchers')
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async voucherFeed(@Query() query: SnapshotQueryDto): Promise<VoucherFeedResponseWire> {
    const feed = await this.vouchers.feed();
    return query.since === feed.version
      ? { changed: false, version: feed.version }
      : { changed: true, feed };
  }

  /**
   * The bonus card's members and tiers (ADR-0112), apart from the snapshot like the customers;
   * `LoyaltyFeedResponseWire` of @tugeel/shared/pos.
   */
  @Get('loyalty')
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async loyaltyFeed(@Query() query: SnapshotQueryDto): Promise<LoyaltyFeedResponseWire> {
    const feed = await this.loyalty.feed();
    return query.since === feed.version
      ? { changed: false, version: feed.version }
      : { changed: true, feed };
  }

  @Post('credit-check')
  @HttpCode(200)
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  creditCheck(@Body() body: CreditCheckDto): Promise<CreditCheckResponseWire> {
    return this.customers.check(
      body.customerId,
      new Decimal(body.amount),
      new Decimal(body.pendingOnEdge),
    );
  }

  /**
   * What the edge sells from (ADR-0067): the whole snapshot, or only its version when `since`
   * already names it. The shape is `SnapshotResponseWire` of @tugeel/shared/pos.
   */
  @Get('snapshot')
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async snapshot(
    @CurrentEdge() node: EdgeNode,
    @Query() query: SnapshotQueryDto,
  ): Promise<SnapshotResponseWire> {
    const snapshot = await this.snapshots.forNode(node);
    await this.nodes.touchPull(node.id, snapshot.version);
    return query.since === snapshot.version
      ? {
          changed: false,
          version: snapshot.version,
          ...(snapshot.expiryOffers?.length ? { generatedAt: snapshot.generatedAt } : {}),
        }
      : { changed: true, snapshot };
  }

  @Post('events')
  @HttpCode(200)
  @ApiOkResponse({ type: SyncResponseDto })
  async events(
    @CurrentEdge() node: EdgeNode,
    @Body() body: SyncBatchDto,
  ): Promise<SyncResponseDto> {
    const actor = systemActor(`edge:${node.code}`);
    const events = body.events.map(toSyncEvent);
    const results = [];
    for (const event of events) {
      results.push(outcomeDto(await this.accept.applyEvent(node, actor, event)));
    }
    await this.nodes.touchPush(node.id);
    return { results, serverTime: new Date().toISOString() };
  }

  /**
   * ADR-0185: the wholesale e-Barimt relay. The centre cannot call the store, so the edge asks:
   * one receipt operation (ISSUE or CANCEL) for the store PosAPI, or none. The row is SENDING for
   * this node from here on; `RelayClaimResponse` of @tugeel/shared/mn.
   */
  @Post('ebarimt/claim')
  @HttpCode(200)
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  async ebarimtClaim(
    @CurrentEdge() node: EdgeNode,
    @Body() body: EbarimtRelayClaimDto,
  ): Promise<RelayClaimResponse> {
    const actor = systemActor(`edge:${node.code}`);
    // ADR-0417: the office returns' corrections join the list as soon as they can.
    await this.returnReceipts.sweep(actor);
    const operation = await this.relay.claim({ id: node.id, code: node.code }, actor, {
      replaces: body?.replaces === true,
    });
    return { operation };
  }

  /**
   * What the store PosAPI answered to a claimed operation, repeated by the edge until acknowledged
   * (idempotent by receipt and attempt). The body may carry the lottery and the QR data: they go
   * to the api's memory for one print and are never stored or logged (ADR-0185 #6).
   */
  @Post('ebarimt/result')
  @HttpCode(200)
  @ApiOkResponse({ type: EbarimtRelayResultResponseDto })
  async ebarimtResult(
    @CurrentEdge() node: EdgeNode,
    @Body() body: EbarimtRelayResultDto,
  ): Promise<EbarimtRelayResultResponseDto> {
    const applied = await this.relay.result(
      { id: node.id, code: node.code },
      systemActor(`edge:${node.code}`),
      {
        receiptId: body.receiptId,
        attempt: body.attempt,
        op: body.op,
        outcome: body.outcome,
        ddtd: body.ddtd ?? null,
        posapiDate: body.posapiDate ?? null,
        merchantTin: body.merchantTin ?? null,
        merchantName: body.merchantName ?? null,
        errorCode: body.errorCode ?? null,
        message: body.message ?? null,
        lottery: body.lottery ?? null,
        qrData: body.qrData ?? null,
      },
    );
    return { acknowledged: true, applied };
  }

  @Post('heartbeat')
  @HttpCode(200)
  @ApiOkResponse({ type: HeartbeatResponseDto })
  async heartbeat(
    @CurrentEdge() node: EdgeNode,
    @Body() body: HeartbeatDto,
  ): Promise<HeartbeatResponseDto> {
    await this.nodes.heartbeat(node.id, {
      appVersion: body.appVersion ?? null,
      backlog: body.backlog,
      clockSkewMs: body.clockSkewMs ?? null,
      snapshotVersion: body.snapshotVersion ?? null,
      ...(body.posapi
        ? {
            posapi: {
              version: body.posapi.version ?? null,
              lastSentDate: body.posapi.lastSentDate ?? null,
              leftLotteries: body.posapi.leftLotteries ?? null,
              checkedAt: new Date(body.posapi.checkedAt),
              error: body.posapi.error ?? null,
            },
          }
        : {}),
    });
    return {
      edgeNodeId: node.id,
      code: node.code,
      serverTime: new Date().toISOString(),
      settings: settingsDto(await this.settings.get()),
    };
  }
}
