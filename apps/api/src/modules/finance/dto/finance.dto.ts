import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  AGING_BUCKETS,
  ALLOCATION_SOURCES,
  type AllocationSource,
  AR_ENTRY_KINDS,
  type ArEntryKind,
  FINANCE_DOC_KINDS,
  FINANCE_LIMITS,
  type FinanceDocKind,
  GL_ACCOUNT_KINDS,
  GL_ROLES,
  type GlAccountKind,
  type GlRole,
  INVOICE_STATUSES,
  type InvoiceStatus,
  JOURNAL_CORRECTABLE,
  JOURNAL_SOURCE_DOC_TYPES,
  JOURNAL_SOURCES,
  type JournalCorrectable,
  type JournalSource,
  type JournalSourceDocType,
  MONEY_ACCOUNT_KINDS,
  type MoneyAccountKind,
  PAYABLE_DOC_KINDS,
  PAYABLE_ENTRY_KINDS,
  type PayableDocKind,
  type PayableEntryKind,
  PAYMENT_DIRECTIONS,
  PAYMENT_KINDS,
  PAYMENT_STATUSES,
  SETTLEMENT_GROUPS,
  type SettlementGroup,
  type PaymentDirection,
  type PaymentKind,
  type PaymentStatus,
  SETTLEMENTS,
  type Settlement,
  ACCOUNT_CURRENCIES,
  ACCOUNT_JOURNALS,
  type AccountCurrency,
  type AccountJournal,
  VAT_WAIVER_BLOCKS,
  VAT_WAIVER_DESCRIPTION_MAX,
  VAT_WAIVER_STATUSES,
  type VatWaiverBlock,
  type VatWaiverStatus,
} from '@tugeel/shared/finance';
import { WHOLESALE_RECEIPT_STATUSES, type WholesaleReceiptStatus } from '@tugeel/shared/mn';
import { PRICE_BASES, type PriceBasis } from '@tugeel/shared/pricing';
import { PAYMENT_METHODS, type PaymentMethod } from '@tugeel/shared/sales';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  Max,
  MaxLength,
  MinLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';
import { VAT_TYPES, type VatType } from '../../catalog';
import { EbarimtReceiptDto } from '../../ebarimt';
import { IsDateOnly } from '../../../common/validation/date-only';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const CODE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,15}$/;
/** A group's code: the core's code shape (ADR-0239). */
const GROUP_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
/** A percent with two decimals at most (ADR-0240). */
const PERCENT = /^\d{1,3}(\.\d{1,2})?$/;
const RECEIPT_TYPES = ['B2C', 'B2B'] as const;
const STATUSES = ['ACTIVE', 'INACTIVE'] as const;
type AccountStatus = (typeof STATUSES)[number];

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** "true"/"false" query strings as booleans (other values fail @IsBoolean). */
const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

// ---------------------------------------------------------------- settings

@ApiSchema({ name: 'FinanceNumberFormat' })
export class FinanceNumberFormatDto {
  @ApiProperty({ example: 'Н-{year}{month}{day}-' }) pattern: string;
  @ApiProperty({ example: 4 }) digits: number;
}

@ApiSchema({ name: 'FinanceNumbering' })
export class FinanceNumberingDto {
  @ApiProperty({ type: FinanceNumberFormatDto }) INVOICE: FinanceNumberFormatDto;
  @ApiProperty({ type: FinanceNumberFormatDto }) PAYMENT: FinanceNumberFormatDto;
  @ApiProperty({ type: FinanceNumberFormatDto }) CREDIT_NOTE: FinanceNumberFormatDto;
  @ApiProperty({ type: FinanceNumberFormatDto }) JOURNAL: FinanceNumberFormatDto;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
}

@ApiSchema({ name: 'FinanceNumberFormatRequest' })
export class FinanceNumberFormatRequestDto {
  @ApiProperty({
    example: 'Н-{year}{month}{day}-',
    description: 'Literal characters and {year}, {month}, {day}; ends with a non-digit',
  })
  @Transform(trimmed)
  @IsString()
  @MaxLength(24)
  pattern: string;
  @ApiProperty({ example: 4 }) @IsInt() @Min(1) @Max(8) digits: number;
}

@ApiSchema({ name: 'FinanceNumberingRequest' })
export class FinanceNumberingRequestDto {
  @ApiProperty({ type: FinanceNumberFormatRequestDto })
  @ValidateNested()
  @Type(() => FinanceNumberFormatRequestDto)
  INVOICE: FinanceNumberFormatRequestDto;
  @ApiProperty({ type: FinanceNumberFormatRequestDto })
  @ValidateNested()
  @Type(() => FinanceNumberFormatRequestDto)
  PAYMENT: FinanceNumberFormatRequestDto;
  @ApiProperty({ type: FinanceNumberFormatRequestDto })
  @ValidateNested()
  @Type(() => FinanceNumberFormatRequestDto)
  CREDIT_NOTE: FinanceNumberFormatRequestDto;
  @ApiProperty({ type: FinanceNumberFormatRequestDto })
  @ValidateNested()
  @Type(() => FinanceNumberFormatRequestDto)
  JOURNAL: FinanceNumberFormatRequestDto;
}

@ApiSchema({ name: 'VoidRequest' })
export class VoidRequestDto {
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxReason })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxReason)
  reason: string;
}

@ApiSchema({ name: 'DateRangeQuery' })
export class DateRangeQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ example: '2026-10-01' }) @IsOptional() @IsDateOnly() from?: string;
  @ApiPropertyOptional({ example: '2026-10-31' }) @IsOptional() @IsDateOnly() to?: string;
}

// ---------------------------------------------------------------- accounts

@ApiSchema({ name: 'GlAccount' })
export class GlAccountDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: '120101' }) code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: GL_ACCOUNT_KINDS }) kind: GlAccountKind;
  @ApiProperty({ enum: GL_ROLES, nullable: true }) role: GlRole | null;
  @ApiProperty({ enum: STATUSES }) status: AccountStatus;
  @ApiProperty({ type: Number, nullable: true }) groupId: number | null;
  @ApiProperty({ enum: ACCOUNT_JOURNALS, enumName: 'AccountJournal' }) journal: AccountJournal;
  @ApiProperty({ example: 'MNT' }) currency: string;
  @ApiProperty({ example: '150000.00', description: 'Σ debit of the entries' }) debit: string;
  @ApiProperty({ example: '0.00' }) credit: string;
  @ApiProperty({ example: '150000.00', description: 'debit − credit; negative = credit' })
  balance: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
}

@ApiSchema({ name: 'GlAccountGroup' })
export class GlAccountGroupDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) parentId: number | null;
  @ApiProperty() sort: number;
  @ApiProperty({ enum: STATUSES }) status: AccountStatus;
}

@ApiSchema({ name: 'GlAccountGroupRequest' })
export class GlAccountGroupRequestDto {
  @ApiProperty({ example: '7011', description: 'Unique in the company; fixed once made' })
  @Transform(trimmed)
  @IsString()
  @Matches(GROUP_CODE)
  code: string;
  @ApiProperty({ maxLength: 200 })
  @Transform(trimmed)
  @IsString()
  @MaxLength(200)
  name: string;
  @ApiProperty({ type: Number, nullable: true, description: 'Null: a root group' })
  @IsOptional()
  @IsInt()
  parentId: number | null;
}

@ApiSchema({ name: 'GlAccountGroupPatch' })
export class GlAccountGroupPatchDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(200)
  name?: string;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Moves it there; null: a root group; left out: stays',
  })
  @IsOptional()
  @IsInt()
  parentId?: number | null;
}

