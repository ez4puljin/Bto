import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const percent = /^(?:100(?:\.0{1,2})?|(?:0|[1-9]\d?)(?:\.\d{1,2})?)$/;

export class ContractGroupDto {
  @ApiProperty() @IsString() @MaxLength(70) @Matches(/\S/) name: string;
  @ApiProperty() @Matches(percent) rate: string;
}

export class ContractProductDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  /** One-based index in this revision, zero means no group. */
  @ApiProperty() @IsInt() @Min(0) @Max(200) group: number;
  /** Empty inherits; an explicit zero is an exclusion. */
  @ApiProperty() @IsString() @ValidateIf((_, value) => value !== '') @Matches(percent) rate: string;
}

export class SupplierTermsDto {
  @ApiProperty() @IsInt() @Min(0) revision: number;
  @ApiProperty() @IsBoolean() enabled: boolean;
  @ApiProperty() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) start: string;
  @ApiProperty()
  @ValidateIf((_, value) => value !== '')
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  end: string;
  @ApiProperty() @Matches(percent) rate: string;
  @ApiProperty({ type: [ContractGroupDto] })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ContractGroupDto)
  groups: ContractGroupDto[];
  @ApiProperty({ type: [ContractProductDto] })
  @IsArray()
  @ArrayMaxSize(25000)
  @ValidateNested({ each: true })
  @Type(() => ContractProductDto)
  products: ContractProductDto[];
}

class ContractItemDto {
  @ApiProperty() id: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() category: string;
}
class ContractRevisionDto {
  @ApiProperty() savedAt: string;
  @ApiProperty() savedBy: number;
  @ApiProperty({ type: SupplierTermsDto }) rules: SupplierTermsDto;
}
class ContractBillDto {
  @ApiProperty() number: string;
  @ApiProperty() date: string;
  @ApiProperty() version: number;
  @ApiProperty() revision: number;
  @ApiProperty() gross: string;
  @ApiProperty() discount: string;
  @ApiProperty() net: string;
  @ApiProperty() manual: boolean;
}
export class ContractPanelDto {
  @ApiProperty({ type: [ContractItemDto] }) items: ContractItemDto[];
  @ApiProperty({ type: [ContractRevisionDto] }) history: ContractRevisionDto[];
  @ApiProperty({ type: [ContractBillDto] }) bills: ContractBillDto[];
}

export class ContractConfirmationDto {
  @ApiProperty() @IsInt() @Min(1) revision: number;
  @ApiProperty() @Matches(/^[0-9a-f]{64}$/) token: string;
}
class PriorReceiptDto {
  @ApiProperty() number: string;
  @ApiProperty() date: string;
  @ApiProperty() gross: string;
  @ApiProperty() discount: string;
  @ApiProperty() net: string;
}
export class ContractPreviewDto {
  @ApiProperty() revision: number;
  @ApiProperty() token: string;
  @ApiProperty() total: string;
  @ApiProperty({ type: [PriorReceiptDto] }) bills: PriorReceiptDto[];
}
