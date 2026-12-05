import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  PRICE_ROUNDINGS,
  type PriceRounding,
  SUPPLIER_RULE_SCOPES,
  type SupplierRuleScope,
} from '@tugeel/shared/pricing';

const PCT = /^\d{1,3}(\.\d{1,2})?$/;
const WHOLE = /^\d{1,12}$/;
const QTY = /^\d{1,9}(\.\d{1,3})?$/;
const SUPPLIER_STATES = ['FULL', 'PARTIAL', 'NONE'] as const;

@ApiSchema({ name: 'SupplierMarkupRetail' })
export class SupplierMarkupRetailDto {
  @ApiProperty() @Matches(PCT) markupPct: string;
  @ApiProperty() @Matches(WHOLE) markupAmount: string;
  @ApiProperty({ enum: PRICE_ROUNDINGS }) @IsIn(PRICE_ROUNDINGS) rounding: PriceRounding;
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf((_, v) => v !== null)
  @Matches(QTY)
  bulkMinQty: string | null;
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf((_, v) => v !== null)
  @Matches(PCT)
  bulkMarkupPct: string | null;
  @ApiProperty({ type: [Number], nullable: true })
  @ValidateIf((_, v) => v !== null)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @Min(1, { each: true })
  tillIds: number[] | null;
}

@ApiSchema({ name: 'SupplierMarkupRuleInput' })
export class SupplierMarkupRuleInputDto {
  @ApiProperty({ enum: SUPPLIER_RULE_SCOPES })
  @IsIn(SUPPLIER_RULE_SCOPES)
  scope: SupplierRuleScope;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  categoryId?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  productId?: number | null;
  @ApiProperty() @Matches(PCT) markupPct: string;
  @ApiProperty() @Matches(WHOLE) markupAmount: string;
  @ApiProperty({ enum: PRICE_ROUNDINGS }) @IsIn(PRICE_ROUNDINGS) rounding: PriceRounding;
  @ApiProperty({ type: SupplierMarkupRetailDto, nullable: true })
  @ValidateIf((_, v) => v !== null)
  @ValidateNested()
  @Type(() => SupplierMarkupRetailDto)
  retail: SupplierMarkupRetailDto | null;
}

@ApiSchema({ name: 'SupplierMarkupSettingsInput' })
export class SupplierMarkupSettingsInputDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion: number;
  @ApiProperty() @IsBoolean() enabled: boolean;
  @ApiProperty({ type: [SupplierMarkupRuleInputDto] })
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => SupplierMarkupRuleInputDto)
  rules: SupplierMarkupRuleInputDto[];
}

@ApiSchema({ name: 'SupplierMarkupRule' })
export class SupplierMarkupRuleDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: SUPPLIER_RULE_SCOPES }) scope: SupplierRuleScope;
  @ApiProperty({ type: Number, nullable: true }) categoryId: number | null;
  @ApiProperty({ type: String, nullable: true }) categoryName: string | null;
  @ApiProperty({ type: Number, nullable: true }) productId: number | null;
  @ApiProperty({ type: String, nullable: true }) productName: string | null;
  @ApiProperty() markupPct: string;
  @ApiProperty() markupAmount: string;
  @ApiProperty({ enum: PRICE_ROUNDINGS }) rounding: PriceRounding;
  @ApiProperty({ type: SupplierMarkupRetailDto, nullable: true })
  retail: SupplierMarkupRetailDto | null;
  /** How many of the supplier's products take this line. */
  @ApiProperty() productCount: number;
}

@ApiSchema({ name: 'SupplierMarkupProduct' })
export class SupplierMarkupProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() categoryId: number;
  @ApiProperty() baseUomName: string;
  /** The line the product takes; null: nothing covers it. */
  @ApiProperty({ type: Number, nullable: true }) ruleId: number | null;
  @ApiProperty({ enum: SUPPLIER_RULE_SCOPES, nullable: true }) ruleScope: SupplierRuleScope | null;
  /** The last received price of one base unit; left out without `inventory.costs.manage`. */
  @ApiPropertyOptional({ type: String, nullable: true }) lastPrice?: string | null;
  /** The same price exactly: an amount for a base quantity (previews keep the ratio). */
  @ApiPropertyOptional({ type: String, nullable: true }) lastPriceAmount?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) lastPriceQtyBase?: string | null;
  @ApiProperty({ type: String, nullable: true }) lastReceiptNumber: string | null;
  @ApiProperty({ type: String, nullable: true }) lastReceivedAt: string | null;
  /** What the line makes of the last received price, whole MNT a base unit; null: cannot say. */
  @ApiProperty({ type: String, nullable: true }) ruleWarehousePrice: string | null;
  @ApiProperty({ type: String, nullable: true }) ruleRetailPrice: string | null;
  @ApiProperty({ type: String, nullable: true }) ruleRetailBulkPrice: string | null;
  /** The warehouse price in force today. */
  @ApiProperty({ type: String, nullable: true }) currentWarehousePrice: string | null;
}

@ApiSchema({ name: 'SupplierMarkupCategory' })
export class SupplierMarkupCategoryDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) parentId: number | null;
}

@ApiSchema({ name: 'SupplierMarkupSettings' })
export class SupplierMarkupSettingsDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty() enabled: boolean;
  @ApiProperty() version: number;
  @ApiProperty({ type: [SupplierMarkupRuleDto] }) rules: SupplierMarkupRuleDto[];
  @ApiProperty({ type: [SupplierMarkupProductDto] }) products: SupplierMarkupProductDto[];
  /** The products' categories with their ancestors. */
  @ApiProperty({ type: [SupplierMarkupCategoryDto] }) categories: SupplierMarkupCategoryDto[];
}

@ApiSchema({ name: 'SupplierMarkupSummary' })
export class SupplierMarkupSummaryDto {
  @ApiProperty() supplierId: number;
  @ApiProperty() supplierName: string;
  @ApiProperty() supplierCode: string;
  @ApiProperty() enabled: boolean;
  @ApiProperty() productCount: number;
  @ApiProperty() missingCount: number;
  @ApiProperty({ enum: SUPPLIER_STATES }) state: 'FULL' | 'PARTIAL' | 'NONE';
}

@ApiSchema({ name: 'SupplierMarkupDashboard' })
export class SupplierMarkupDashboardDto {
  @ApiProperty() full: number;
  @ApiProperty() partial: number;
  @ApiProperty() none: number;
  @ApiProperty() productsMissing: number;
  @ApiProperty({ type: [SupplierMarkupSummaryDto] }) suppliers: SupplierMarkupSummaryDto[];
}