@ApiSchema({ name: 'ChartGroupRow' })
export class ChartGroupRowDto {
  @ApiProperty() @IsString() @MaxLength(64) code: string;
  @ApiProperty() @IsString() @MaxLength(200) name: string;
  @ApiProperty({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  parentCode: string | null;
  @ApiProperty() @IsInt() @Min(0) @Max(32000) sort: number;
}

@ApiSchema({ name: 'ChartAccountRow' })
export class ChartAccountRowDto {
  @ApiProperty() @IsString() @MaxLength(64) code: string;
  @ApiProperty() @IsString() @MaxLength(200) name: string;
  @ApiProperty({ enum: ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] })
  @IsIn(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'])
  kind: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'], nullable: true })
  @IsOptional()
  @IsIn(['DEBIT', 'CREDIT'])
  normalSide: 'DEBIT' | 'CREDIT' | null;
  @ApiProperty({ type: String, nullable: true, description: 'Null keeps the account’s own' })
  @IsOptional()
  @IsString()
  control: string | null;
  @ApiProperty() @IsString() @MaxLength(64) groupCode: string;
  @ApiPropertyOptional({ enum: ACCOUNT_JOURNALS, enumName: 'AccountJournal' })
  @IsOptional()
  @IsIn(ACCOUNT_JOURNALS)
  journal?: AccountJournal;
  @ApiPropertyOptional({ enum: ACCOUNT_CURRENCIES })
  @IsOptional()
  @IsIn(ACCOUNT_CURRENCIES)
  currency?: AccountCurrency;
  @ApiProperty({ type: String, nullable: true, description: 'Re-points this posting key to it' })
  @IsOptional()
  @IsString()
  key: string | null;
}

@ApiSchema({ name: 'ChartImportRequest' })
export class ChartImportRequestDto {
  @ApiProperty({ type: [ChartGroupRowDto] })
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => ChartGroupRowDto)
  groups: ChartGroupRowDto[];
  @ApiProperty({ type: [ChartAccountRowDto] })
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ChartAccountRowDto)
  accounts: ChartAccountRowDto[];
  @ApiProperty({ type: [String], description: 'Accounts of the old chart to make inactive' })
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  inactiveCodes: string[];
}

@ApiSchema({ name: 'ChartImportResult' })
export class ChartImportResultDto {
  @ApiProperty() created: number;
  @ApiProperty() updated: number;
  @ApiProperty() unchanged: number;
  @ApiProperty() inactive: number;
  @ApiProperty({ type: [String] }) rulesMoved: string[];
}

@ApiSchema({ name: 'GlAccountRequest' })
export class GlAccountRequestDto {
  @ApiProperty({ example: '120102' }) @Transform(trimmed) @IsString() @Matches(CODE) code: string;
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxName })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxName)
  name: string;
  @ApiPropertyOptional({ enum: GL_ACCOUNT_KINDS, description: 'Left out: from the code' })
  @IsOptional()
  @IsIn(GL_ACCOUNT_KINDS)
  kind?: GlAccountKind;
  @ApiPropertyOptional({ enum: ACCOUNT_JOURNALS, enumName: 'AccountJournal' })
  @IsOptional()
  @IsIn(ACCOUNT_JOURNALS)
  journal?: AccountJournal;
  @ApiPropertyOptional({ enum: ACCOUNT_CURRENCIES })
  @IsOptional()
  @IsIn(ACCOUNT_CURRENCIES)
  currency?: AccountCurrency;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Its group (ADR-0239)' })
  @IsOptional()
  @IsInt()
  groupId?: number | null;
}

@ApiSchema({ name: 'GlAccountPatch' })
export class GlAccountPatchDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trimmed) @IsString() @Matches(CODE) code?: string;
  @ApiPropertyOptional({ maxLength: FINANCE_LIMITS.maxName })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxName)
  name?: string;
  @ApiPropertyOptional({ enum: GL_ACCOUNT_KINDS })
  @IsOptional()
  @IsIn(GL_ACCOUNT_KINDS)
  kind?: GlAccountKind;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: AccountStatus;
  @ApiPropertyOptional({ enum: ACCOUNT_JOURNALS, enumName: 'AccountJournal' })
  @IsOptional()
  @IsIn(ACCOUNT_JOURNALS)
  journal?: AccountJournal;
  @ApiPropertyOptional({ enum: ACCOUNT_CURRENCIES })
  @IsOptional()
  @IsIn(ACCOUNT_CURRENCIES)
  currency?: AccountCurrency;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Moves it to this group (ADR-0239); null: no group; left out: stays',
  })
  @IsOptional()
  @IsInt()
  groupId?: number | null;
}

@ApiSchema({ name: 'GlAccountRoleRequest' })
export class GlAccountRoleRequestDto {
  @ApiProperty({ enum: GL_ROLES, nullable: true, description: 'null takes the role away' })
  @IsOptional()
  @IsIn(GL_ROLES)
  role: GlRole | null;
}

@ApiSchema({ name: 'AccountLedgerLine' })
export class AccountLedgerLineDto {
  @ApiProperty() id: number;
  @ApiProperty() entryId: number;
  @ApiProperty({ example: 'Ж-20261016-0003' }) entryNumber: string;
  @ApiProperty({ example: '2026-10-16' }) entryDate: string;
  @ApiProperty() entryDescription: string;
  @ApiProperty({ enum: JOURNAL_SOURCES }) source: JournalSource;
  @ApiProperty() lineNo: number;
  @ApiProperty({ example: '150000.00' }) debit: string;
  @ApiProperty({ example: '0.00' }) credit: string;
  @ApiProperty({ type: Number, nullable: true }) customerId: number | null;
  @ApiProperty({ type: String, nullable: true }) customerName: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The core’s party of the line' })
  partyId: string | null;
  @ApiProperty({ type: String, nullable: true }) partyName: string | null;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ example: '150000.00', description: 'debit − credit after this line' })
  balanceAfter: string;
}

export class AccountLedgerQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ description: 'The lines of one party only (ADR-0117 #2)' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,18}$/)
  partyId?: string;
}

@ApiSchema({ name: 'AccountParty' })
export class AccountPartyDto {
  @ApiProperty() partyId: string;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'COMPANY, INDIVIDUAL, EMPLOYEE, OTHER…' }) kind: string;
  @ApiProperty() lineCount: number;
}

export class AccountPartiesQueryDto {
  @ApiPropertyOptional({ description: 'Part of the party’s name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

@ApiSchema({ name: 'AccountLedgerPage' })
export class AccountLedgerPageDto {
  @ApiProperty({ type: [AccountLedgerLineDto] }) data: AccountLedgerLineDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ example: '0.00', description: 'The balance before `from`' }) opening: string;
}

// ---------------------------------------------------------------- money accounts

@ApiSchema({ name: 'MoneyAccount' })
export class MoneyAccountDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'CASH-1' }) code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: MONEY_ACCOUNT_KINDS }) kind: MoneyAccountKind;
  @ApiProperty({ type: Number, nullable: true }) branchId: number | null;
  @ApiProperty({ type: String, nullable: true }) branchName: string | null;
  @ApiProperty({ type: String, nullable: true }) bankName: string | null;
  @ApiProperty({ type: String, nullable: true }) bankAccountNo: string | null;
  @ApiProperty({ type: String, nullable: true }) iban: string | null;
  @ApiProperty({ type: String, nullable: true }) accountHolder: string | null;
  @ApiProperty() glAccountId: number;
  @ApiProperty({ example: '100101' }) glAccountCode: string;
  @ApiProperty() glAccountName: string;
  @ApiProperty({ description: '«Харилцагчид харуулах»: the customer app lists it (ADR-0079 #7)' })
  showToCustomers: boolean;
  @ApiProperty({ enum: STATUSES }) status: AccountStatus;
  @ApiProperty({ example: '250000.00', description: 'Σ in − Σ out of the posted vouchers' })
  balance: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt: string;
}

@ApiSchema({ name: 'MoneyAccountRequest' })
export class MoneyAccountRequestDto {
  @ApiProperty({ example: 'KHAN-1' }) @Transform(trimmed) @IsString() @Matches(CODE) code: string;
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxName })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxName)
  name: string;
  @ApiProperty({ enum: MONEY_ACCOUNT_KINDS }) @IsIn(MONEY_ACCOUNT_KINDS) kind: MoneyAccountKind;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  branchId?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(120)
  bankName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(40)
  bankAccountNo?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(40)
  iban?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(120)
  accountHolder?: string | null;
  @ApiProperty({ description: 'The asset account the vouchers hit' })
  @IsInt()
  @Min(1)
  glAccountId: number;
  @ApiPropertyOptional({ description: 'Shown in the customer app; bank accounts only' })
  @IsOptional()
  @IsBoolean()
  showToCustomers?: boolean;
}

