import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { queryBoolean, queryInteger } from '../../../common/pagination/page';
import { MAX_PICTURE_PRODUCTS } from '../services/ad-image-flow.service';
import {
  IMAGE_CHECK_REASONS,
  IMAGE_QUALITIES,
  type ImageCheck,
  type ImageQuality,
} from '../services/image-settings-flow.service';
import {
  PRODUCT_FACTS,
  type ProductFact,
  SKILL_FIELD_TYPES,
  SKILL_SHAPES,
  type SkillFieldType,
  type SkillShape,
} from '../skills/skill-file';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

@ApiSchema({ name: 'MarketingSkillField' })
export class MarketingSkillFieldDto {
  @ApiProperty() key: string;
  @ApiProperty({ enum: SKILL_FIELD_TYPES }) type: SkillFieldType;
  @ApiProperty({ description: "The field's name in the skill file (Mongolian)" }) label: string;
  @ApiProperty() required: boolean;
  @ApiProperty({ type: String, nullable: true }) placeholder: string | null;
  @ApiProperty({ type: [String], description: "A select's choices" }) options: string[];
  @ApiProperty({
    type: String,
    enum: PRODUCT_FACTS,
    nullable: true,
    description: 'Filled from the chosen product (ADR-0265)',
  })
  fill: ProductFact | null;
  @ApiProperty({ description: 'A check that starts ticked' }) checked: boolean;
}

@ApiSchema({ name: 'MarketingSkill' })
export class MarketingSkillDto {
  @ApiProperty({ description: 'The skill file name without .md' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty() description: string;
  @ApiProperty({ enum: SKILL_SHAPES }) shape: SkillShape;
  @ApiProperty({ type: [MarketingSkillFieldDto] }) fields: MarketingSkillFieldDto[];
}

@ApiSchema({ name: 'MarketingStatus' })
export class MarketingStatusDto {
  @ApiProperty({ description: 'An image service key is saved and readable' }) configured: boolean;
}

@ApiSchema({ name: 'AdImageProduct' })
export class AdImageProductDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  productId: number;

  @ApiProperty({
    description: 'The price written beside it, «8 900₮»; empty writes none',
  })
  @Transform(trimmed)
  @IsString()
  @MaxLength(120)
  price: string;
}

@ApiSchema({ name: 'AdImageRequest' })
export class StartAdImageDto {
  @ApiProperty({ description: 'A skill id from GET /marketing/skills' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,62}$/)
  skillId: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: "The skill's fields by key; a product field carries the product id",
  })
  @IsObject()
  values: Record<string, string>;

  @ApiPropertyOptional({
    type: [Number],
    description: 'Up to 3 uploads of kind marketing.photo the model is shown (ADR-0263)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsInt({ each: true })
  @Min(1, { each: true })
  photoFileIds?: number[];

  @ApiPropertyOptional({
    type: [AdImageProductDto],
    description:
      "The products on the picture with their prices (owner 2026-12-21); in place of the skill's product field",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PICTURE_PRODUCTS)
  @ValidateNested({ each: true })
  @Type(() => AdImageProductDto)
  products?: AdImageProductDto[];
}

@ApiSchema({ name: 'AdImageStarted' })
export class AdImageStartedDto {
  @ApiProperty() id: string;
}

@ApiSchema({ name: 'AdImageFailure' })
export class AdImageFailureDto {
  @ApiProperty({ description: 'TIMEOUT, NETWORK, HTTP, INVALID_RESPONSE or INTERNAL' })
  reason: string;
  @ApiProperty({ type: Number, nullable: true }) status: number | null;
  @ApiProperty({ type: String, nullable: true }) providerCode: string | null;
}

@ApiSchema({ name: 'AdImage' })
export class AdImageDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: ['PENDING', 'DONE', 'FAILED'] }) status: 'PENDING' | 'DONE' | 'FAILED';
  @ApiProperty({ type: String, nullable: true, description: 'A PNG in base64, once DONE' })
  image: string | null;
  @ApiProperty({ type: AdImageFailureDto, nullable: true }) failure: AdImageFailureDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The picture in the gallery once kept (ADR-0264)',
  })
  savedId: number | null;
}

