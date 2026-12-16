import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  CreditReviewDto,
  DayCountDto,
  DayCountsQueryDto,
  HandoverRequestDto,
  ShiftCloseAtCentreDto,
  PosAttentionDto,
  RejectionListQueryDto,
  RejectionPageDto,
  ResolveShortfallDto,
  SaleDeletedDto,
  SaleDeleteDto,
  SaleDetailDto,
  SaleListQueryDto,
  SalePageDto,
  SaleSummaryQueryDto,
  SalesSummaryDto,
  ShiftDto,
  ShiftListQueryDto,
  ShiftPageDto,
  ShortfallDto,
  ShortfallListQueryDto,
  ShortfallPageDto,
  SyncOutcomeDto,
  ApprovalCodeDto,
  VoidDetailDto,
  VoidListQueryDto,
  VoidPageDto,
  VoidReviewBodyDto,
  VoidReviewPageDto,
  VoidReviewQueryDto,
} from '../dto/pos.dto';
import { PosApprovalCodesService } from '../services/pos-approval-codes.service';
import { PosDayCountsService } from '../services/pos-day-counts.service';
import { PosQueryService } from '../services/pos-query.service';
import { PosReplayService } from '../services/pos-replay.service';
import { PosSaleDeletionsService } from '../services/pos-sale-deletions.service';
import { PosShiftsService } from '../services/pos-shifts.service';
import { PosVoidsService } from '../services/pos-voids.service';
import {
  outcomeDto,
  rejectionDto,
  saleDetailDto,
  saleDto,
  shiftDto,
  shortfallDto,
  voidDetailDto,
  voidDto,
} from './mappers';

const READ = 'pos.read';
const MANAGE = 'pos.manage';
const HANDOVER = 'finance.payments.record';

/** Shifts (ADR-0064): the list, one shift with its Z facts, and the accountant's hand-over. */
@ApiTags('pos')
@Controller('pos/shifts')
export class PosShiftsController {
  constructor(
    private readonly query: PosQueryService,
    private readonly shifts: PosShiftsService,
  ) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: ShiftPageDto })
  async list(@Query() query: ShiftListQueryDto): Promise<ShiftPageDto> {
    const page = await this.query.listShifts(query);
    return { data: page.data.map(shiftDto), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: ShiftDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<ShiftDto> {
    return shiftDto(await this.query.getShift(id));
  }

  /** ADR-0140: closes from the centre a shift its edge can no longer close; cash as expected. */
  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: ShiftDto })
  async closeAtCentre(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ShiftCloseAtCentreDto,
  ): Promise<ShiftDto> {
    await this.shifts.closeAtCentre(ctx, id, body.note ?? null);
    return shiftDto(await this.query.getShift(id));
  }

  @Post(':id/handover')
  @HttpCode(200)
  @RequirePermission(HANDOVER)
  @Idempotent()
  @ApiOkResponse({ type: ShiftDto })
  async handOver(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: HandoverRequestDto,
  ): Promise<ShiftDto> {
    await this.shifts.handOver(ctx, id, {
      moneyAccountId: body.moneyAccountId ?? null,
      amount: body.amount ? new Decimal(body.amount) : null,
      paidOn: body.paidOn ?? null,
    });
    return shiftDto(await this.query.getShift(id));
  }
}

/** Sales and returns as the tills made them (ADR-0063 #3). */
@ApiTags('pos')
@Controller('pos/sales')
export class PosSalesController {
  constructor(
    private readonly query: PosQueryService,
    private readonly deletions: PosSaleDeletionsService,
  ) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalePageDto })
  async list(@Query() query: SaleListQueryDto): Promise<SalePageDto> {
    const page = await this.query.listSales(query);
    return { data: page.data.map(saleDto), nextCursor: page.nextCursor, total: page.total };
  }

  /** The banner's totals over every sale and return the list's filters match (returns net out). */
  @Get('summary')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SalesSummaryDto })
  async summary(@Query() query: SaleSummaryQueryDto): Promise<SalesSummaryDto> {
    const totals = await this.query.summarizeSales(query);
    return {
      salesCount: totals.salesCount,
      returnsCount: totals.returnsCount,
      salesTotal: totals.salesTotal.toFixed(2),
      returnsTotal: totals.returnsTotal.toFixed(2),
      total: totals.total.toFixed(2),
      cash: totals.cash.toFixed(2),
      card: totals.card.toFixed(2),
      transfer: totals.transfer.toFixed(2),
      credit: totals.credit.toFixed(2),
      other: totals.other.toFixed(2),
    };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: SaleDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<SaleDetailDto> {
    return saleDetailDto(await this.query.getSale(id));
  }

  /** «Шалгасан» on a credit sale accepted past its customer's limit or hold (ADR-0109 #7). */
  @Post(':id/credit-review')
  @HttpCode(200)
  @RequirePermission('pos.manage')
  @ApiOkResponse({ type: SaleDetailDto })
  async reviewCredit(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CreditReviewDto,
  ): Promise<SaleDetailDto> {
    return saleDetailDto(await this.query.reviewCredit(ctx, id, body.note ?? null));
  }

  /**
   * ADR-0367: a till's sale deleted at the office with a reason, for «Архив». It leaves the stock,
   * the books and the reports with nothing reversed; a confirmed e-Barimt is cancelled at the tax
   * office through the store edge. Money paid by card or QPay is not given back by it.
   */
  @Post(':id/delete')
  @HttpCode(200)
  @RequirePermission('pos.sales.delete')
  @ApiOkResponse({ type: SaleDeletedDto })
  remove(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SaleDeleteDto,
  ): Promise<SaleDeletedDto> {
    return this.deletions.remove(ctx, id, body.reason);
  }
}