@ApiSchema({ name: 'MoneyAccountPatch' })
export class MoneyAccountPatchDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trimmed) @IsString() @Matches(CODE) code?: string;
  @ApiPropertyOptional({ maxLength: FINANCE_LIMITS.maxName })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxName)
  name?: string;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  branchId?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(120)
  bankName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(40)
  bankAccountNo?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(40)
  iban?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(120)
  accountHolder?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) glAccountId?: number;
  @ApiPropertyOptional({ description: 'Shown in the customer app; bank accounts only' })
  @IsOptional()
  @IsBoolean()
  showToCustomers?: boolean;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES) status?: AccountStatus;
}

// ---------------------------------------------------------------- journal

@ApiSchema({ name: 'JournalLineRequest' })
export class JournalLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) accountId: number;
  @ApiPropertyOptional({ example: '150000', description: 'Default 0' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  debit?: string;
  @ApiPropertyOptional({ example: '0', description: 'Default 0' })
  @IsOptional()
  @IsString()
  @Matches(MONEY)
  credit?: string;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  customerId?: number | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'The supplier of a line on the payables (F3)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  supplierId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  moneyAccountId?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: FINANCE_LIMITS.maxDescription })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxDescription)
  description?: string | null;
}

@ApiSchema({ name: 'JournalEntryRequest' })
export class JournalEntryRequestDto {
  @ApiProperty({ example: '2026-10-16' }) @IsDateOnly() entryDate: string;
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxDescription })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxDescription)
  description: string;
  @ApiProperty({ type: [JournalLineRequestDto] })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(FINANCE_LIMITS.maxJournalLines)
  @ValidateNested({ each: true })
  @Type(() => JournalLineRequestDto)
  lines: JournalLineRequestDto[];
}

@ApiSchema({ name: 'TransactionParty' })
export class TransactionPartyDto {
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  customerId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  supplierId?: number | null;
}

@ApiSchema({ name: 'AccountTransactionRequest' })
export class AccountTransactionRequestDto {
  @ApiProperty({ enum: ACCOUNT_JOURNALS, enumName: 'AccountJournal' })
  @IsIn(ACCOUNT_JOURNALS)
  journal: AccountJournal;
  @ApiProperty({ example: '2026-11-05' }) @IsDateOnly() entryDate: string;
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxDescription })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxDescription)
  description: string;
  @ApiProperty() @IsInt() @Min(1) accountId: number;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) @IsIn(['DEBIT', 'CREDIT']) side: 'DEBIT' | 'CREDIT';
  @ApiProperty() @IsInt() @Min(1) counterAccountId: number;
  @ApiProperty({ example: '150000' }) @IsString() @Matches(MONEY) amount: string;
  @ApiPropertyOptional({ type: TransactionPartyDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => TransactionPartyDto)
  party?: TransactionPartyDto | null;
  @ApiPropertyOptional({ type: TransactionPartyDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => TransactionPartyDto)
  counterParty?: TransactionPartyDto | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() withVat?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() withCityTax?: boolean;
}

@ApiSchema({ name: 'JournalCorrectRequest' })
export class JournalCorrectRequestDto extends JournalEntryRequestDto {
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxDescription, description: 'Why it is corrected' })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(FINANCE_LIMITS.maxDescription)
  reason: string;
}

@ApiSchema({ name: 'JournalReverseRequest' })
export class JournalReverseRequestDto {
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxDescription })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxDescription)
  description: string;
}

@ApiSchema({ name: 'JournalEntry' })
export class JournalEntryDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'Ж-20261016-0003' }) number: string;
  @ApiProperty({ example: '2026-10-16' }) entryDate: string;
  @ApiProperty() description: string;
  @ApiProperty({ enum: JOURNAL_SOURCES }) source: JournalSource;
  @ApiProperty({ enum: JOURNAL_SOURCE_DOC_TYPES, nullable: true })
  sourceType: JournalSourceDocType | null;
  @ApiProperty({ type: Number, nullable: true }) sourceId: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'The document behind it' })
  sourceNumber: string | null;
  @ApiProperty({ type: Number, nullable: true }) reversesId: number | null;
  @ApiProperty({ type: String, nullable: true }) reversesNumber: string | null;
  @ApiProperty({ type: Number, nullable: true }) reversedById: number | null;
  @ApiProperty({ type: String, nullable: true }) reversedByNumber: string | null;
  @ApiProperty({ example: '150000.00', description: 'Σ debit' }) amount: string;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: String, nullable: true }) postedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'JournalLine' })
export class JournalLineDto {
  @ApiProperty() id: number;
  @ApiProperty() lineNo: number;
  @ApiProperty() accountId: number;
  @ApiProperty({ example: '120101' }) accountCode: string;
  @ApiProperty() accountName: string;
  @ApiProperty({ example: '150000.00' }) debit: string;
  @ApiProperty({ example: '0.00' }) credit: string;
  @ApiProperty({ type: Number, nullable: true }) customerId: number | null;
  @ApiProperty({ type: String, nullable: true }) customerName: string | null;
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty({ type: String, nullable: true }) supplierName: string | null;
  @ApiProperty({ type: Number, nullable: true }) moneyAccountId: number | null;
  @ApiProperty({ type: String, nullable: true }) moneyAccountName: string | null;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
}

@ApiSchema({ name: 'JournalCorrectionLink' })
export class JournalCorrectionLinkDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'Ж-20261016-0003' }) number: string;
  @ApiProperty() reason: string;
  @ApiProperty({ type: String, nullable: true }) byName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
}

@ApiSchema({ name: 'JournalEntryDetail' })
export class JournalEntryDetailDto extends JournalEntryDto {
  @ApiProperty({ type: [JournalLineDto] }) lines: JournalLineDto[];
  @ApiProperty({
    enum: JOURNAL_CORRECTABLE,
    enumName: 'JournalCorrectable',
    description: 'Whether the entry can be corrected, or why not (ADR-0323)',
  })
  correctable: JournalCorrectable;
  @ApiProperty({ type: JournalCorrectionLinkDto, nullable: true })
  corrects: JournalCorrectionLinkDto | null;
  @ApiProperty({ type: JournalCorrectionLinkDto, nullable: true })
  correctedBy: JournalCorrectionLinkDto | null;
  @ApiProperty({
    type: [JournalCorrectionLinkDto],
    description: 'Earlier versions, newest first: the correction history (ADR-0333)',
  })
  history: JournalCorrectionLinkDto[];
}

@ApiSchema({ name: 'JournalListQuery' })
export class JournalListQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ enum: JOURNAL_SOURCES })
  @IsOptional()
  @IsIn(JOURNAL_SOURCES)
  source?: JournalSource;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) accountId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) customerId?: number;
  @ApiPropertyOptional({ enum: ACCOUNT_JOURNALS, enumName: 'AccountJournal' })
  @IsOptional()
  @IsIn(ACCOUNT_JOURNALS)
  journal?: AccountJournal;
  @ApiPropertyOptional({
    description: 'Leave out an entry taken back on its own day and that reversal (ADR-0326)',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  hideCancelled?: boolean;
}

@ApiSchema({ name: 'JournalPage' })
export class JournalPageDto {
  @ApiProperty({ type: [JournalEntryDto] }) data: JournalEntryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

// ---------------------------------------------------------------- invoices

@ApiSchema({ name: 'VatWaiver' })
export class VatWaiverDto {
  @ApiProperty() id: number;
  @ApiProperty() invoiceId: number;
  @ApiProperty({ enum: VAT_WAIVER_STATUSES }) status: VatWaiverStatus;
  @ApiProperty({ example: '2026-11-23', description: "The entry's date" }) waiverDate: string;
  @ApiProperty({ example: '2.00' }) pct: string;
  @ApiProperty({ example: '150000.00', description: 'The invoice total less its credit notes' })
  baseAmount: string;
  @ApiProperty({ example: '3000.00' }) amount: string;
  @ApiProperty({ example: '520201' }) accountCode: string;
  @ApiProperty({ example: 'Борлуулалтын хөнгөлөлт' }) description: string;
  @ApiProperty({ type: String, nullable: true, example: 'НХ-20261123-0001' })
  documentNumber: string | null;
  @ApiProperty({ type: Number, nullable: true }) journalEntryId: number | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reversedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) reversedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) reverseReason: string | null;
}

@ApiSchema({ name: 'VatWaiverPreview' })
export class VatWaiverPreviewDto {
  @ApiProperty({ example: '2.00' }) pct: string;
  @ApiProperty({ example: '150000.00' }) baseAmount: string;
  @ApiProperty({ example: '3000.00', description: 'What a waiver would take today' })
  amount: string;
  @ApiProperty({
    enum: VAT_WAIVER_BLOCKS,
    nullable: true,
    description: 'Why a waiver would be refused now; null when it would go through',
  })
  blockedBy: VatWaiverBlock | null;
}

