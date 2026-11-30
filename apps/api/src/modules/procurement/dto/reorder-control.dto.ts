import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { REORDER_PAGE } from '../services/reorder-control.service';

const STATUS_FILTERS = ['ATTENTION', 'ALL', 'OUT', 'LOW', 'OK'] as const;
const STATUSES = ['OUT', 'LOW', 'OK'] as const;
const KINDS = ['WHOLESALE', 'STORE'] as const;

const queryBoolean = ({ value }: { value: unknown }) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class ReorderQueryDto {
  @ApiPropertyOptional({ description: 'One location; absent: every location of the scope' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  warehouseId?: number;
  @ApiPropertyOptional({ description: 'The supermarket’s locations only (kind STORE)' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  storesOnly?: boolean;
  @ApiPropertyOptional({
    enum: STATUS_FILTERS,
    description: 'ATTENTION (default): out of stock and running low together',
  })
  @IsOptional()
  @IsIn(STATUS_FILTERS)
  status?: (typeof STATUS_FILTERS)[number];
  @ApiPropertyOptional({ description: 'Products whose main supplier this is' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  supplierId?: number;
  @ApiPropertyOptional({ description: 'Products in this category or under it' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  categoryId?: number;
  @ApiPropertyOptional({ description: 'Product code, name or barcode' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) cursor?: string;
  @ApiPropertyOptional({ maximum: REORDER_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REORDER_PAGE)
  limit?: number;
}

@ApiSchema({ name: 'ReorderFigures' })
export class ReorderFiguresDto {
  @ApiProperty({ description: 'On hand, base units' }) onHand: string;
  @ApiProperty({ description: 'Reserved by submitted sales orders being prepared' })
  reserved: string;
  @ApiProperty({ description: 'Σ per location of sellable − reserved, each never below 0' })
  available: string;
  @ApiProperty({ description: 'On open purchase orders, to the product’s home' })
  onTheWay: string;
  @ApiProperty({ type: String, nullable: true, description: 'Σ of the minimums set' })
  minQty: string | null;
  @ApiProperty({ description: 'Average sales per month over the last full months' })
  monthlySales: string;
  @ApiProperty({ type: String, nullable: true, description: 'Days of cover; null without sales' })
  daysLeft: string | null;
  @ApiProperty({ enum: STATUSES }) status: (typeof STATUSES)[number];
}

@ApiSchema({ name: 'ReorderLocationRow' })
export class ReorderLocationRowDto extends ReorderFiguresDto {
  @ApiProperty() warehouseId: number;
}

@ApiSchema({ name: 'ReorderRow' })
export class ReorderRowDto extends ReorderFiguresDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty() baseUnitName: string;
  @ApiProperty({ type: Number, nullable: true }) homeWarehouseId: number | null;
  @ApiProperty({ type: Number, nullable: true }) mainSupplierId: number | null;
  @ApiProperty({ type: String, nullable: true }) mainSupplierName: string | null;
  @ApiProperty({
    type: [ReorderLocationRowDto],
    description: 'One line per location of a scope of several where the product has anything',
  })
  locations: ReorderLocationRowDto[];
}

@ApiSchema({ name: 'ReorderLocation' })
export class ReorderLocationDto {
  @ApiProperty() id: number;
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: KINDS }) kind: (typeof KINDS)[number];
}

@ApiSchema({ name: 'ReorderCounts' })
export class ReorderCountsDto {
  @ApiProperty() OUT: number;
  @ApiProperty() LOW: number;
  @ApiProperty() OK: number;
}

@ApiSchema({ name: 'ReorderPage' })
export class ReorderPageDto {
  @ApiProperty({ type: [ReorderRowDto] }) data: ReorderRowDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
  @ApiProperty({ description: 'Rows the filters keep, the status included' }) total: number;
  @ApiProperty({ type: ReorderCountsDto, description: 'Rows per status under the other filters' })
  counts: ReorderCountsDto;
  @ApiProperty({ type: [ReorderLocationDto], description: 'The locations of the scope' })
  locations: ReorderLocationDto[];
  @ApiProperty({ description: 'First day of the sales window (YYYY-MM-DD)' }) salesFrom: string;
  @ApiProperty({ description: 'Last day of the sales window (YYYY-MM-DD)' }) salesTo: string;
  @ApiProperty() salesDays: number;
  @ApiProperty({ description: 'Days of cover below which a product is running low' })
  attentionDays: number;
  @ApiProperty({ type: String, format: 'date-time' }) refreshedAt: string;
}