@ApiSchema({ name: 'MarketingListPrice' })
export class ListPriceDto {
  @ApiProperty({ description: '«12 900₮», with the discounts' }) price: string;
  @ApiProperty({ type: String, nullable: true, description: 'Before the discounts' })
  regularPrice: string | null;
  @ApiProperty({ type: String, nullable: true, description: '«-20%»' }) discount: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Bulk quantity in base units' })
  bulkQty: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'One base unit from that quantity' })
  bulkPrice: string | null;
  @ApiProperty({ description: 'The price line for the picture, «8 900₮ · 12+ ш: 8 500₮»' })
  text: string;
}

@ApiSchema({ name: 'MarketingProductFacts' })
export class ProductFactsDto {
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true, description: '«15 900₮», before the discounts' })
  regularPrice: string | null;
  @ApiProperty({ type: String, nullable: true, description: '«12 900₮», with the discounts' })
  price: string | null;
  @ApiProperty({ type: String, nullable: true, description: '«-20%»; null without a discount' })
  discount: string | null;
  @ApiProperty({ type: String, enum: ['RETAIL', 'WHOLESALE'], nullable: true })
  list: 'RETAIL' | 'WHOLESALE' | null;
  @ApiProperty({ type: ListPriceDto, nullable: true, description: 'The wholesale list today' })
  wholesale: ListPriceDto | null;
  @ApiProperty({
    type: ListPriceDto,
    nullable: true,
    description: "The supermarket till's price today with its bulk price",
  })
  retail: ListPriceDto | null;
}