@ApiSchema({ name: 'InvoiceReceiptRef' })
export class InvoiceReceiptRefDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: RECEIPT_TYPES }) receiptType: string;
  @ApiProperty({ enum: WHOLESALE_RECEIPT_STATUSES }) status: WholesaleReceiptStatus;
}

@ApiSchema({ name: 'VatWaiverReverseRequest' })
export class VatWaiverReverseRequestDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: FINANCE_LIMITS.maxReason })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxReason)
  reason?: string | null;
}

@ApiSchema({ name: 'Invoice' })
export class InvoiceDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'Н-20261016-0001' }) number: string;
  @ApiProperty({ enum: INVOICE_STATUSES }) status: InvoiceStatus;
  @ApiProperty({ enum: SETTLEMENTS }) settlement: Settlement;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty({ type: Number, nullable: true }) orderId: number | null;
  @ApiProperty({ type: String, nullable: true }) orderNumber: string | null;
  @ApiProperty({ type: Number, nullable: true }) branchId: number | null;
  @ApiProperty({ type: String, nullable: true }) branchName: string | null;
  @ApiProperty({ example: '2026-10-16' }) invoiceDate: string;
  @ApiProperty({ example: '2026-11-15' }) dueDate: string;
  @ApiProperty({ description: 'Issued, not settled and past due today' }) overdue: boolean;
  @ApiProperty({ enum: PAYMENT_METHODS }) paymentMethod: PaymentMethod;
  @ApiProperty({ example: '150000.00' }) subtotal: string;
  @ApiProperty({ example: '0.00' }) discountTotal: string;
  @ApiProperty({ example: '150000.00' }) total: string;
  @ApiProperty({ example: '13636.36' }) vatTotal: string;
  @ApiProperty({ example: '0.00' }) cityTaxTotal: string;
  @ApiProperty({ example: '150000.00' }) openAmount: string;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({
    type: () => VatWaiverDto,
    nullable: true,
    description: 'ADR-0240: its live VAT waiver («НӨАТ авахгүй»); null while it takes the receipt',
  })
  vatWaiver: VatWaiverDto | null;
  @ApiProperty({ type: () => VatWaiverPreviewDto }) vatWaiverPreview: VatWaiverPreviewDto;
  @ApiProperty({
    type: () => InvoiceReceiptRefDto,
    nullable: true,
    description: 'Its e-Barimt receipt in short; null when it has none',
  })
  receipt: InvoiceReceiptRefDto | null;
}

@ApiSchema({ name: 'InvoiceLine' })
export class InvoiceLineDto {
  @ApiProperty() id: number;
  @ApiProperty() lineNo: number;
  @ApiProperty({ type: Number, nullable: true }) orderLineId: number | null;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty({ example: 'хайрцаг' }) uomName: string;
  @ApiProperty({ enum: PRICE_BASES }) basis: PriceBasis;
  @ApiProperty({ example: '2' }) qty: string;
  @ApiProperty({ example: '20' }) factorSnapshot: string;
  @ApiProperty({ example: '40' }) qtyBase: string;
  @ApiProperty({ type: Number, nullable: true }) warehouseId: number | null;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty({ example: '20000.00' }) listPrice: string;
  @ApiProperty({ example: '20000.00' }) unitPrice: string;
  @ApiProperty({ example: '40000.00' }) subtotal: string;
  @ApiProperty({ example: '0.00' }) discountAmount: string;
  @ApiProperty({ example: '40000.00' }) total: string;
  @ApiProperty({ enum: VAT_TYPES }) vatType: VatType;
  @ApiProperty({ example: '10.00' }) vatRatePct: string;
  @ApiProperty({ example: '0.00' }) cityTaxRatePct: string;
  @ApiProperty({ example: '3636.36' }) vatAmount: string;
  @ApiProperty({ example: '0.00' }) cityTaxAmount: string;
  @ApiProperty({ example: '0', description: 'Base units credit notes took back' })
  returnedBase: string;
}

@ApiSchema({ name: 'InvoiceAllocation' })
export class InvoiceAllocationDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ALLOCATION_SOURCES }) sourceType: AllocationSource;
  @ApiProperty() sourceId: number;
  @ApiProperty({ example: 'Т-20261016-0002' }) sourceNumber: string;
  @ApiProperty({ example: '2026-10-16' }) sourceDate: string;
  @ApiProperty({ example: '50000.00' }) amount: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) voidedAt: string | null;
}

@ApiSchema({ name: 'InvoiceCreditNoteRef' })
export class InvoiceCreditNoteRefDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'К-20261017-0001' }) number: string;
  @ApiProperty({ example: '2026-10-17' }) noteDate: string;
  @ApiProperty({ example: '20000.00' }) total: string;
}

@ApiSchema({ name: 'InvoiceDetail' })
export class InvoiceDetailDto extends InvoiceDto {
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: Number, nullable: true }) journalEntryId: number | null;
  @ApiProperty({ type: String, nullable: true }) journalNumber: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) voidedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) voidedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) voidReason: string | null;
  @ApiProperty({ type: Number, nullable: true }) voidJournalEntryId: number | null;
  @ApiProperty({ type: [InvoiceLineDto] }) lines: InvoiceLineDto[];
  @ApiProperty({ type: [InvoiceAllocationDto] }) allocations: InvoiceAllocationDto[];
  @ApiProperty({ type: [InvoiceCreditNoteRefDto] }) creditNotes: InvoiceCreditNoteRefDto[];
  @ApiProperty({
    type: () => EbarimtReceiptDto,
    nullable: true,
    description: 'ADR-0185: its e-Barimt receipt; null when the sale asked for none',
  })
  ebarimt: EbarimtReceiptDto | null;
}

@ApiSchema({ name: 'InvoiceListQuery' })
export class InvoiceListQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ description: 'Part of the number, the order number or the customer' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) customerId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) orderId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) branchId?: number;
  @ApiPropertyOptional({ enum: SETTLEMENTS })
  @IsOptional()
  @IsIn(SETTLEMENTS)
  settlement?: Settlement;
  @ApiPropertyOptional({ enum: INVOICE_STATUSES })
  @IsOptional()
  @IsIn(INVOICE_STATUSES)
  status?: InvoiceStatus;
  @ApiPropertyOptional({ description: 'Only overdue invoices' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  overdue?: boolean;
  @ApiPropertyOptional({
    description: 'ADR-0240: true = only invoices with a VAT waiver, false = only those without',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  vatWaived?: boolean;
}

@ApiSchema({ name: 'InvoicePage' })
export class InvoicePageDto {
  @ApiProperty({ type: [InvoiceDto] }) data: InvoiceDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Matches; first page only' })
  total: number | null;
}

// ---------------------------------------------------------------- credit notes

@ApiSchema({ name: 'CreditNoteLineRequest' })
export class CreditNoteLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) invoiceLineId: number;
  @ApiProperty({ example: '1', description: "In the invoice line's unit" })
  @IsString()
  @Matches(QTY)
  qty: string;
}

@ApiSchema({ name: 'CreditNoteRequest' })
export class CreditNoteRequestDto {
  @ApiProperty() @IsInt() @Min(1) invoiceId: number;
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxReason })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxReason)
  reason: string;
  @ApiPropertyOptional({ example: '2026-10-17', description: 'Default today' })
  @IsOptional()
  @IsDateOnly()
  noteDate?: string | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Where the goods go back; null = nothing comes back',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  warehouseId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Default the RETURNS bin' })
  @IsOptional()
  @IsInt()
  @Min(1)
  binId?: number | null;
  @ApiProperty({ type: [CreditNoteLineRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FINANCE_LIMITS.maxCreditNoteLines)
  @ValidateNested({ each: true })
  @Type(() => CreditNoteLineRequestDto)
  lines: CreditNoteLineRequestDto[];
}

@ApiSchema({ name: 'CreditNote' })
export class CreditNoteDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'К-20261017-0001' }) number: string;
  @ApiProperty() invoiceId: number;
  @ApiProperty({ example: 'Н-20261016-0001' }) invoiceNumber: string;
  @ApiProperty() customerId: number;
  @ApiProperty() customerCode: string;
  @ApiProperty() customerName: string;
  @ApiProperty({ example: '2026-10-17' }) noteDate: string;
  @ApiProperty() reason: string;
  @ApiProperty({ type: Number, nullable: true }) warehouseId: number | null;
  @ApiProperty({ type: String, nullable: true }) warehouseName: string | null;
  @ApiProperty({ type: Number, nullable: true }) binId: number | null;
  @ApiProperty({ type: String, nullable: true }) binCode: string | null;
  @ApiProperty({ example: '20000.00' }) subtotal: string;
  @ApiProperty({ example: '0.00' }) discountTotal: string;
  @ApiProperty({ example: '20000.00' }) total: string;
  @ApiProperty({ example: '1818.18' }) vatTotal: string;
  @ApiProperty({ example: '0.00' }) cityTaxTotal: string;
  @ApiProperty({ example: '20000.00', description: 'What it settled of the invoice' })
  allocatedAmount: string;
  @ApiProperty({ type: Number, nullable: true }) journalEntryId: number | null;
  @ApiProperty({ type: String, nullable: true }) journalNumber: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
}

