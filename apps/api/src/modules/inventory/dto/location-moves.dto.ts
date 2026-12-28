import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';
import { LOCATION_MOVE_SIDES, LOCATION_MOVE_STATUSES } from '../schema';
import {
  type LocationMoveSide,
  type LocationMoveStage,
  type LocationMoveStatus,
  MAX_LOCATION_MOVE_LINES,
} from '../services/location-moves.service';
import { QTY, queryBoolean, trimmed } from './bins.dto';

const STAGES = ['DRAFT', 'SENT', 'SOURCES', 'DESTS', 'POSTED', 'CANCELLED'] as const;

// «Хөдөлгөөн» (ADR-0371): quantities are strings in the product's base unit.

export class LocationMoveLineInputDto {
  @ApiProperty() @IsInt() @Min(1) productId: number;
  @ApiProperty() @IsInt() @Min(1) sourceWarehouseId: number;
  @ApiProperty() @IsInt() @Min(1) destWarehouseId: number;
  @ApiProperty({ example: '12', description: 'In the product’s base unit' })
  @Matches(QTY)
  qty: string;
}

export class CreateLocationMoveDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({ type: [LocationMoveLineInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LOCATION_MOVE_LINES)
  @ValidateNested({ each: true })
  @Type(() => LocationMoveLineInputDto)
  lines?: LocationMoveLineInputDto[];
}

export class UpdateLocationMoveDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class UpdateLocationMoveLineDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) sourceWarehouseId?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) destWarehouseId?: number;
  @ApiPropertyOptional({ example: '12' }) @IsOptional() @Matches(QTY) qty?: string;
}

export class CancelLocationMoveDto {
  @ApiProperty({ minLength: 1, maxLength: 300, description: 'Why, always written (ADR-0425)' })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  reason: string;
}

export class LocationMoveConfirmLineDto {
  @ApiProperty() @IsInt() @Min(1) lineId: number;
  @ApiProperty({ example: '12', description: 'Base units; 0 = none' })
  @Matches(/^\d{1,11}(\.\d{1,3})?$/)
  qty: string;
}

export class ConfirmLocationMoveDto {
  @ApiProperty() @IsInt() @Min(1) warehouseId: number;
  @ApiProperty({ enum: LOCATION_MOVE_SIDES }) @IsIn(LOCATION_MOVE_SIDES) side: LocationMoveSide;
  @ApiProperty({ type: [LocationMoveConfirmLineDto] })
  @IsArray()
  @ArrayMaxSize(MAX_LOCATION_MOVE_LINES)
  @ValidateNested({ each: true })
  @Type(() => LocationMoveConfirmLineDto)
  lines: LocationMoveConfirmLineDto[];
}

export class WithdrawLocationMoveDto {
  @ApiProperty() @IsInt() @Min(1) warehouseId: number;
  @ApiProperty({ enum: LOCATION_MOVE_SIDES }) @IsIn(LOCATION_MOVE_SIDES) side: LocationMoveSide;
}

export class LocationMoveListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: LOCATION_MOVE_STATUSES })
  @IsOptional()
  @IsIn(LOCATION_MOVE_STATUSES)
  status?: LocationMoveStatus;
  @ApiPropertyOptional({ description: 'Only moves a location of the caller has still to confirm' })
  @IsOptional()
  @Transform(queryBoolean)
  mine?: boolean;
}

@ApiSchema({ name: 'LocationMoveProgress' })
export class LocationMoveProgressDto {
  @ApiProperty() confirmed: number;
  @ApiProperty() total: number;
}

@ApiSchema({ name: 'LocationMoveLine' })
export class LocationMoveLineDto {
  @ApiProperty() id: number;
  @ApiProperty() productId: number;
  @ApiProperty() productSku: string;
  @ApiProperty() productName: string;
  @ApiProperty({ description: 'The base unit, the unit of every quantity' }) unitName: string;
  @ApiProperty() sourceWarehouseId: number;
  @ApiProperty() sourceWarehouseName: string;
  @ApiProperty() destWarehouseId: number;
  @ApiProperty() destWarehouseName: string;
  @ApiProperty({ type: String, nullable: true }) homeWarehouseName: string | null;
  @ApiProperty() sourceOnHand: string;
  @ApiProperty() qty: string;
  @ApiProperty({ type: String, nullable: true }) sentQty: string | null;
  @ApiProperty({ type: String, nullable: true }) receivedQty: string | null;
  @ApiProperty() mismatch: boolean;
  @ApiProperty({ type: Number, nullable: true }) transferId: number | null;
  @ApiProperty({ type: String, nullable: true }) transferNumber: string | null;
}

@ApiSchema({ name: 'LocationMoveSignoff' })
export class LocationMoveSignoffDto {
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ enum: LOCATION_MOVE_SIDES }) side: LocationMoveSide;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) confirmedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) confirmedByName: string | null;
  @ApiProperty({ description: 'The caller may confirm for this location' }) mine: boolean;
}

@ApiSchema({ name: 'LocationMoveDetail' })
export class LocationMoveDetailDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: LOCATION_MOVE_STATUSES }) status: LocationMoveStatus;
  @ApiProperty({ enum: STAGES }) stage: LocationMoveStage;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: LocationMoveProgressDto }) sources: LocationMoveProgressDto;
  @ApiProperty({ type: LocationMoveProgressDto }) dests: LocationMoveProgressDto;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) sentAt: string | null;
  @ApiProperty({ type: String, nullable: true }) sentByName: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) postedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) cancelledAt: string | null;
  @ApiProperty({ type: String, nullable: true }) cancelledByName: string | null;
  @ApiProperty({ type: String, nullable: true }) cancelReason: string | null;
  @ApiProperty({ description: 'The caller may cancel it now; a posted one sends the goods back' })
  canCancel: boolean;
  @ApiProperty({ type: [LocationMoveLineDto] }) lines: LocationMoveLineDto[];
  @ApiProperty({ type: [LocationMoveSignoffDto] }) signoffs: LocationMoveSignoffDto[];
}

@ApiSchema({ name: 'LocationMoveSummary' })
export class LocationMoveSummaryDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) number: string | null;
  @ApiProperty({ enum: LOCATION_MOVE_STATUSES }) status: LocationMoveStatus;
  @ApiProperty({ enum: STAGES }) stage: LocationMoveStage;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
  @ApiProperty({ type: LocationMoveProgressDto }) sources: LocationMoveProgressDto;
  @ApiProperty({ type: LocationMoveProgressDto }) dests: LocationMoveProgressDto;
  @ApiProperty({ type: String, nullable: true }) cancelReason: string | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: [String] }) warehouseNames: string[];
  @ApiProperty() waitingForMe: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, nullable: true }) createdByName: string | null;
}

@ApiSchema({ name: 'LocationMovePage' })
export class LocationMovePageDto {
  @ApiProperty({ type: [LocationMoveSummaryDto] }) data: LocationMoveSummaryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'LocationMoveLocation' })
export class LocationMoveLocationDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['WHOLESALE', 'STORE'] }) kind: string;
}
