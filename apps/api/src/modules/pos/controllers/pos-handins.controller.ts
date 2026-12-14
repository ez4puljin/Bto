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
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Decimal } from '@tugeel/shared/money';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  HandinAmountRequestDto,
  type HandinAmountsDto,
  HandinCashierCashRequestDto,
  HandinCashRequestDto,
  type HandinDayDto,
  type HandinMaybeAmountsDto,
  HandinMonthDto,
  HandinMonthQueryDto,
  HandinQueryDto,
  type HandinChangeDto,
  HandinShiftCashChangeDto,
  HandinShiftCashierRequestDto,
  HandinTillAccountDto,
  HandinTillAccountRequestDto,
  type HandinTotalsDto,
  HandinViewDto,
} from '../dto/handins.dto';
import {
  type HandinChange,
  type HandinDay,
  HANDIN_KINDS,
  type HandinTotals,
  PosHandinsService,
} from '../services/pos-handins.service';

const READ = 'pos.read';
const CONFIRM = 'pos.handins.confirm';
const MANAGE = 'pos.manage';
const TYPE_CASH = 'pos.handins.cash';

const money = (value: Decimal) => value.toFixed(2);

function amounts(values: Record<(typeof HANDIN_KINDS)[number], Decimal>): HandinAmountsDto {
  return {
    CASH: money(values.CASH),
    TRANSFER: money(values.TRANSFER),
    CARD: money(values.CARD),
    CREDIT: money(values.CREDIT),
  };
}

function maybe(
  values: Record<(typeof HANDIN_KINDS)[number], Decimal | null>,
): HandinMaybeAmountsDto {
  const out = (value: Decimal | null) => (value === null ? null : money(value));
  return {
    CASH: out(values.CASH),
    TRANSFER: out(values.TRANSFER),
    CARD: out(values.CARD),
    CREDIT: out(values.CREDIT),
  };
}

function totalsDto(totals: HandinTotals): HandinTotalsDto {
  return {
    sold: amounts(totals.sold),
    handedIn: amounts(totals.handedIn),
    difference: amounts(totals.difference),
    totalDifference: money(totals.totalDifference),
    missing: { ...totals.missing },
  };
}

function changeDto(change: HandinChange): HandinChangeDto {
  return {
    ...change,
    at: change.at.toISOString(),
    oldAmount: money(change.oldAmount),
    newAmount: change.newAmount === null ? null : money(change.newAmount),
  };
}

function dayDto(day: HandinDay): HandinDayDto {
  return {
    ...day,
    salesTotal: money(day.salesTotal),
    sold: amounts(day.sold),
    tillSold: amounts(day.tillSold),
    handedIn: maybe(day.handedIn),
    tillHandedIn: maybe(day.tillHandedIn),
    transferTyped: day.transferTyped === null ? null : money(day.transferTyped),
    transferConfirmedAt: day.transferConfirmedAt?.toISOString() ?? null,
    difference: maybe(day.difference),
    cashiers: day.cashiers.map((row) => ({
      ...row,
      soldCash: money(row.soldCash),
      sold: amounts(row.sold),
      handedIn: maybe(row.handedIn),
      typed: {
        TRANSFER: row.typed.TRANSFER === null ? null : money(row.typed.TRANSFER),
        CARD: row.typed.CARD === null ? null : money(row.typed.CARD),
        CREDIT: row.typed.CREDIT === null ? null : money(row.typed.CREDIT),
      },
      statementTransfer: row.statementTransfer
        ? {
            amount: money(row.statementTransfer.amount),
            lineCount: row.statementTransfer.lineCount,
          }
        : null,
      typedAt: row.typedAt?.toISOString() ?? null,
      counted: row.counted
        ? {
            amount: money(row.counted.amount),
            countedAt: row.counted.countedAt.toISOString(),
            counts: row.counted.counts,
          }
        : null,
      amount: row.amount === null ? null : money(row.amount),
      enteredAt: row.enteredAt?.toISOString() ?? null,
      updatedAt: row.updatedAt?.toISOString() ?? null,
      changes: row.changes.map(changeDto),
    })),
    shifts: day.shifts.map((shift) => ({
      ...shift,
      cash: shift.cash === null ? null : money(shift.cash),
      variance: shift.variance === null ? null : money(shift.variance),
      changes: shift.changes.map(changeDto),
    })),
    cardConfirmedAt: day.cardConfirmedAt?.toISOString() ?? null,
    creditConfirmedAt: day.creditConfirmedAt?.toISOString() ?? null,
  };
}

/**
 * What the supermarket's tills handed in against what they sold (ADR-0310): by till and day under
 * «Посын борлуулалт», the floor organiser's confirmations, and «Кассын тайлан»'s month.
 */
@ApiTags('pos')
@Controller('pos/handins')
export class PosHandinsController {
  constructor(private readonly handins: PosHandinsService) {}