@ApiSchema({ name: 'CreditNoteLine' })
export class CreditNoteLineDto {
  @ApiProperty() id: number;
  @ApiProperty() lineNo: number;
  @ApiProperty() invoiceLineId: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty({ example: 'хайрцаг' }) uomName: string;
  @ApiProperty({ example: '1' }) qty: string;
  @ApiProperty({ example: '20' }) factorSnapshot: string;
  @ApiProperty({ example: '20' }) qtyBase: string;
  @ApiProperty({ example: '20000.00' }) unitPrice: string;
  @ApiProperty({ example: '20000.00' }) subtotal: string;
  @ApiProperty({ example: '0.00' }) discountAmount: string;
  @ApiProperty({ example: '20000.00' }) total: string;
  @ApiProperty({ example: '1818.18' }) vatAmount: string;
  @ApiProperty({ example: '0.00' }) cityTaxAmount: string;
}

@ApiSchema({ name: 'CreditNoteDetail' })
export class CreditNoteDetailDto extends CreditNoteDto {
  @ApiProperty({ type: [CreditNoteLineDto] }) lines: CreditNoteLineDto[];
}

@ApiSchema({ name: 'CreditNoteListQuery' })
export class CreditNoteListQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) invoiceId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) customerId?: number;
}

@ApiSchema({ name: 'CreditNotePage' })
export class CreditNotePageDto {
  @ApiProperty({ type: [CreditNoteDto] }) data: CreditNoteDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

// ---------------------------------------------------------------- payments

@ApiSchema({ name: 'PaymentAllocationRequest' })
export class PaymentAllocationRequestDto {
  @ApiProperty() @IsInt() @Min(1) invoiceId: number;
  @ApiProperty({ example: '50000' }) @IsString() @Matches(MONEY) amount: string;
}

@ApiSchema({ name: 'PaymentRequest' })
export class PaymentRequestDto {
  @ApiProperty({ enum: PAYMENT_KINDS }) @IsIn(PAYMENT_KINDS) kind: PaymentKind;
  @ApiProperty() @IsInt() @Min(1) moneyAccountId: number;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Customer kinds' })
  @IsOptional()
  @IsInt()
  @Min(1)
  customerId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Other income or expense' })
  @IsOptional()
  @IsInt()
  @Min(1)
  glAccountId?: number | null;
  @ApiProperty({ example: '150000' }) @IsString() @Matches(MONEY) amount: string;
  @ApiProperty({ example: '2026-10-16' }) @IsDateOnly() paidOn: string;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: FINANCE_LIMITS.maxDescription })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxDescription)
  description?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: FINANCE_LIMITS.maxReference,
    description: 'A bank reference or a receipt number',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxReference)
  reference?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(120)
  counterpartyName?: string | null;
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'The driver or staff member who handed the money in',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  collectedBy?: number | null;
  @ApiPropertyOptional({
    type: [PaymentAllocationRequestDto],
    nullable: true,
    description: 'What a customer payment settles; omitted = oldest due first',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FINANCE_LIMITS.maxAllocations)
  @ValidateNested({ each: true })
  @Type(() => PaymentAllocationRequestDto)
  allocations?: PaymentAllocationRequestDto[] | null;
}

@ApiSchema({ name: 'Payment' })
export class PaymentDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'Т-20261016-0002' }) number: string;
  @ApiProperty({ enum: PAYMENT_STATUSES }) status: PaymentStatus;
  @ApiProperty({ enum: PAYMENT_KINDS }) kind: PaymentKind;
  @ApiProperty({ enum: PAYMENT_DIRECTIONS }) direction: PaymentDirection;
  @ApiProperty() moneyAccountId: number;
  @ApiProperty({ example: 'CASH-1' }) moneyAccountCode: string;
  @ApiProperty() moneyAccountName: string;
  @ApiProperty({ type: Number, nullable: true }) customerId: number | null;
  @ApiProperty({ type: String, nullable: true }) customerCode: string | null;
  @ApiProperty({ type: String, nullable: true }) customerName: string | null;
  @ApiProperty({ type: Number, nullable: true }) glAccountId: number | null;
  @ApiProperty({ type: String, nullable: true }) glAccountCode: string | null;
  @ApiProperty({ type: String, nullable: true }) glAccountName: string | null;
  @ApiProperty({ example: '150000.00' }) amount: string;
  @ApiProperty({ example: '150000.00', description: 'Settled by its live allocations' })
  allocatedAmount: string;
  @ApiProperty({ example: '2026-10-16' }) paidOn: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: String, nullable: true }) reference: string | null;
  @ApiProperty({ type: String, nullable: true }) counterpartyName: string | null;
  @ApiProperty({ type: Number, nullable: true }) collectedBy: number | null;
  @ApiProperty({ type: String, nullable: true }) collectedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
}

@ApiSchema({ name: 'PaymentAllocation' })
export class PaymentAllocationDto {
  @ApiProperty() id: number;
  @ApiProperty() invoiceId: number;
  @ApiProperty({ example: 'Н-20261016-0001' }) invoiceNumber: string;
  @ApiProperty({ example: '2026-11-15' }) invoiceDueDate: string;
  @ApiProperty({ example: '50000.00' }) amount: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) voidedAt: string | null;
}

@ApiSchema({ name: 'PaymentDetail' })
export class PaymentDetailDto extends PaymentDto {
  @ApiProperty({ type: Number, nullable: true }) journalEntryId: number | null;
  @ApiProperty({ type: String, nullable: true }) journalNumber: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) voidedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) voidedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) voidReason: string | null;
  @ApiProperty({ type: Number, nullable: true }) voidJournalEntryId: number | null;
  @ApiProperty({ type: [PaymentAllocationDto] }) allocations: PaymentAllocationDto[];
}

/** A voucher deleted for good (ADR-0362 #10). */
@ApiSchema({ name: 'PaymentDeleted' })
export class PaymentDeletedDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty({ description: 'Its row in «Архив»' }) archiveId: number;
}

@ApiSchema({ name: 'PaymentListQuery' })
export class PaymentListQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ description: 'Part of the number, reference, counterparty or customer' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) moneyAccountId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) customerId?: number;
  @ApiPropertyOptional({ enum: PAYMENT_KINDS })
  @IsOptional()
  @IsIn(PAYMENT_KINDS)
  kind?: PaymentKind;
  @ApiPropertyOptional({ enum: PAYMENT_DIRECTIONS })
  @IsOptional()
  @IsIn(PAYMENT_DIRECTIONS)
  direction?: PaymentDirection;
  @ApiPropertyOptional({ enum: PAYMENT_STATUSES })
  @IsOptional()
  @IsIn(PAYMENT_STATUSES)
  status?: PaymentStatus;
}

@ApiSchema({ name: 'PaymentPage' })
export class PaymentPageDto {
  @ApiProperty({ type: [PaymentDto] }) data: PaymentDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Matches; first page only' })
  total: number | null;
}

@ApiSchema({ name: 'CashBookRow' })
export class CashBookRowDto extends PaymentDto {
  @ApiProperty({ example: '250000.00', description: "The account's balance after this voucher" })
  balanceAfter: string;
}

