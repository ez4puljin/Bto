import {
  CARD_ATTEMPT_SOURCES,
  type CardAttemptSource,
  DENOMINATIONS,
  POS_LIMITS,
  RECEIPT_TYPES,
  type ReceiptType,
  TENDER_KINDS,
  type TenderKind,
  VOID_REASONS,
  type VoidReason,
  VOUCHER_LIMITS,
} from '@tugeel/shared/pos';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/** Money with at most two decimals, quantities with at most three (strings, never floats). */
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
/**
 * A cart line's quantity is read far past `POS_LIMITS.maxQty`: a sale or a parked basket of it is
 * refused, but a till that holds such a line must still price it and take it off.
 */
const CART_QTY = /^\d{1,15}(\.\d{1,3})?$/;

/** ADR-0136: the centre's address, the node's code and the admin's one-time code. */
export class LinkDto {
  @IsString() @MaxLength(200) centralUrl: string;
  @IsString() @MaxLength(16) nodeCode: string;
  @IsString() @MaxLength(16) linkCode: string;
}

/** ADR-0138: the till the address names. */
export class OpenDto {
  @IsString() @MaxLength(16) tillCode: string;
}

export class PairDto {
  @IsString() @MaxLength(16) tillCode: string;
  @IsString() @MaxLength(32) pairingCode: string;
}

export class LoginDto {
  @IsInt() @Min(1) userId: number;
  @IsString() @MaxLength(16) pin: string;
}

/** ADR-0360: the signed-in cashier's own new PIN; the old one first. */
export class PinChangeDto {
  @IsString() @MaxLength(16) oldPin: string;
  @IsString() @MaxLength(16) newPin: string;
}

export class ShiftOpenDto {
  @Matches(MONEY) openingFloat: string;
}

export class ShiftCloseDto {
  @Matches(MONEY) countedCash: string;
  @Matches(MONEY) floatKept: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string | null;
}

export class CartLineDto {
  @IsOptional() @IsString() @Matches(/^BTOEXP-[1-9]\d{0,15}$/) expiryBarcode?: string | null;
  @IsInt() @Min(1) productUnitId: number;
  @Matches(CART_QTY) qty: string;
}

