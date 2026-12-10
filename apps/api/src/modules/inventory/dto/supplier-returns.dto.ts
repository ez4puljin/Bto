import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { ISSUE_STATUSES, type IssueStatus } from '@tugeel/shared/inventory';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';
import { QTY, trimmed } from './bins.dto';
import { ISO_DATE } from './receipts.dto';
import { IssueRevisionDto } from './issues.dto';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const FILTERS = ['OPEN', 'POSTED', 'ALL'] as const;

// «Нийлүүлэгчийн буцаалт» (ADR-0328): the sellers' and keepers' menu over supplier-return issues.

@ApiSchema({ name: 'SupplierReturnLocation' })
export class SupplierReturnLocationDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

@ApiSchema({ name: 'SupplierReturnContext' })
export class SupplierReturnContextDto {
  @ApiProperty({ type: [SupplierReturnLocationDto] }) locations: SupplierReturnLocationDto[];
  @ApiProperty({ type: Number, nullable: true, description: 'The caller’s chosen location' })
  locationId: number | null;
  @ApiProperty() mayEnter: boolean;
  @ApiProperty() mayApprove: boolean;
}

@ApiSchema({ name: 'SupplierReturnLocationRequest' })
export class SetSupplierReturnLocationDto {
  @ApiProperty() @IsInt() @Min(1) warehouseId: number;
}

@ApiSchema({ name: 'SupplierReturnLine' })
export class SupplierReturnLineDto {
  @ApiProperty() id: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty() productUnitId: number;
  @ApiProperty() unitName: string;
  @ApiProperty() enteredQty: string;
  @ApiProperty({ description: 'Base units' }) qtyBase: string;
  @ApiProperty({ description: 'The location the line leaves from' }) warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, nullable: true, description: 'Per entered unit, VAT included' })
  unitPrice: string | null;
  @ApiProperty({ type: String, nullable: true }) amount: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The supplier’s last receipt price per entered unit',
  })
  lastReceiptPrice: string | null;
  @ApiProperty({ type: Number, nullable: true }) createdById: number | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'SupplierReturnDetail' })
export class SupplierReturnDetailDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ISSUE_STATUSES }) status: IssueStatus;
  @ApiProperty({ type: String, format: 'date' }) issuedOn: string;
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty() supplierName: string;
  @ApiProperty({ description: 'The maker’s location' }) warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, nullable: true, description: '«Гүйлгээний утга»' })
  note: string | null;
  @ApiProperty() total: string;
  @ApiProperty({ type: Number, nullable: true }) createdById: number | null;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) postedByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) postedAt: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) effectiveDate: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'The posted return it corrects' })
  correctsIssueId: number | null;
  @ApiProperty({ type: String, nullable: true }) correctsIssueNumber: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Its correction (ADR-0117 #5)' })
  correctedByIssueId: number | null;
  @ApiProperty({ type: String, nullable: true }) correctedByIssueNumber: string | null;
  @ApiProperty({ type: [IssueRevisionDto], description: 'The edits of the approved return' })
  revisions: IssueRevisionDto[];
  @ApiProperty({ type: [SupplierReturnLineDto] }) lines: SupplierReturnLineDto[];
}

@ApiSchema({ name: 'SupplierReturnSummary' })
export class SupplierReturnSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: ISSUE_STATUSES }) status: IssueStatus;
  @ApiProperty({ type: String, format: 'date' }) issuedOn: string;
  @ApiProperty({ type: Number, nullable: true }) supplierId: number | null;
  @ApiProperty() supplierName: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty() total: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) postedAt: string | null;
}

@ApiSchema({ name: 'SupplierReturnPage' })
export class SupplierReturnPageDto {
  @ApiProperty({ type: [SupplierReturnSummaryDto] }) data: SupplierReturnSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class SupplierReturnListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: FILTERS, description: 'OPEN: being recorded; default ALL' })
  @IsOptional()
  @IsIn(FILTERS)
  filter?: (typeof FILTERS)[number];
}

export class SupplierReturnPriceQueryDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) productUnitId: number;
}

@ApiSchema({ name: 'SupplierReturnPrice' })
export class SupplierReturnPriceDto {
  @ApiProperty({ type: String, nullable: true, description: 'Null: never received from them' })
  unitPrice: string | null;
}

@ApiSchema({ name: 'SupplierReturnCreateRequest' })
export class CreateSupplierReturnDto {
  @ApiProperty() @IsInt() @Min(1) supplierId: number;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

@ApiSchema({ name: 'SupplierReturnUpdateRequest' })
export class UpdateSupplierReturnDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date' })
  @IsOptional()
  @Matches(ISO_DATE)
  issuedOn?: string;
}

@ApiSchema({ name: 'SupplierReturnLineRequest' })
export class SupplierReturnLineRequestDto {
  @ApiProperty() @IsInt() @Min(1) productUnitId: number;
  @ApiProperty({ example: '2', description: 'In the product unit' })
  @Matches(QTY)
  enteredQty: string;
}

@ApiSchema({ name: 'SupplierReturnLineUpdateRequest' })
export class UpdateSupplierReturnLineDto {
  @ApiPropertyOptional({ example: '3' }) @IsOptional() @Matches(QTY) enteredQty?: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The approver’s price per entered unit, VAT included; null clears it',
  })
  @IsOptional()
  @Matches(MONEY)
  unitPrice?: string | null;
}