@ApiSchema({ name: 'CashBookPage' })
export class CashBookPageDto {
  @ApiProperty({ type: [CashBookRowDto] }) data: CashBookRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ example: '0.00', description: 'The balance before `from`' }) opening: string;
}

// ---------------------------------------------------------------- receivables

@ApiSchema({ name: 'Aging' })
export class AgingDto {
  @ApiProperty({ example: '150000.00' }) NOT_DUE: string;
  @ApiProperty({ example: '0.00' }) D1_30: string;
  @ApiProperty({ example: '0.00' }) D31_60: string;
  @ApiProperty({ example: '0.00' }) D61_90: string;
  @ApiProperty({ example: '0.00' }) D90_PLUS: string;
}

export const AGING_KEYS = AGING_BUCKETS;

@ApiSchema({ name: 'CustomerBalance' })
export class CustomerBalanceDto {
  @ApiProperty() customerId: number;
  @ApiProperty({ example: '0099' }) code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: STATUSES }) status: string;
  @ApiProperty({ type: String, nullable: true, example: '5000000.00' }) creditLimit: string | null;
  @ApiProperty() creditHold: boolean;
  @ApiProperty({ enum: SETTLEMENT_GROUPS, description: 'When the invoices fall due (ADR-0101)' })
  settlementGroup: SettlementGroup;
  @ApiProperty({ example: '150000.00', description: 'Negative = in advance' }) balance: string;
  @ApiProperty() openInvoices: number;
  @ApiProperty({ example: '0.00' }) overdueAmount: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-15' }) oldestDueDate:
    string | null;
  @ApiProperty({ type: AgingDto }) aging: AgingDto;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
}

@ApiSchema({ name: 'CustomerStatementTotalsQuery' })
export class CustomerStatementTotalsQueryDto {
  @ApiProperty({ example: '2026-10-21' }) @IsDateOnly() from: string;
  @ApiProperty({ example: '2026-11-20', description: 'Cut to today when later' })
  @IsDateOnly()
  to: string;
}

/** A customer's totals for a range (ADR-0216): the customer app's statement, for staff. */
@ApiSchema({ name: 'CustomerStatementTotals' })
export class CustomerStatementTotalsDto {
  @ApiProperty({ example: '2026-10-21' }) from: string;
  @ApiProperty({ example: '2026-11-17', description: 'The range end, cut to today' }) to: string;
  @ApiProperty({ example: '100000.00', description: 'The balance before `from`' }) opening: string;
  @ApiProperty({ example: '250000.00' }) totalDebit: string;
  @ApiProperty({ example: '50000.00' }) totalCredit: string;
  @ApiProperty({ example: '300000.00' }) closing: string;
}

@ApiSchema({ name: 'CustomerBalancesQuery' })
export class CustomerBalancesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "Part of a customer's name or code" })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional({ description: 'Only customers with an overdue amount' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  overdue?: boolean;
}

@ApiSchema({ name: 'CustomerBalancesPage' })
export class CustomerBalancesPageDto {
  @ApiProperty({ type: [CustomerBalanceDto] }) data: CustomerBalanceDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'LedgerErkhetEntry' })
export class LedgerErkhetEntryDto {
  @ApiProperty({ enum: ['TR', 'OPENING'], description: 'A transaction or an opening balance' })
  kind: 'TR' | 'OPENING';

  @ApiProperty({
    type: String,
    nullable: true,
    description: '«account:transaction» for `GET erkhet/ledger/links`; null for an opening balance',
  })
  key: string | null;

  @ApiProperty({ type: String, nullable: true, description: "Erkhet's «Баримтын дугаар»" })
  billNumber: string | null;

  @ApiProperty({ type: String, nullable: true, description: "Erkhet's «Гүйлгээний утга»" })
  text: string | null;
}

@ApiSchema({ name: 'LedgerEntry' })
export class LedgerEntryDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: '2026-10-16' }) entryDate: string;
  @ApiProperty({ enum: AR_ENTRY_KINDS }) kind: ArEntryKind;
  @ApiProperty({ enum: FINANCE_DOC_KINDS }) docType: FinanceDocKind;
  @ApiProperty() docId: number;
  @ApiProperty({ example: 'Н-20261016-0001' }) docNumber: string;
  @ApiProperty({ example: '150000.00' }) debit: string;
  @ApiProperty({ example: '0.00' }) credit: string;
  @ApiProperty({ example: '150000.00' }) balanceAfter: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiPropertyOptional({
    type: LedgerErkhetEntryDto,
    nullable: true,
    description: "Set when the line is a copy of Erkhet's books (ADR-0219); always sent",
  })
  erkhet: LedgerErkhetEntryDto | null;
}

@ApiSchema({ name: 'CustomerLedgerPage' })
export class CustomerLedgerPageDto {
  @ApiProperty({ type: [LedgerEntryDto] }) data: LedgerEntryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ example: '0.00', description: 'The balance before `from`' }) opening: string;
}

@ApiSchema({ name: 'FinanceAttention' })
export class FinanceAttentionDto {
  @ApiProperty({ example: '0.00' }) overdueAmount: string;
  @ApiProperty() overdueCustomers: number;
  @ApiProperty({ example: '150000.00' }) openAmount: string;
  @ApiProperty() openInvoices: number;
}

// ---------------------------------------------------------------- manual allocation (F2, ADR-0090)

@ApiSchema({ name: 'OpenItem' })
export class OpenItemDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) side: 'DEBIT' | 'CREDIT';
  @ApiProperty({ enum: AR_ENTRY_KINDS }) kind: ArEntryKind;
  @ApiProperty({ enum: FINANCE_DOC_KINDS, description: 'Where the document opens' })
  documentType: FinanceDocKind;
  @ApiProperty() documentId: number;
  @ApiProperty({ example: 'Н-20261016-0001' }) number: string;
  @ApiProperty({ example: '2026-10-16' }) itemDate: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-15' }) dueDate: string | null;
  @ApiProperty({ example: '150000.00' }) amount: string;
  @ApiProperty({ example: '50000.00' }) openAmount: string;
}

@ApiSchema({ name: 'OpenItemList' })
export class OpenItemListDto {
  @ApiProperty({ type: [OpenItemDto] }) data: OpenItemDto[];
}

@ApiSchema({ name: 'AllocationPairRequest' })
export class AllocationPairRequestDto {
  @ApiProperty() @IsInt() @Min(1) debitItemId: number;
  @ApiProperty() @IsInt() @Min(1) creditItemId: number;
  @ApiProperty({ example: '12000' }) @IsString() @Matches(MONEY) amount: string;
}

@ApiSchema({ name: 'AllocationRequest' })
export class AllocationRequestDto {
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'A customer, or…' })
  @IsOptional()
  @IsInt()
  @Min(1)
  customerId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: '…a supplier (F3)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  supplierId?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: '2026-11-03' })
  @IsOptional()
  @IsDateOnly()
  date?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: FINANCE_LIMITS.maxDescription })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxDescription)
  description?: string | null;
  @ApiProperty({ type: [AllocationPairRequestDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AllocationPairRequestDto)
  pairs: AllocationPairRequestDto[];
}

@ApiSchema({ name: 'AllocationPair' })
export class AllocationPairDto {
  @ApiProperty() debitItemId: number;
  @ApiProperty() creditItemId: number;
  @ApiProperty({ example: '12000.00' }) amount: string;
}

@ApiSchema({ name: 'Allocation' })
export class AllocationDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'Х-20261103-0001' }) number: string;
  @ApiProperty({ example: '2026-11-03' }) date: string;
  @ApiProperty({ type: Number, nullable: true }) customerId: number | null;
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty({ example: '12000.00' }) amount: string;
  @ApiProperty({ type: [AllocationPairDto] }) pairs: AllocationPairDto[];
}

@ApiSchema({ name: 'AllocationReversal' })
export class AllocationReversalDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: 'Х-20261103-0001' }) number: string;
}

// ---------------------------------------------------------------- payables (F3, ADR-0091)

@ApiSchema({ name: 'SupplierBalance' })
export class SupplierBalanceDto {
  @ApiProperty() supplierId: number;
  @ApiProperty({ example: '0012' }) code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: STATUSES }) status: string;
  @ApiProperty({
    example: '150000.00',
    description: 'What the company owes; negative = paid ahead',
  })
  balance: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-10-20' }) oldestBillDate:
    string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-11-20',
    description: "The newest bill's date, paid or not",
  })
  latestBillDate: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
}

