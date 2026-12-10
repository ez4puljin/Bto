import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  ERXES_DEAL_STATUSES,
  ERXES_PULL_FAILURES,
  ERXES_WAIT_REASONS,
  type ErxesDealStatus,
  type ErxesPullFailure,
  type ErxesWaitReason,
} from '../schema';
import {
  ERXES_CHECK_REASONS,
  type ErxesCheck,
  erxesOrigin,
} from '../services/erxes-settings-flow.service';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** A typed address as `https://host`; anything else stays as typed and fails the pattern. */
const origin = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? (erxesOrigin(value) ?? value.trim()) : value;

const ORIGIN = /^https:\/\/[^/\s]+$/;
const DATE = { type: String, format: 'date-time' } as const;
const NULL_DATE = { ...DATE, nullable: true } as const;
const NULL_TEXT = { type: String, nullable: true } as const;
const NULL_ID = { type: Number, nullable: true } as const;

// ------------------------------------------------------------------------------------------------
// The sign-in

@ApiSchema({ name: 'ErxesSettingsUpdateRequest' })
export class UpdateErxesSettingsDto {
  @ApiPropertyOptional({
    ...NULL_TEXT,
    description: "erxes's address, https only; null: the company's own",
  })
  @IsOptional()
  @Transform(origin)
  @IsString()
  @MaxLength(200)
  @Matches(ORIGIN)
  baseUrl?: string | null;

  @ApiPropertyOptional({ ...NULL_TEXT, description: 'The email of the erxes user Bto signs in as' })
  @IsOptional()
  @Transform(trimmed)
  @IsEmail()
  @MaxLength(200)
  email?: string | null;

