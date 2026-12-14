import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { IsDateOnly } from '../../../common/validation/date-only';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const SHIFT_STATES = ['OPEN', 'CLOSED', 'HANDED_OVER'] as const;

@ApiSchema({ name: 'PosHandinQuery' })
export class HandinQueryDto {
  @ApiProperty({ example: '2026-12-08' }) @IsDateOnly() from: string;
  @ApiProperty({ example: '2026-12-08' }) @IsDateOnly() to: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) tillId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) cashierUserId?: number;
}

@ApiSchema({ name: 'PosHandinMonthQuery' })
export class HandinMonthQueryDto {
  @ApiProperty({ example: '2026-12' })
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month: string;
}

@ApiSchema({ name: 'PosHandinAmounts' })
export class HandinAmountsDto {
  @ApiProperty({ example: '720024.00' }) CASH: string;
  @ApiProperty({ example: '2173660.00' }) TRANSFER: string;
  @ApiProperty({ example: '2694988.00' }) CARD: string;
  @ApiProperty({ example: '0.00' }) CREDIT: string;
}

@ApiSchema({ name: 'PosHandinMaybeAmounts' })
export class HandinMaybeAmountsDto {
  @ApiProperty({ type: String, nullable: true }) CASH: string | null;
  @ApiProperty({ type: String, nullable: true }) TRANSFER: string | null;
  @ApiProperty({ type: String, nullable: true }) CARD: string | null;
  @ApiProperty({ type: String, nullable: true }) CREDIT: string | null;
}

@ApiSchema({ name: 'PosHandinMissing' })
export class HandinMissingDto {
  @ApiProperty() CASH: number;
  @ApiProperty() TRANSFER: number;
  @ApiProperty() CARD: number;
  @ApiProperty() CREDIT: number;
}

@ApiSchema({ name: 'PosHandinTotals' })
export class HandinTotalsDto {
  @ApiProperty({ type: HandinAmountsDto }) sold: HandinAmountsDto;
  @ApiProperty({ type: HandinAmountsDto }) handedIn: HandinAmountsDto;
  @ApiProperty({ type: HandinAmountsDto }) difference: HandinAmountsDto;
  @ApiProperty() totalDifference: string;
  @ApiProperty({ type: HandinMissingDto }) missing: HandinMissingDto;
}

@ApiSchema({ name: 'PosHandinShiftChoice' })
export class HandinShiftChoiceDto {
  @ApiProperty() userId: number;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
}
/** ADR-0354: one change of a confirmed cash hand-in. */
@ApiSchema({ name: 'PosHandinChange' })
export class HandinChangeDto {
  @ApiProperty() at: string;
  @ApiProperty({ type: String, nullable: true }) byName: string | null;
  @ApiProperty() oldAmount: string;
  @ApiProperty({ type: String, nullable: true }) oldPaymentNumber: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'null: taken back' })
  newAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) newPaymentNumber: string | null;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
}