@ApiSchema({ name: 'SupplierBalanceSegment' })
export class SupplierBalanceSegmentDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'SupplierBalanceListItem' })
export class SupplierBalanceListItemDto extends SupplierBalanceDto {
  @ApiProperty() muronBalance: string;
  @ApiProperty() kharkhorinBalance: string;
  @ApiProperty({ type: String, nullable: true, description: "The supplier's category path" })
  categoryPath: string | null;
  @ApiProperty({ type: [SupplierBalanceSegmentDto], description: 'Live segments it is in' })
  segments: SupplierBalanceSegmentDto[];
}

const SUPPLIER_SITES = ['muron', 'kharkhorin'] as const;
export class SupplierSiteQueryDto {
  @ApiPropertyOptional({ enum: SUPPLIER_SITES })
  @IsOptional()
  @IsIn(SUPPLIER_SITES)
  site?: (typeof SUPPLIER_SITES)[number];
}
export class SupplierLedgerQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ enum: SUPPLIER_SITES })
  @IsOptional()
  @IsIn(SUPPLIER_SITES)
  site?: (typeof SUPPLIER_SITES)[number];
}

@ApiSchema({ name: 'SupplierBalancesQuery' })
export class SupplierBalancesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "Part of a supplier's name or code" })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'The supplier category and everything below it' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;

  @ApiPropertyOptional({ description: 'A saved SUPPLIER segment' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  segmentId?: number;
}

@ApiSchema({ name: 'SupplierBalancesPage' })
export class SupplierBalancesPageDto {
  @ApiProperty({ type: [SupplierBalanceListItemDto] }) data: SupplierBalanceListItemDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'PayableEntry' })
export class PayableEntryDto {
  @ApiPropertyOptional() invoiceDiscount?: string;
  @ApiPropertyOptional() contractDiscount?: string;
  @ApiProperty() id: number;
  @ApiProperty({ example: '2026-10-20' }) entryDate: string;
  @ApiProperty({ enum: PAYABLE_ENTRY_KINDS }) kind: PayableEntryKind;
  @ApiProperty({ enum: PAYABLE_DOC_KINDS, description: 'Where the document opens' })
  docType: PayableDocKind;
  @ApiProperty() docId: number;
  @ApiProperty({ example: 'GR-20261020-0001' }) docNumber: string;
  @ApiProperty({ example: '0.00' }) debit: string;
  @ApiProperty({ example: '150000.00' }) credit: string;
  @ApiProperty({ example: '150000.00', description: 'What is owed after this line' })
  balanceAfter: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "A receipt's line: the accountant who confirmed its prices",
  })
  confirmedBy: string | null;
  @ApiPropertyOptional({
    type: LedgerErkhetEntryDto,
    nullable: true,
    description: "Set when the line is a copy of Erkhet's books (ADR-0219); always sent",
  })
  erkhet: LedgerErkhetEntryDto | null;
}

@ApiSchema({ name: 'SupplierLedgerPage' })
export class SupplierLedgerPageDto {
  @ApiProperty({ type: [PayableEntryDto] }) data: PayableEntryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ example: '0.00', description: 'What was owed before `from`' }) opening: string;
}

@ApiSchema({ name: 'PayableOpenItem' })
export class PayableOpenItemDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ['DEBIT', 'CREDIT'] }) side: 'DEBIT' | 'CREDIT';
  @ApiProperty({ enum: PAYABLE_ENTRY_KINDS }) kind: PayableEntryKind;
  @ApiProperty({ enum: PAYABLE_DOC_KINDS, description: 'Where the document opens' })
  documentType: PayableDocKind;
  @ApiProperty() documentId: number;
  @ApiProperty({ example: 'GR-20261020-0001' }) number: string;
  @ApiProperty({ example: '2026-10-20' }) itemDate: string;
  @ApiProperty({ type: String, nullable: true, example: '2026-10-20' }) dueDate: string | null;
  @ApiProperty({ example: '150000.00' }) amount: string;
  @ApiProperty({ example: '50000.00' }) openAmount: string;
}

@ApiSchema({ name: 'PayableOpenItemList' })
export class PayableOpenItemListDto {
  @ApiProperty({ type: [PayableOpenItemDto] }) data: PayableOpenItemDto[];
}

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

@ApiSchema({ name: 'FinancePeriodEvent' })
export class FinancePeriodEventDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: '2026-10' }) period: string;
  @ApiProperty({ enum: ['CLOSE', 'REOPEN'] }) action: 'CLOSE' | 'REOPEN';
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  @ApiProperty({ example: 'Нягтлан' }) actorLabel: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'FinancePeriod' })
export class FinancePeriodDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: '2026-10' }) code: string;
  @ApiProperty({ example: '2026-10-01' }) startsOn: string;
  @ApiProperty({ example: '2026-10-31' }) endsOn: string;
  @ApiProperty({ enum: ['OPEN', 'CLOSED'] }) status: 'OPEN' | 'CLOSED';
  @ApiProperty({ type: FinancePeriodEventDto, nullable: true })
  lastEvent: FinancePeriodEventDto | null;
}

@ApiSchema({ name: 'FinancePeriodList' })
export class FinancePeriodListDto {
  @ApiProperty({ type: [FinancePeriodDto] }) data: FinancePeriodDto[];
}

@ApiSchema({ name: 'FinancePeriodEventList' })
export class FinancePeriodEventListDto {
  @ApiProperty({ type: [FinancePeriodEventDto] }) data: FinancePeriodEventDto[];
}

@ApiSchema({ name: 'FinancePeriodEventQuery' })
export class FinancePeriodEventQueryDto {
  @ApiPropertyOptional({ example: '2026-10' }) @IsOptional() @Matches(PERIOD) period?: string;
}

@ApiSchema({ name: 'FinancePeriodReopenRequest' })
export class FinancePeriodReopenRequestDto {
  @ApiProperty({ maxLength: FINANCE_LIMITS.maxReason })
  @Transform(trimmed)
  @IsString()
  @MaxLength(FINANCE_LIMITS.maxReason)
  reason: string;
}

@ApiSchema({ name: 'TrialBalanceQuery' })
export class TrialBalanceQueryDto {
  @ApiProperty({ example: '2026-10-01' }) @IsDateOnly() from: string;
  @ApiProperty({ example: '2026-10-31' }) @IsDateOnly() to: string;
  @ApiPropertyOptional({ description: 'Also accounts without lines' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  all?: boolean;
}

@ApiSchema({ name: 'TrialBalanceRow' })
export class TrialBalanceRowDto {
  @ApiProperty() accountId: number;
  @ApiProperty({ example: '120101' }) code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: GL_ACCOUNT_KINDS }) kind: GlAccountKind;
  @ApiProperty({ enum: STATUSES }) status: AccountStatus;
  @ApiProperty({ type: String, nullable: true, example: '12' }) groupCode: string | null;
  @ApiProperty({ type: String, nullable: true }) groupName: string | null;
  @ApiProperty({ example: '150000.00', description: 'debit − credit before `from`' })
  opening: string;
  @ApiProperty({ example: '10000.00' }) debit: string;
  @ApiProperty({ example: '0.00' }) credit: string;
  @ApiProperty({ example: '160000.00', description: 'debit − credit at `to`' }) closing: string;
}

@ApiSchema({ name: 'TrialBalance' })
export class TrialBalanceDto {
  @ApiProperty({ example: '2026-10-01' }) from: string;
  @ApiProperty({ example: '2026-10-31' }) to: string;
  @ApiProperty({ type: [TrialBalanceRowDto] }) data: TrialBalanceRowDto[];
  @ApiProperty({ example: '0.00' }) opening: string;
  @ApiProperty({ example: '10000.00' }) debit: string;
  @ApiProperty({ example: '10000.00' }) credit: string;
  @ApiProperty({ example: '0.00' }) closing: string;
}

@ApiSchema({ name: 'VatReportQuery' })
export class VatReportQueryDto {
  @ApiProperty({ example: '2026-10' }) @Matches(PERIOD) period: string;
}

