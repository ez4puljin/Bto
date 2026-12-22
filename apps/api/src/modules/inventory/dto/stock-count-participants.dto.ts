import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import {
  COUNT_PARTICIPANT_NOTE_MAX,
  COUNT_PARTICIPANT_RATINGS,
  type CountParticipantRating,
  MAX_COUNT_PARTICIPANTS,
} from '@tugeel/shared/inventory';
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
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { trimmed } from './bins.dto';

// Who is called to a product count and how they took part (ADR-0393).

@ApiSchema({ name: 'StockCountParticipant' })
export class StockCountParticipantDto {
  @ApiProperty() userId: number;
  @ApiProperty() name: string;
  @ApiProperty({ type: Boolean, nullable: true, description: 'Null until marked' })
  came: boolean | null;
  @ApiProperty({ enum: COUNT_PARTICIPANT_RATINGS, type: String, nullable: true })
  rating: CountParticipantRating | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) markedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) markedByName: string | null;
  @ApiProperty({ description: 'Products this person counted here' }) products: number;
}

@ApiSchema({ name: 'StockCountParticipantsRequest' })
export class StockCountParticipantsRequestDto {
  @ApiProperty({ type: [Number], description: 'The whole list; who is left out is taken off' })
  @IsArray()
  @ArrayMaxSize(MAX_COUNT_PARTICIPANTS)
  @IsInt({ each: true })
  @Min(1, { each: true })
  userIds: number[];
}

@ApiSchema({ name: 'StockCountMarkInput' })
export class StockCountMarkInputDto {
  @ApiProperty() @IsInt() @Min(1) userId: number;
  @ApiProperty() @IsBoolean() came: boolean;
  @ApiPropertyOptional({
    enum: COUNT_PARTICIPANT_RATINGS,
    type: String,
    nullable: true,
    description: 'Required of someone who came',
  })
  @IsOptional()
  @IsIn(COUNT_PARTICIPANT_RATINGS)
  rating?: CountParticipantRating | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Required with FAIR and POOR; the person reads it',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(COUNT_PARTICIPANT_NOTE_MAX)
  note?: string | null;
}

@ApiSchema({ name: 'StockCountMarksRequest' })
export class StockCountMarksRequestDto {
  @ApiProperty({ type: [StockCountMarkInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_COUNT_PARTICIPANTS)
  @ValidateNested({ each: true })
  @Type(() => StockCountMarkInputDto)
  marks: StockCountMarkInputDto[];
}

@ApiSchema({ name: 'MyStockCountParticipation' })
export class MyStockCountParticipationDto {
  @ApiProperty() stocktakeId: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ type: String, format: 'date', description: 'The day the count began' })
  day: string;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ type: String, nullable: true }) scopeLabel: string | null;
  @ApiProperty({ type: Boolean, nullable: true, description: 'Null until marked' })
  came: boolean | null;
  @ApiProperty({ enum: COUNT_PARTICIPANT_RATINGS, type: String, nullable: true })
  rating: CountParticipantRating | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
}