  @ApiPropertyOptional({
    ...NULL_TEXT,
    writeOnly: true,
    description: 'null removes the saved password. Never returned',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  password?: string | null;

  @ApiPropertyOptional({ description: 'New deals of the ticked pipelines are copied every minute' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

@ApiSchema({ name: 'ErxesSettingsTestRequest' })
export class TestErxesSettingsDto {
  @ApiPropertyOptional({ description: 'Typed values; the saved ones fill what is not typed' })
  @IsOptional()
  @Transform(origin)
  @IsString()
  @MaxLength(200)
  @Matches(ORIGIN)
  baseUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimmed)
  @IsEmail()
  @MaxLength(200)
  email?: string;

  @ApiPropertyOptional({ writeOnly: true })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  password?: string;
}

@ApiSchema({ name: 'ErxesSettings' })
export class ErxesSettingsDto {
  @ApiProperty() baseUrl: string;
  @ApiProperty(NULL_TEXT) email: string | null;
  @ApiProperty({ description: 'A password is saved' }) hasPassword: boolean;
  @ApiProperty({ description: 'A saved password ERKHET_KEY_SECRET no longer opens' })
  passwordUnreadable: boolean;
  @ApiProperty({
    type: String,
    nullable: true,
    description: '**** when a password is saved; none of its characters',
  })
  passwordMask: string | null;

  @ApiProperty({ description: 'ERKHET_KEY_SECRET is set, so a password can be saved' })
  secretReady: boolean;

  @ApiProperty({ description: 'The every-minute copy is on' }) enabled: boolean;
  @ApiProperty({ description: 'The sign-in is whole' }) complete: boolean;
  @ApiProperty(NULL_DATE) lastPullAt: Date | null;
  @ApiProperty({ ...NULL_DATE, description: 'The last pull that read every ticked pipeline' })
  lastOkAt: Date | null;

  @ApiProperty({ enum: ERXES_PULL_FAILURES, nullable: true }) lastFailure: ErxesPullFailure | null;
  @ApiProperty(NULL_TEXT) lastFailureDetail: string | null;
  @ApiProperty({ description: 'Deals that wait for a person' }) waiting: number;
  @ApiProperty(NULL_DATE) updatedAt: Date | null;
  @ApiProperty(NULL_TEXT) updatedBy: string | null;
}

@ApiSchema({ name: 'ErxesCheck' })
export class ErxesCheckDto implements ErxesCheck {
  @ApiProperty() ok: boolean;
  @ApiProperty({ enum: ERXES_CHECK_REASONS, nullable: true })
  reason: ErxesCheck['reason'];

  @ApiProperty({ ...NULL_ID, description: "erxes's HTTP status, when it gave one" })
  status: number | null;

  @ApiProperty({ ...NULL_TEXT, description: 'What erxes said when it failed, in English' })
  detail: string | null;
}

// ------------------------------------------------------------------------------------------------
// Pipelines and users

// ------------------------------------------------------------------------------------------------
// Deals

@ApiSchema({ name: 'ErxesWaitIssue' })
export class ErxesWaitIssueDto {
  @ApiProperty({ enum: ERXES_WAIT_REASONS }) reason: ErxesWaitReason;
  @ApiPropertyOptional() erxesProductId?: string;
  @ApiPropertyOptional({ description: "An erxes code, a product's or a customer's" }) code?: string;
  @ApiPropertyOptional() name?: string;
  @ApiPropertyOptional({ description: "ORDER_REFUSED: Bto's error code" }) errorCode?: string;
}

@ApiSchema({ name: 'ErxesDealRow' })
export class ErxesDealRowDto {
  @ApiProperty() id: number;
  @ApiProperty() erxesId: string;
  @ApiProperty({ enum: ERXES_DEAL_STATUSES }) status: ErxesDealStatus;
  @ApiProperty(NULL_TEXT) name: string | null;
  @ApiProperty(NULL_TEXT) number: string | null;
  @ApiProperty(NULL_TEXT) pipelineName: string | null;
  @ApiProperty(NULL_TEXT) creatorName: string | null;
  @ApiProperty(NULL_DATE) erxesCreatedAt: Date | null;
  @ApiProperty({ type: [ErxesWaitIssueDto] }) issues: ErxesWaitIssueDto[];
  @ApiProperty(NULL_ID) orderId: number | null;
  @ApiProperty(NULL_DATE) lastTriedAt: Date | null;
  @ApiProperty(NULL_DATE) copiedAt: Date | null;
}

@ApiSchema({ name: 'ErxesUnitChoice' })
export class ErxesUnitChoiceDto {
  @ApiProperty() productUnitId: number;
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiProperty() unitName: string;
}

@ApiSchema({ name: 'ErxesDealLine' })
export class ErxesDealLineDto {
  @ApiProperty(NULL_TEXT) erxesProductId: string | null;
  @ApiProperty(NULL_TEXT) code: string | null;
  @ApiProperty(NULL_TEXT) name: string | null;
  @ApiProperty(NULL_TEXT) uom: string | null;
  @ApiProperty(NULL_TEXT) quantity: string | null;
  @ApiProperty({ ...NULL_TEXT, description: "erxes's price of one unit" }) unitPrice: string | null;
  @ApiProperty(NULL_TEXT) discount: string | null;
  @ApiProperty(NULL_TEXT) discountPercent: string | null;
  @ApiProperty(NULL_TEXT) amount: string | null;
  @ApiProperty({
    type: ErxesUnitChoiceDto,
    nullable: true,
    description: 'The Bto unit of the line',
  })
  unit: ErxesUnitChoiceDto | null;
}

@ApiSchema({ name: 'ErxesDealLabel' })
export class ErxesDealLabelDto {
  @ApiProperty() name: string;
  @ApiProperty(NULL_TEXT) color: string | null;
}

@ApiSchema({ name: 'ErxesDealField' })
export class ErxesDealFieldDto {
  @ApiProperty() label: string;
  @ApiProperty() value: string;
}

@ApiSchema({ name: 'ErxesDealParty' })
export class ErxesDealPartyDto {
  @ApiProperty({ enum: ['COMPANY', 'CUSTOMER'] }) kind: 'COMPANY' | 'CUSTOMER';
  @ApiProperty(NULL_TEXT) name: string | null;
  @ApiProperty(NULL_TEXT) code: string | null;
  @ApiProperty(NULL_TEXT) regNo: string | null;
  @ApiProperty({ type: [String] }) phones: string[];
}

@ApiSchema({ name: 'ErxesDealAttachment' })
export class ErxesDealAttachmentDto {
  @ApiProperty(NULL_TEXT) name: string | null;
  @ApiProperty() url: string;
}

@ApiSchema({ name: 'ErxesDealCustomer' })
export class ErxesDealCustomerDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'ErxesDeal' })
export class ErxesDealDto extends ErxesDealRowDto {
  @ApiProperty({ description: 'Where the deal opens in erxes' }) url: string;
  @ApiProperty(NULL_TEXT) stageName: string | null;
  @ApiProperty(NULL_TEXT) description: string | null;
  @ApiProperty(NULL_DATE) startDate: Date | null;
  @ApiProperty(NULL_DATE) closeDate: Date | null;
  @ApiProperty({ ...NULL_ID, description: 'The Bto user the creator was matched to' })
  creatorUserId: number | null;

  @ApiProperty(NULL_TEXT) creatorUserName: string | null;
  @ApiProperty({ type: [String] }) assigned: string[];
  @ApiProperty({ type: [ErxesDealLabelDto] }) labels: ErxesDealLabelDto[];
  @ApiProperty({ type: [ErxesDealFieldDto] }) customFields: ErxesDealFieldDto[];
  @ApiProperty({ type: [ErxesDealPartyDto] }) parties: ErxesDealPartyDto[];
  @ApiProperty({ type: [ErxesDealLineDto] }) lines: ErxesDealLineDto[];
  @ApiProperty({ type: [ErxesDealAttachmentDto] }) attachments: ErxesDealAttachmentDto[];
  @ApiProperty({ type: ErxesDealCustomerDto, nullable: true })
  customer: ErxesDealCustomerDto | null;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The deal exactly as erxes answered',
  })
  raw: unknown;
}

@ApiSchema({ name: 'ErxesOrderDeal' })
export class ErxesOrderDealDto {
  @ApiProperty({
    type: ErxesDealDto,
    nullable: true,
    description: 'null: the order was made in Bto',
  })
  deal: ErxesDealDto | null;
}