@ApiSchema({ name: 'VatGroup' })
export class VatGroupDto {
  @ApiProperty({ enum: ['OUTPUT', 'INPUT'] }) side: 'OUTPUT' | 'INPUT';
  @ApiProperty({ example: 'BTO' }) system: string;
  @ApiProperty({ type: String, nullable: true, example: 'SALES_INVOICE' }) docType: string | null;
  @ApiProperty({ example: '10000.00' }) vat: string;
  @ApiProperty({ example: '100000.00' }) base: string;
  @ApiProperty({ description: 'Lines that carry no base' }) linesWithoutBase: number;
}

@ApiSchema({ name: 'VatDocument' })
export class VatDocumentDto {
  @ApiProperty() entryId: number;
  @ApiProperty() entryNumber: string;
  @ApiProperty({ example: '2026-10-15' }) entryDate: string;
  @ApiProperty() system: string;
  @ApiProperty({ type: String, nullable: true }) docType: string | null;
  @ApiProperty({ type: String, nullable: true }) documentNumber: string | null;
  @ApiProperty() reversal: boolean;
  @ApiProperty({ example: '10000.00' }) output: string;
  @ApiProperty({ example: '0.00' }) input: string;
  @ApiProperty({ example: '100000.00' }) base: string;
}

@ApiSchema({ name: 'VatReport' })
export class VatReportDto {
  @ApiProperty({ example: '2026-10' }) period: string;
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: [VatGroupDto] }) groups: VatGroupDto[];
  @ApiProperty({ type: [VatDocumentDto] }) documents: VatDocumentDto[];
  @ApiProperty({ description: 'More than 2,000 documents: the list is cut' }) truncated: boolean;
  @ApiProperty({ example: '10000.00' }) output: string;
  @ApiProperty({ example: '4000.00' }) input: string;
  @ApiProperty({ example: '6000.00', description: 'output − input' }) payable: string;
}

@ApiSchema({ name: 'YearCloseDocument' })
export class YearCloseDocumentDto {
  @ApiProperty() id: number;
  @ApiProperty() number: string;
  @ApiProperty({ example: '2026-12-31' }) date: string;
}

@ApiSchema({ name: 'YearCloseStatus' })
export class YearCloseStatusDto {
  @ApiProperty({ example: 2026 }) year: number;
  @ApiProperty({ description: '31 December has passed' }) ended: boolean;
  @ApiProperty({ type: [YearCloseDocumentDto] }) documents: YearCloseDocumentDto[];
  @ApiProperty({ example: '1000000.00' }) income: string;
  @ApiProperty({ example: '800000.00' }) expense: string;
  @ApiProperty({ example: '200000.00', description: 'income − expense still to close' })
  profit: string;
}

@ApiSchema({ name: 'IssueExpenseAccount' })
export class IssueExpenseAccountDto {
  @ApiProperty() typeId: number;
  @ApiProperty() name: string;
  @ApiProperty() active: boolean;
  @ApiProperty({ description: 'a seeded type: its account changes with its role on «Данс»' })
  seeded: boolean;
  @ApiProperty({ description: 'false: the issues book to «бусад» (ISSUE_OTHER)' }) own: boolean;
  @ApiProperty({ type: Number, nullable: true }) accountId: number | null;
  @ApiProperty({ type: String, nullable: true }) accountCode: string | null;
  @ApiProperty({ type: String, nullable: true }) accountName: string | null;
}

@ApiSchema({ name: 'IssueExpenseAccountRequest' })
export class IssueExpenseAccountRequestDto {
  @ApiProperty({ type: Number, nullable: true, description: 'null: back to «бусад»' })
  @IsOptional()
  @IsInt()
  @Min(1)
  accountId: number | null;
}

@ApiSchema({ name: 'StockCountAccount' })
export class StockCountAccountDto {
  @ApiProperty() accountId: number;
  @ApiProperty({ example: '313011' }) code: string;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'OpeningCheckQuery' })
export class OpeningCheckQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-31',
    description: "default: the live opening's date, else the previous month's last day",
  })
  @IsOptional()
  @IsDateOnly()
  date?: string;
}

@ApiSchema({ name: 'OpeningCheckRow' })
export class OpeningCheckRowDto {
  @ApiProperty({ example: '120101' }) accountCode: string;
  @ApiProperty() accountName: string;
  @ApiProperty({
    type: String,
    enum: ['CUSTOMER', 'SUPPLIER', 'OTHER'],
    nullable: true,
    description: "null: the account's lines without a party",
  })
  partyKind: 'CUSTOMER' | 'SUPPLIER' | 'OTHER' | null;
  @ApiProperty({ type: String, nullable: true }) partyCode: string | null;
  @ApiProperty({ type: String, nullable: true }) partyName: string | null;
  @ApiProperty({ example: '150000.00', description: 'debit − credit at the date' })
  balance: string;
}

@ApiSchema({ name: 'OpeningCheckDocument' })
export class OpeningCheckDocumentDto {
  @ApiProperty() number: string;
  @ApiProperty({ example: '2026-12-31' }) date: string;
}

@ApiSchema({ name: 'OpeningCheck' })
export class OpeningCheckDto {
  @ApiProperty({ example: '2026-12-31' }) date: string;
  @ApiProperty({ type: OpeningCheckDocumentDto, nullable: true })
  opening: OpeningCheckDocumentDto | null;
  @ApiProperty({ type: [OpeningCheckRowDto] }) data: OpeningCheckRowDto[];
  @ApiProperty({ example: '150000.00' }) debit: string;
  @ApiProperty({ example: '150000.00' }) credit: string;
}

// ---------------------------------------------------------------- VAT waivers (ADR-0240)

@ApiSchema({ name: 'VatTotalsSide' })
export class VatTotalsSideDto {
  @ApiProperty() count: number;
  @ApiProperty({ example: '1500000.00' }) total: string;
  @ApiProperty({ example: '136363.64' }) vatTotal: string;
  @ApiProperty({ example: '500000.00' }) openAmount: string;
  @ApiProperty({ example: '0.00', description: 'Σ of the live waivers’ discounts' })
  waiverAmount: string;
}

@ApiSchema({ name: 'CustomerVatTotals' })
export class CustomerVatTotalsDto {
  @ApiProperty() customerId: number;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-01' }) from: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-30' }) to: string | null;
  @ApiProperty({ type: VatTotalsSideDto, description: '«НӨАТ авах»' }) takesVat: VatTotalsSideDto;
  @ApiProperty({ type: VatTotalsSideDto, description: '«НӨАТ авахгүй»' }) waived: VatTotalsSideDto;
}

@ApiSchema({ name: 'CustomerVatTotalsQuery' })
export class CustomerVatTotalsQueryDto {
  @ApiPropertyOptional({ example: '2026-11-01' }) @IsOptional() @IsDateOnly() from?: string;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @IsDateOnly() to?: string;
}

@ApiSchema({ name: 'CounterAccountRef' })
export class CounterAccountRefDto {
  @ApiProperty() id: number;
  @ApiProperty({ example: '520201' }) code: string;
  @ApiProperty({ example: 'Борлуулалтын хөнгөлөлт' }) name: string;
}

@ApiSchema({ name: 'CustomerCounterAccount' })
export class CustomerCounterAccountDto {
  @ApiProperty() customerId: number;
  @ApiProperty({ description: 'False: none of their own, the sales discount account is used' })
  own: boolean;
  @ApiProperty({
    type: () => CounterAccountRefDto,
    nullable: true,
    description: 'What a waiver would debit now; null when the chart has no sales discount account',
  })
  account: CounterAccountRefDto | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
}

@ApiSchema({ name: 'CustomerCounterAccountRequest' })
export class CustomerCounterAccountRequestDto {
  @ApiProperty({ type: Number, nullable: true, description: 'null = back to the default account' })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  accountId: number | null;
}

@ApiSchema({ name: 'VatWaiverSettings' })
export class VatWaiverSettingsDto {
  @ApiProperty({ example: '2.00' }) pct: string;
  @ApiProperty({ example: 'Борлуулалтын хөнгөлөлт' }) description: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: string | null;
}

@ApiSchema({ name: 'VatWaiverSettingsRequest' })
export class VatWaiverSettingsRequestDto {
  @ApiProperty({ example: '2.00', description: 'Above 0, at most 100, two decimals' })
  @Matches(PERCENT)
  pct: string;
  @ApiProperty({ maxLength: VAT_WAIVER_DESCRIPTION_MAX })
  @Transform(trimmed)
  @IsString()
  @MaxLength(VAT_WAIVER_DESCRIPTION_MAX)
  description: string;
}