export class QuoteDto {
  @ArrayMinSize(1)
  @ArrayMaxSize(POS_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  lines: CartLineDto[];

  /** ADR-0110: the coupons and partner vouchers scanned, in order. */
  @IsOptional()
  @ArrayMaxSize(VOUCHER_LIMITS.maxPerSale)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  codes?: string[];
}

export class TenderDto {
  @IsIn(TENDER_KINDS) kind: TenderKind;
  /** ADR-0111: the payment type chosen; the edge takes the kind from it. */
  @IsOptional() @IsInt() @Min(1) paymentTypeId?: number | null;
  @Matches(MONEY) amount: string;
  @IsOptional() @Matches(MONEY) tendered?: string | null;
  @IsOptional() @IsString() @MaxLength(32) terminalId?: string | null;
  @IsOptional() @IsString() @MaxLength(32) rrn?: string | null;
  /** ADR-0208: the approved card charge this tender is. */
  @IsOptional() @IsUUID() cardAttemptId?: string | null;
  /** ADR-0290: the paid QPay invoice this tender is. */
  @IsOptional() @IsUUID() qpayClientId?: string | null;
}

/** ADR-0290: a QPay invoice for the till; the same client id answers the same invoice. */
export class QpayInvoiceDto {
  @IsUUID() clientId: string;
  @IsInt() @Min(1) paymentTypeId: number;
  @Matches(MONEY) amount: string;
}

/** ADR-0208: a card charge about to be asked of the till's terminal. */
export class CardAttemptDto {
  @IsUUID() id: string;
  @IsUUID() saleClientId: string;
  @IsInt() @Min(1) paymentTypeId: number;
  @Matches(MONEY) amount: string;
  @IsOptional() @IsString() @MaxLength(32) terminalId?: string | null;
}

export class CardAttemptResultDto {
  @IsIn(['APPROVED', 'DECLINED', 'FAILED']) outcome: 'APPROVED' | 'DECLINED' | 'FAILED';
  @IsIn(CARD_ATTEMPT_SOURCES) source: CardAttemptSource;
  /** The terminal's answer as received: any JSON, kept whole. */
  @IsOptional() @Allow() response?: unknown;
  @IsOptional() @IsString() @MaxLength(2000) message?: string | null;
}

/** ADR-0208: the terminal's answer to `getLastTransaction`, as the browser received it. */
export class CardLookupDto {
  @Allow() response: unknown;
}

export class CardSettlementDto {
  @IsUUID() id: string;
  @IsOptional() @IsString() @MaxLength(32) terminalId?: string | null;
}

export class SaleDto {
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) quoteKey?: string;
  @IsUUID() clientId: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(POS_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  lines: CartLineDto[];

  /** Empty only when partner vouchers pay the whole sale (ADR-0110). */
  @ArrayMaxSize(POS_LIMITS.maxTenders)
  @ValidateNested({ each: true })
  @Type(() => TenderDto)
  tenders: TenderDto[];

  /** A company's receipt (ADR-0065): the TIN the lookup answered. */
  @IsOptional() @ValidateNested() @Type(() => BuyerDto) buyer?: BuyerDto | null;

  /** ADR-0109: «Хувь хүн» (B2C) or «Байгууллага» (B2B, with the buyer). */
  @IsOptional() @IsIn(RECEIPT_TYPES) receiptType?: ReceiptType;

  /** The customer a CREDIT tender charges. */
  @IsOptional() @IsInt() @Min(1) customerId?: number | null;

  /** An older kiosk's «sell anyway» offline; ignored since ADR-0408. */
  @IsOptional() @IsBoolean() acceptOverLimit?: boolean;

  /** ADR-0110: the coupons and partner vouchers scanned, in order. */
  @IsOptional()
  @ArrayMaxSize(VOUCHER_LIMITS.maxPerSale)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  codes?: string[];

  /** A supervisor's PIN, once for the sale's codes. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovalDto)
  voucherApproval?: ApprovalDto | null;

  /** ADR-0112: the bonus card member, and the member's PIN when points are spent. */
  @IsOptional()
  @ValidateNested()
  @Type(() => SaleMemberDto)
  member?: SaleMemberDto | null;
}

export class SaleMemberDto {
  @IsInt() @Min(1) id: number;
  @IsOptional() @IsString() @MaxLength(8) pin?: string | null;
}

/** ADR-0112: a member found by the phone the cashier typed. */
export class MemberQueryDto {
  @IsString() @MaxLength(20) phone: string;
}

export class MemberPinDto {
  @IsString() @MaxLength(8) pin: string;
}

export class BuyerDto {
  @Matches(/^[0-9]{11,14}$/) tin: string;
}

/**
 * A buyer by a company's 7-digit registration number, a citizen's (2 letters and 8 digits, owner
 * 2026-12-08) or an 11–14 digit TIN.
 */
export class TaxpayerQueryDto {
  @Matches(/^ *(?:[0-9][0-9 -]{5,20}|[A-Za-zА-ЯЁӨҮа-яёөү]{2} *[0-9]{8}) *$/) no: string;
}

export class EbarimtResolveDto {
  @IsIn(['ISSUED', 'NOT_ISSUED']) outcome: 'ISSUED' | 'NOT_ISSUED';
  @IsOptional() @IsString() @MaxLength(10) reportMonth?: string;
  @IsOptional() @IsString() @MaxLength(40) ddtd?: string | null;
  @IsOptional() @IsString() @MaxLength(19) posapiDate?: string | null;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval: ApprovalDto | null;
}

export class EbarimtSendDataDto {
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval: ApprovalDto | null;
}

/** ADR-0111: a till's day (its history, its summary). */
export class DayQueryDto {
  @Matches(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/) day: string;
  @IsOptional() @IsString() @MaxLength(40) q?: string;
}

export class DayCountRowDto {
  @IsInt() note: number;
  @IsInt() @Min(0) count: number;
}

export class DayCountRequestDto {
  @IsUUID() clientId: string;
  @Matches(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/) day: string;
  @ArrayMaxSize(DENOMINATIONS.length)
  @ValidateNested({ each: true })
  @Type(() => DayCountRowDto)
  counts: DayCountRowDto[];
}

export class SearchQueryDto {
  @IsString() @MaxLength(80) q: string;
}

/** A supervisor's PIN for a void or a return (ADR-0104). */
/** A supervisor and their PIN, or the one-minute approval code alone (ADR-0270). */
export class ApprovalDto {
  @ValidateIf((dto: ApprovalDto) => dto.code === undefined && dto.requestId === undefined)
  @IsInt()
  @Min(1)
  supervisorUserId?: number;
  @ValidateIf((dto: ApprovalDto) => dto.code === undefined && dto.requestId === undefined)
  @IsString()
  @MaxLength(16)
  pin?: string;
  @IsOptional() @Matches(/^[0-9]{6}$/) code?: string;
  /** Owner 2026-12-08: a request a senior cashier approved on their own till. */
  @IsOptional() @IsUUID() requestId?: string;
}

export class ApprovalAskItemDto {
  @IsString() @MaxLength(200) name: string;
  @IsString() @MaxLength(32) qty: string;
  @IsString() @MaxLength(32) uomName: string;
}

/** Owner 2026-12-08: a void asked of the senior cashiers' tills. */
export class ApprovalAskDto {
  @IsIn(VOID_REASONS) purpose: VoidReason;

  @ArrayMaxSize(POS_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => ApprovalAskItemDto)
  items: ApprovalAskItemDto[];
}

export class VoidDto {
  @IsUUID() clientId: string;
  @IsIn(VOID_REASONS) reason: VoidReason;

  @ArrayMinSize(1)
  @ArrayMaxSize(POS_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  lines: CartLineDto[];

  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval: ApprovalDto | null;
}

export class ParkDto {
  @IsUUID() clientId: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(POS_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  lines: CartLineDto[];
}

export class DiscardParkedDto {
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval: ApprovalDto | null;
}

export class ReturnSaleQueryDto {
  @IsString() @MaxLength(40) number: string;
}

export class ReturnLineDto {
  @IsInt() @Min(1) refundsLineNo: number;
  @Matches(QTY) qty: string;
  @IsBoolean() damaged: boolean;
}

export class ReturnDto {
  @IsUUID() clientId: string;
  @IsUUID() refundsSaleClientId: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(POS_LIMITS.maxLines)
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  lines: ReturnLineDto[];

  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval: ApprovalDto | null;
}