  @Get()
  @RequirePermission(READ)
  @ApiOkResponse({ type: HandinViewDto })
  async view(@Query() query: HandinQueryDto): Promise<HandinViewDto> {
    const view = await this.handins.view(query);
    return { days: view.days.map(dayDto), totals: totalsDto(view.totals) };
  }

  @Get('month')
  @RequirePermission(READ)
  @ApiOkResponse({ type: HandinMonthDto })
  async month(@Query() query: HandinMonthQueryDto): Promise<HandinMonthDto> {
    const [month, tills] = await Promise.all([
      this.handins.month(query.month),
      this.handins.tillAccounts(),
    ]);
    return {
      month: month.month,
      tills: month.tills.map((till) => ({
        ...till,
        salesTotal: money(till.salesTotal),
        totals: totalsDto(till.totals),
      })),
      totals: totalsDto(month.totals),
      salesTotal: money(month.salesTotal),
      salesCount: month.salesCount,
      daysWorked: month.daysWorked,
      daily: month.daily.map((row) => ({ ...row, total: money(row.total) })),
      months: month.months.map((row) => ({ ...row, total: money(row.total) })),
      cashiers: month.cashiers.map((row) => ({
        ...row,
        salesTotal: money(row.salesTotal),
        variance: money(row.variance),
      })),
      tillNames: tills,
    };
  }

  /** The floor organiser's card or credit amount of a till and day; null takes it back. */
  @Put('amount')
  @HttpCode(204)
  @RequirePermission(CONFIRM)
  @ApiNoContentResponse()
  async setAmount(
    @CurrentUser() ctx: AuthContext,
    @Body() body: HandinAmountRequestDto,
  ): Promise<void> {
    await this.handins.setAmount(ctx, {
      tillId: body.tillId,
      day: body.day,
      kind: body.kind,
      amount: body.amount === null || body.amount === undefined ? null : new Decimal(body.amount),
      cashierUserId: body.cashierUserId ?? null,
    });
  }

  /**
   * ADR-0339: a cashier's cash handed in for a till and day, typed by hand where no shift of theirs
   * closed with a count; its cash receipt voucher is posted at once. null takes it back.
   */
  @Put('cash')
  @HttpCode(204)
  @RequirePermission(TYPE_CASH)
  @ApiNoContentResponse()
  async setCash(
    @CurrentUser() ctx: AuthContext,
    @Body() body: HandinCashierCashRequestDto,
  ): Promise<void> {
    await this.handins.setCash(ctx, {
      tillId: body.tillId,
      day: body.day,
      cashierUserId: body.cashierUserId,
      amount: body.amount === null || body.amount === undefined ? null : new Decimal(body.amount),
      note: body.note ?? null,
    });
  }

  /** ADR-0346 #6: the floor organiser names whose cash a counted shift is; no money moves. */
  @Put('shifts/:id/cashier')
  @HttpCode(204)
  @RequirePermission(CONFIRM)
  @ApiNoContentResponse()
  async setShiftCashier(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: HandinShiftCashierRequestDto,
  ): Promise<void> {
    await this.handins.setShiftCashier(ctx, id, body.cashierUserId);
  }

  /**
   * ADR-0354: a confirmed shift hand-in changed (its voucher reposted on its day) or taken back
   * (amount null); every change is kept.
   */
  @Put('shifts/:id/cash')
  @HttpCode(204)
  @RequirePermission(CONFIRM)
  @ApiNoContentResponse()
  async changeShiftCash(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: HandinShiftCashChangeDto,
  ): Promise<void> {
    await this.handins.changeShiftCash(
      ctx,
      id,
      body.amount === null || body.amount === undefined ? null : new Decimal(body.amount),
      body.reason ?? null,
    );
  }

  /** The floor organiser confirms a closed shift's cash: its hand-over voucher (ADR-0064 #3). */
  @Post('shifts/:id/cash')
  @HttpCode(204)
  @RequirePermission(CONFIRM)
  @Idempotent()
  @ApiNoContentResponse()
  async confirmCash(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: HandinCashRequestDto,
  ): Promise<void> {
    await this.handins.confirmCash(ctx, id, body.amount ? new Decimal(body.amount) : null);
  }

  @Get('tills')
  @RequirePermission(READ)
  @ApiOkResponse({ type: [HandinTillAccountDto] })
  tills(): Promise<HandinTillAccountDto[]> {
    return this.handins.tillAccounts();
  }

  /** The bank account a till's transfers arrive in (its statement opens from «Шилжүүлэг»). */
  @Put('tills/:id/transfer-account')
  @HttpCode(204)
  @RequirePermission(MANAGE)
  @ApiNoContentResponse()
  async setTransferAccount(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: HandinTillAccountRequestDto,
  ): Promise<void> {
    await this.handins.setTransferAccount(ctx, id, body.moneyAccountId ?? null);
  }
}