/** ADR-0354: a confirmed shift hand-in's new amount, or null to take it back. */
@ApiSchema({ name: 'PosHandinShiftCashChange' })
export class HandinShiftCashChangeDto {
  @ApiProperty({ type: String, nullable: true, example: '594930' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  amount: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string | null;
}

@ApiSchema({ name: 'PosHandinShift' })
export class HandinShiftDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty() cashierUserId: number;
  @ApiProperty({ type: String, nullable: true }) cashierName: string | null;
  @ApiProperty({ description: 'ADR-0346 #6: who opened it; cashierUserId is whose cash it is' })
  openedByUserId: number;
  @ApiProperty({ type: [HandinShiftChoiceDto] }) choices: HandinShiftChoiceDto[];
  @ApiProperty({ enum: SHIFT_STATES, enumName: 'PosHandinShiftStatus' })
  status: (typeof SHIFT_STATES)[number];
  @ApiProperty({
    description:
      'ADR-0346: closed with a count at the till; false while open or closed by the system',
  })
  counted: boolean;
  @ApiProperty({ type: String, nullable: true }) cash: string | null;
  @ApiProperty({ type: String, nullable: true }) variance: string | null;
  @ApiProperty({ type: String, nullable: true }) handoverNumber: string | null;
  @ApiProperty({ type: Number, nullable: true }) handoverPaymentId: number | null;
  @ApiProperty({ type: [HandinChangeDto] }) changes: HandinChangeDto[];
}

@ApiSchema({ name: 'PosHandinTypedAmounts' })
export class HandinTypedAmountsDto {
  @ApiProperty({ type: String, nullable: true }) TRANSFER: string | null;
  @ApiProperty({ type: String, nullable: true }) CARD: string | null;
  @ApiProperty({ type: String, nullable: true }) CREDIT: string | null;
}

@ApiSchema({ name: 'PosHandinNoteCount' })
export class HandinNoteCountDto {
  @ApiProperty({ example: 20000 }) note: number;
  @ApiProperty({ example: 12 }) count: number;
}

@ApiSchema({ name: 'PosHandinTillCount' })
export class HandinTillCountDto {
  @ApiProperty({ example: '558050.00' }) amount: string;
  @ApiProperty() countedAt: string;
  @ApiProperty({ type: [HandinNoteCountDto] }) counts: HandinNoteCountDto[];
}

/** ADR-0348: a cashier's transfers the statement shows from their sender accounts. */
@ApiSchema({ name: 'PosHandinStatementTransfer' })
export class HandinStatementTransferDto {
  @ApiProperty({ example: '2291215.00' }) amount: string;
  @ApiProperty() lineCount: number;
}

@ApiSchema({ name: 'PosHandinCashierCash' })
export class HandinCashierCashDto {
  @ApiProperty() cashierUserId: number;
  @ApiProperty({ type: String, nullable: true }) cashierName: string | null;
  @ApiProperty({ description: "the cashier's cash sales that day, net of refunds" })
  soldCash: string;
  @ApiProperty({ type: HandinAmountsDto, description: "ADR-0339 #5: the cashier's own sales" })
  sold: HandinAmountsDto;
  @ApiProperty({ type: HandinMaybeAmountsDto }) handedIn: HandinMaybeAmountsDto;
  @ApiProperty({ type: HandinTypedAmountsDto }) typed: HandinTypedAmountsDto;
  @ApiProperty({ type: HandinStatementTransferDto, nullable: true })
  statementTransfer: HandinStatementTransferDto | null;
  @ApiProperty({ type: String, nullable: true }) typedBy: string | null;
  @ApiProperty({ type: String, nullable: true }) typedAt: string | null;
  @ApiProperty({ description: 'a shift of theirs on the till that day (its cash is the count)' })
  hasShift: boolean;
  @ApiProperty({
    type: HandinTillCountDto,
    nullable: true,
    description: "ADR-0346: the cashier's latest banknote count at the till, to be confirmed",
  })
  counted: HandinTillCountDto | null;
  @ApiProperty({ type: String, nullable: true, description: 'ADR-0339: typed by hand' })
  amount: string | null;
  @ApiProperty({ type: Number, nullable: true }) paymentId: number | null;
  @ApiProperty({ type: String, nullable: true }) paymentNumber: string | null;
  @ApiProperty({ type: String, nullable: true }) enteredBy: string | null;
  @ApiProperty({ type: String, nullable: true }) enteredAt: string | null;
  @ApiProperty({ type: String, nullable: true }) updatedBy: string | null;
  @ApiProperty({ type: String, nullable: true }) updatedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: [HandinChangeDto] }) changes: HandinChangeDto[];
}

@ApiSchema({ name: 'PosHandinStatement' })
export class HandinStatementDto {
  @ApiProperty() id: number;
  @ApiProperty() statementDate: string;
}

@ApiSchema({ name: 'PosHandinDay' })
export class HandinDayDto {
  @ApiProperty() tillId: number;
  @ApiProperty() tillCode: string;
  @ApiProperty() tillName: string;
  @ApiProperty() day: string;
  @ApiProperty() salesCount: number;
  @ApiProperty() salesTotal: string;
  @ApiProperty({ type: HandinAmountsDto }) sold: HandinAmountsDto;
  @ApiProperty({ type: HandinAmountsDto }) tillSold: HandinAmountsDto;
  @ApiProperty({ type: [String], description: "a cashier's filter: the till-day's other cashiers" })
  sharedWith: string[];
  @ApiProperty({ type: HandinMaybeAmountsDto }) handedIn: HandinMaybeAmountsDto;
  @ApiProperty({ type: HandinMaybeAmountsDto }) tillHandedIn: HandinMaybeAmountsDto;
  @ApiProperty({ type: HandinMaybeAmountsDto }) difference: HandinMaybeAmountsDto;
  @ApiProperty() cashConfirmed: boolean;
  @ApiProperty({ type: [HandinShiftDto] }) shifts: HandinShiftDto[];
  @ApiProperty({ type: [HandinCashierCashDto] }) cashiers: HandinCashierCashDto[];
  @ApiProperty() transferLines: number;
  @ApiProperty({ type: String, nullable: true }) transferTyped: string | null;
  @ApiProperty({ type: String, nullable: true }) transferConfirmedBy: string | null;
  @ApiProperty({ type: String, nullable: true }) transferConfirmedAt: string | null;
  @ApiProperty({ type: HandinStatementDto, nullable: true })
  transferStatement: HandinStatementDto | null;
  @ApiProperty({ type: Number, nullable: true }) transferMoneyAccountId: number | null;
  @ApiProperty({ type: String, nullable: true }) cardConfirmedBy: string | null;
  @ApiProperty({ type: String, nullable: true }) cardConfirmedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) creditConfirmedBy: string | null;
  @ApiProperty({ type: String, nullable: true }) creditConfirmedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
}

