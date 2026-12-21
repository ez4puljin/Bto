import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsInt, IsOptional } from 'class-validator';
import { queryIds } from '../../../common/pagination/page';
import { IsDateOnly } from '../../../common/validation/date-only';

@ApiSchema({ name: 'ReceivedProductsQuery' })
export class ReceivedProductsQueryDto {
  @ApiProperty({ example: '2026-11-22' }) @IsDateOnly() from: string;
  @ApiProperty({ example: '2026-12-21' }) @IsDateOnly() to: string;
  @ApiPropertyOptional({
    type: [Number],
    description: 'Warehouses or halls (repeated); every location when absent',
  })
  @IsOptional()
  @Transform(queryIds)
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  warehouseIds?: number[];
}

@ApiSchema({ name: 'ReceivedProduct' })
export class ReceivedProductDto {
  @ApiProperty() productId: number;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: Number, nullable: true }) categoryId: number | null;
  @ApiProperty({ type: String, nullable: true }) unit: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Today's warehouse price of one base unit",
  })
  price: string | null;
  @ApiProperty({ type: String, nullable: true }) thumbUrl: string | null;
  @ApiProperty({ description: 'The last receipt date in the period' }) receivedOn: string;
}

@ApiSchema({ name: 'ReceivedProductsCategory' })
export class ReceivedProductsCategoryDto {
  @ApiProperty({ type: Number, nullable: true }) id: number | null;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty() count: number;
}

@ApiSchema({ name: 'ReceivedProductsReport' })
export class ReceivedProductsReportDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: [ReceivedProductsCategoryDto] }) categories: ReceivedProductsCategoryDto[];
  @ApiProperty({ type: [ReceivedProductDto] }) products: ReceivedProductDto[];
  @ApiProperty() truncated: boolean;
}