/** What the shelf lacked when a till sold it (ADR-0063 #5): the storekeeper's list. */
@ApiTags('pos')
@Controller('pos/shortfalls')
export class PosShortfallsController {
  constructor(private readonly query: PosQueryService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: ShortfallPageDto })
  async list(@Query() query: ShortfallListQueryDto): Promise<ShortfallPageDto> {
    const page = await this.query.listShortfalls(query);
    return { data: page.data.map(shortfallDto), nextCursor: page.nextCursor };
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermission('inventory.adjustments.manage')
  @ApiOkResponse({ type: ShortfallDto })
  async resolve(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ResolveShortfallDto,
  ) {
    return shortfallDto(await this.query.resolveShortfall(ctx, id, body.note ?? null));
  }
}

/** Documents the centre refused (ADR-0063 #4), and their replay once the data is fixed. */
@ApiTags('pos')
@Controller('pos/sync-rejections')
export class PosRejectionsController {
  constructor(
    private readonly query: PosQueryService,
    private readonly replay: PosReplayService,
  ) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: RejectionPageDto })
  async list(@Query() query: RejectionListQueryDto): Promise<RejectionPageDto> {
    const page = await this.query.listRejections(query);
    return { data: page.data.map(rejectionDto), nextCursor: page.nextCursor };
  }

  @Post(':id/replay')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @Idempotent()
  @ApiOkResponse({ type: SyncOutcomeDto })
  async replayOne(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<SyncOutcomeDto> {
    return outcomeDto(await this.replay.replay(ctx, id));
  }
}

/** The home tile and the pages' counts. */
@ApiTags('pos')
@Controller('pos')
export class PosAttentionController {
  constructor(private readonly query: PosQueryService) {}

  @Get('attention')
  @RequirePermission(READ)
  @ApiOkResponse({ type: PosAttentionDto })
  attention(): Promise<PosAttentionDto> {
    return this.query.attention();
  }
}

/** What tills took off carts before payment, with the approving supervisor (ADR-0104). */
@ApiTags('pos')
@Controller('pos/voids')
export class PosVoidsController {
  constructor(private readonly voids: PosVoidsService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: VoidPageDto })
  async list(@Query() query: VoidListQueryDto): Promise<VoidPageDto> {
    const page = await this.voids.list(query);
    return {
      data: page.data.map(voidDto),
      nextCursor: page.nextCursor,
      total: page.total,
      sum: page.sum === null ? null : page.sum.toFixed(2),
    };
  }

  @Get(':id')
  @RequirePermission(READ)
  @ApiOkResponse({ type: VoidDetailDto })
  async get(@Param('id', ParseIntPipe) id: number): Promise<VoidDetailDto> {
    return voidDetailDto(await this.voids.get(id));
  }
}

/**
 * ADR-0270: «Засварын код» — the head cashier's and the floor organizer's one-minute code, which a
 * cashier types at the till to take goods off a cart. Read again every few seconds: once a till
 * has used it, the next one is shown.
 */
@ApiTags('pos')
@Controller('pos/approval-codes')
export class PosApprovalCodesController {
  constructor(private readonly codes: PosApprovalCodesService) {}

  @Get('current')
  @RequirePermission('pos.approval.codes')
  @ApiOkResponse({ type: ApprovalCodeDto })
  async current(@CurrentUser() ctx: AuthContext): Promise<ApprovalCodeDto> {
    const code = await this.codes.current(ctx);
    return {
      code: code.code,
      issuedAt: code.issuedAt.toISOString(),
      expiresAt: code.expiresAt.toISOString(),
      serverTime: code.serverTime.toISOString(),
    };
  }
}

/** ADR-0270: the camera operator checks each void against the cameras, in the staff app. */
@ApiTags('pos')
@Controller('pos/void-reviews')
export class PosVoidReviewsController {
  constructor(private readonly voids: PosVoidsService) {}

  @Get()
  @RequirePermission('pos.voids.review')
  @ApiOkResponse({ type: VoidReviewPageDto })
  async list(@Query() query: VoidReviewQueryDto): Promise<VoidReviewPageDto> {
    const page = await this.voids.reviewPage({
      reviewed: query.reviewed === undefined ? undefined : query.reviewed === 'true',
      cursor: query.cursor,
      limit: query.limit,
    });
    return { data: page.data.map(voidDetailDto), nextCursor: page.nextCursor };
  }

  @Post(':id')
  @HttpCode(200)
  @RequirePermission('pos.voids.review')
  @ApiOkResponse({ type: VoidDetailDto })
  async review(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VoidReviewBodyDto,
  ): Promise<VoidDetailDto> {
    return voidDetailDto(await this.voids.review(ctx, id, body));
  }
}

/** The tills' banknote counts of their day summaries (ADR-0111): kept as counted. */
@ApiTags('pos')
@Controller('pos/day-counts')
export class PosDayCountsController {
  constructor(private readonly dayCounts: PosDayCountsService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: [DayCountDto] })
  async list(@Query() query: DayCountsQueryDto): Promise<DayCountDto[]> {
    return (await this.dayCounts.list(query)).map((row) => ({
      ...row,
      total: row.total.toFixed(2),
      countedAt: row.countedAt.toISOString(),
    }));
  }
}