@ApiSchema({ name: 'MarketingGalleryQuery' })
export class GalleryQueryDto {
  @ApiPropertyOptional({ description: 'The last id of the previous page' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  cursor?: number;

  @ApiPropertyOptional({ description: "Only the caller's own pictures" })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  mine?: boolean;
}

@ApiSchema({ name: 'MarketingGalleryItem' })
export class GalleryItemDto {
  @ApiProperty() id: number;
  @ApiProperty() skillId: string;
  @ApiProperty() skillTitle: string;
  @ApiProperty() size: string;
  @ApiProperty({ type: String, nullable: true }) userName: string | null;
  @ApiProperty() mine: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

@ApiSchema({ name: 'MarketingGalleryPage' })
export class GalleryPageDto {
  @ApiProperty({ type: [GalleryItemDto] }) data: GalleryItemDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'MarketingGalleryPictureQuery' })
export class GalleryPictureQueryDto {
  @ApiPropertyOptional({ description: 'The JPEG thumbnail instead of the PNG' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  thumb?: boolean;
}

@ApiSchema({ name: 'MarketingImageSettings' })
export class ImageSettingsDto {
  @ApiProperty({ type: String, nullable: true, description: "The saved key's last characters" })
  keyHint: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The first characters of the saved key, then ****; never the whole key',
  })
  keyMask: string | null;
  @ApiProperty() keyUnreadable: boolean;
  @ApiProperty() secretReady: boolean;
  @ApiProperty() model: string;
  @ApiProperty({ enum: IMAGE_QUALITIES }) quality: ImageQuality;
  @ApiProperty({ type: String, nullable: true, description: 'The name on every picture' })
  brandName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updatedAt: Date | null;
  @ApiProperty({ type: String, nullable: true }) updatedBy: string | null;
}

@ApiSchema({ name: 'MarketingImageSettingsUpdateRequest' })
export class UpdateImageSettingsDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    writeOnly: true,
    description: "OpenAI's key; null removes the saved one. Never returned",
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(8, 300)
  @Matches(/^\S+$/)
  apiKey?: string | null;

  @ApiPropertyOptional({ description: 'The image model, e.g. gpt-image-1' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,80}$/)
  model?: string;

  @ApiPropertyOptional({ enum: IMAGE_QUALITIES })
  @IsOptional()
  @IsIn(IMAGE_QUALITIES)
  quality?: ImageQuality;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'The company name written on every picture; null or empty writes none',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(80)
  brandName?: string | null;
}

@ApiSchema({ name: 'MarketingImageSettingsTestRequest' })
export class TestImageSettingsDto {
  @ApiPropertyOptional({ writeOnly: true, description: 'A typed key; without it the saved one' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(8, 300)
  @Matches(/^\S+$/)
  apiKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]{1,80}$/)
  model?: string;
}

@ApiSchema({ name: 'MarketingImageSettingsTestResult' })
export class ImageCheckDto {
  @ApiProperty() ok: boolean;
  @ApiProperty({ type: String, enum: IMAGE_CHECK_REASONS, nullable: true })
  reason: ImageCheck['reason'];
  @ApiProperty({ type: Number, nullable: true }) status: number | null;
  @ApiProperty({ type: String, nullable: true }) providerCode: string | null;
}

@ApiSchema({ name: 'MarketingUsageTotals' })
export class MarketingUsageTotalsDto {
  @ApiProperty() pictures: number;
  @ApiProperty() done: number;
  @ApiProperty() failed: number;
  @ApiProperty({ description: 'Estimated cost in USD, 4 decimals' }) costUsd: string;
}

@ApiSchema({ name: 'MarketingUsageDay' })
export class MarketingUsageDayDto {
  @ApiProperty({ description: 'Ulaanbaatar date' }) date: string;
  @ApiProperty() done: number;
  @ApiProperty() failed: number;
  @ApiProperty() costUsd: string;
}

@ApiSchema({ name: 'MarketingUsageByUser' })
export class MarketingUsageByUserDto extends MarketingUsageTotalsDto {
  @ApiProperty({ type: Number, nullable: true }) userId: number | null;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastAt: Date | null;
}

@ApiSchema({ name: 'MarketingUsageBySkill' })
export class MarketingUsageBySkillDto extends MarketingUsageTotalsDto {
  @ApiProperty() skillId: string;
  @ApiProperty({ type: String, nullable: true, description: 'Null for a skill file since removed' })
  title: string | null;
}

@ApiSchema({ name: 'MarketingUsageRow' })
export class MarketingUsageRowDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, format: 'date-time' }) at: Date;
  @ApiProperty({ type: String, nullable: true }) userName: string | null;
  @ApiProperty() skillId: string;
  @ApiProperty({ type: String, nullable: true }) title: string | null;
  @ApiProperty() model: string;
  @ApiProperty() quality: string;
  @ApiProperty() size: string;
  @ApiProperty() withPhoto: boolean;
  @ApiProperty({ enum: ['PENDING', 'DONE', 'FAILED'] }) status: string;
  @ApiProperty({ type: String, nullable: true }) failureReason: string | null;
  @ApiProperty({ type: String, nullable: true }) providerCode: string | null;
  @ApiProperty({ type: String, nullable: true }) costUsd: string | null;
}

@ApiSchema({ name: 'MarketingUsage' })
export class MarketingUsageDto {
  @ApiProperty({ enum: [7, 30, 90] }) days: number;
  @ApiProperty({ type: MarketingUsageTotalsDto }) today: MarketingUsageTotalsDto;
  @ApiProperty({ type: MarketingUsageTotalsDto }) month: MarketingUsageTotalsDto;
  @ApiProperty({ type: MarketingUsageTotalsDto }) period: MarketingUsageTotalsDto;
  @ApiProperty({ type: [MarketingUsageDayDto] }) byDay: MarketingUsageDayDto[];
  @ApiProperty({ type: [MarketingUsageByUserDto] }) byUser: MarketingUsageByUserDto[];
  @ApiProperty({ type: [MarketingUsageBySkillDto] }) bySkill: MarketingUsageBySkillDto[];
  @ApiProperty({ type: [MarketingUsageRowDto] }) recent: MarketingUsageRowDto[];
}
