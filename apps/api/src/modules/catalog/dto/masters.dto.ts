import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { SKU_PATTERN } from '@tugeel/shared/catalog';
import { CATEGORY_ICON_KEYS } from '@tugeel/shared/category-icons';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const CLASSIFICATION_CODE = /^[0-9]{7}$/;

@ApiSchema({ name: 'Uom' })
export class UomDto {
  @ApiProperty() id: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'System units only (PCS, BLOCK, BOX, KG)',
  })
  code: string | null;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'Quantities of products based on this unit may have decimals' })
  fractional: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'Default e-Barimt measure unit' })
  measureUnit: string | null;
}

@ApiSchema({ name: 'UomList' })
export class UomListDto {
  @ApiProperty({ type: [UomDto] }) data: UomDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Always null: the list is short' })
  nextCursor: null;
}

@ApiSchema({ name: 'UomCreateRequest' })
export class CreateUomDto {
  @ApiProperty({ maxLength: 40 })
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  name: string;

  @ApiProperty() @IsBoolean() fractional: boolean;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 50 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  measureUnit?: string | null;
}

@ApiSchema({ name: 'UomUpdateRequest' })
export class UpdateUomDto {
  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 50 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  measureUnit?: string | null;
}

@ApiSchema({ name: 'Category' })
export class CategoryDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: Number, nullable: true }) parentId: number | null;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true, description: 'Default БҮНА code (7 digits)' })
  defaultClassificationCode: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Own block of product codes; null: the nearest ancestor range applies (ADR-0044)',
  })
  skuFrom: string | null;
  @ApiProperty({ type: String, nullable: true }) skuTo: string | null;
  @ApiProperty({ description: 'Products directly in this category' }) productCount: number;
  @ApiProperty() childCount: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'A top category’s picture in «Bto300» (ADR-0092 #6)',
  })
  imageUrl: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The drawing chosen for it (ADR-0163); null: the one its name asks for',
  })
  iconKey: string | null;
}

@ApiSchema({ name: 'CategoryImageRequest' })
export class CategoryImageDto {
  @ApiProperty({ description: 'An uploaded file of kind catalog.category_image' })
  @IsInt()
  @Min(1)
  imageFileId: number;
}

@ApiSchema({ name: 'CategoryList' })
export class CategoryListDto {
  @ApiProperty({ type: [CategoryDto] }) data: CategoryDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Always null: the whole tree' })
  nextCursor: null;
}

@ApiSchema({ name: 'CategoryCreateRequest' })
export class CreateCategoryDto {
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  parentId?: number | null;

  @ApiProperty({ maxLength: 100 })
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: CLASSIFICATION_CODE.source })
  @IsOptional()
  @Matches(CLASSIFICATION_CODE)
  defaultClassificationCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    pattern: SKU_PATTERN.source,
    description: 'First code of the block of the category (ADR-0044); both ends or neither',
  })
  @IsOptional()
  @Matches(SKU_PATTERN)
  skuFrom?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: SKU_PATTERN.source })
  @IsOptional()
  @Matches(SKU_PATTERN)
  skuTo?: string | null;

  @ApiPropertyOptional({
    enum: CATEGORY_ICON_KEYS,
    nullable: true,
    description: 'The drawing chosen for it (ADR-0163); null: the one its name asks for',
  })
  @IsOptional()
  @IsIn(CATEGORY_ICON_KEYS)
  iconKey?: string | null;
}

@ApiSchema({ name: 'CategoryUpdateRequest' })
export class UpdateCategoryDto {
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'null moves it to the root' })
  @IsOptional()
  @IsInt()
  @Min(1)
  parentId?: number | null;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: CLASSIFICATION_CODE.source })
  @IsOptional()
  @Matches(CLASSIFICATION_CODE)
  defaultClassificationCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    pattern: SKU_PATTERN.source,
    description: 'First code of the block of the category (ADR-0044); both ends or neither',
  })
  @IsOptional()
  @Matches(SKU_PATTERN)
  skuFrom?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, pattern: SKU_PATTERN.source })
  @IsOptional()
  @Matches(SKU_PATTERN)
  skuTo?: string | null;

  @ApiPropertyOptional({
    enum: CATEGORY_ICON_KEYS,
    nullable: true,
    description: 'The drawing chosen for it (ADR-0163); null: the one its name asks for',
  })
  @IsOptional()
  @IsIn(CATEGORY_ICON_KEYS)
  iconKey?: string | null;
}

const COST_PER_TONNE = /^\d{1,12}(\.\d{1,2})?$/;

@ApiSchema({ name: 'FreightClass' })
export class FreightClassDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({
    example: '150000.00',
    description: 'Transport cost of one tonne, MNT; 0 = not set',
  })
  costPerTonne: string;
  @ApiProperty({ description: 'Order on screens' }) position: number;
  @ApiProperty({ description: 'Products that carry this class' }) productCount: number;
}

@ApiSchema({ name: 'FreightClassList' })
export class FreightClassListDto {
  @ApiProperty({ type: [FreightClassDto] }) data: FreightClassDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Always null: the list is short' })
  nextCursor: null;
  @ApiProperty({ description: 'Products that carry no freight class yet' })
  withoutClass: number;
}

@ApiSchema({ name: 'FreightClassCreateRequest' })
export class CreateFreightClassDto {
  @ApiProperty({ maxLength: 60 })
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name: string;

  @ApiPropertyOptional({ example: '150000', description: 'MNT per tonne; absent = 0' })
  @IsOptional()
  @IsString()
  @Matches(COST_PER_TONNE)
  costPerTonne?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

@ApiSchema({ name: 'FreightClassUpdateRequest' })
export class UpdateFreightClassDto {
  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;

  @ApiPropertyOptional({ example: '150000', description: 'MNT per tonne' })
  @IsOptional()
  @IsString()
  @Matches(COST_PER_TONNE)
  costPerTonne?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}