@ApiSchema({ name: 'PosHandinView' })
export class HandinViewDto {
  @ApiProperty({ type: [HandinDayDto] }) days: HandinDayDto[];
  @ApiProperty({ type: HandinTotalsDto }) totals: HandinTotalsDto;
}

@ApiSchema({ name: 'PosHandinAmountRequest' })
export class HandinAmountRequestDto {
  @ApiProperty() @IsInt() @Min(1) tillId: number;
  @ApiProperty({ example: '2026-12-08' }) @IsDateOnly() day: string;
  @ApiProperty({ enum: ['CARD', 'CREDIT', 'TRANSFER'], enumName: 'PosHandinTypedKind' })
  @IsIn(['CARD', 'CREDIT', 'TRANSFER'])
  kind: 'CARD' | 'CREDIT' | 'TRANSFER';
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2694988',
    description: 'null takes it back',
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  amount: string | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "ADR-0339 #5: the cashier's own amount; absent: the till-day's",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  cashierUserId?: number | null;
}

/** ADR-0346 #6: whose cash a counted shift is. */
@ApiSchema({ name: 'PosHandinShiftCashierRequest' })
export class HandinShiftCashierRequestDto {
  @ApiProperty() @IsInt() @Min(1) cashierUserId: number;
}

@ApiSchema({ name: 'PosHandinCashRequest' })
export class HandinCashRequestDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '720024',
    description: 'Default: counted − float kept',
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  amount?: string | null;
}

@ApiSchema({ name: 'PosHandinCashierCashRequest' })
export class HandinCashierCashRequestDto {
  @ApiProperty() @IsInt() @Min(1) tillId: number;
  @ApiProperty({ example: '2026-12-07' }) @IsDateOnly() day: string;
  @ApiProperty() @IsInt() @Min(1) cashierUserId: number;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '908770',
    description: 'whole tugrik; null takes it back (its voucher is cancelled)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,12}$/)
  amount: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

@ApiSchema({ name: 'PosHandinTillAccount' })
export class HandinTillAccountDto {
  @ApiProperty() tillId: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) moneyAccountId: number | null;
}

@ApiSchema({ name: 'PosHandinTillAccountRequest' })
export class HandinTillAccountRequestDto {
  @ApiProperty({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  moneyAccountId: number | null;
}

@ApiSchema({ name: 'PosHandinMonthTill' })
export class HandinMonthTillDto {
  @ApiProperty() tillId: number;
  @ApiProperty() tillCode: string;
  @ApiProperty() tillName: string;
  @ApiProperty() daysWorked: number;
  @ApiProperty() salesCount: number;
  @ApiProperty() salesTotal: string;
  @ApiProperty({ type: HandinTotalsDto }) totals: HandinTotalsDto;
}

@ApiSchema({ name: 'PosHandinDaily' })
export class HandinDailyDto {
  @ApiProperty() day: string;
  @ApiProperty() tillId: number;
  @ApiProperty() total: string;
}

@ApiSchema({ name: 'PosHandinMonthPoint' })
export class HandinMonthPointDto {
  @ApiProperty() month: string;
  @ApiProperty() tillId: number;
  @ApiProperty() total: string;
  @ApiProperty() days: number;
}

@ApiSchema({ name: 'PosHandinCashier' })
export class HandinCashierDto {
  @ApiProperty() userId: number;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty() daysWorked: number;
  @ApiProperty() shifts: number;
  @ApiProperty() salesCount: number;
  @ApiProperty() salesTotal: string;
  @ApiProperty() variance: string;
}

@ApiSchema({ name: 'PosHandinMonth' })
export class HandinMonthDto {
  @ApiProperty() month: string;
  @ApiProperty({ type: [HandinMonthTillDto] }) tills: HandinMonthTillDto[];
  @ApiProperty({ type: HandinTotalsDto }) totals: HandinTotalsDto;
  @ApiProperty() salesTotal: string;
  @ApiProperty() salesCount: number;
  @ApiProperty() daysWorked: number;
  @ApiProperty({ type: [HandinDailyDto] }) daily: HandinDailyDto[];
  @ApiProperty({ type: [HandinMonthPointDto] }) months: HandinMonthPointDto[];
  @ApiProperty({ type: [HandinCashierDto] }) cashiers: HandinCashierDto[];
  @ApiProperty({ type: [HandinTillAccountDto] }) tillNames: HandinTillAccountDto[];
}
