import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/page';
import { DOOR_DOC_KINDS } from '../schema';
import { DOOR_REFUSALS, type DoorDocKind } from '../services/door-locks.service';
import { queryBoolean, trimmed } from './bins.dto';

// Door locks (ADR-0381).

export class DoorDeviceInputDto {
  @ApiProperty({ maxLength: 60 })
  @Transform(trimmed)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name: string;

  @ApiProperty() @IsInt() @Min(1) warehouseId: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 720, default: 24 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  validHours?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 60, default: 5 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  openSeconds?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

@ApiSchema({ name: 'DoorDevice' })
export class DoorDeviceDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty() warehouseId: number;
  @ApiProperty() warehouseName: string;
  @ApiProperty({ description: 'The token’s first characters' }) tokenHint: string;
  @ApiProperty() tokenIssuedAt: string;
  @ApiProperty() validHours: number;
  @ApiProperty() openSeconds: number;
  @ApiProperty() active: boolean;
  @ApiProperty({ type: String, nullable: true }) lastSeenAt: string | null;
  @ApiProperty() createdAt: string;
}

@ApiSchema({ name: 'DoorDeviceWithToken' })
export class DoorDeviceWithTokenDto {
  @ApiProperty({ type: DoorDeviceDto }) device: DoorDeviceDto;
  @ApiProperty({
    description: 'Shown once: the device sends it as `Authorization: Bearer <token>`',
  })
  token: string;
}

export class DoorLogQueryDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  deviceId?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  ok?: boolean;
}

@ApiSchema({ name: 'DoorLogEntry' })
export class DoorLogEntryDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: Number, nullable: true }) deviceId: number | null;
  @ApiProperty({ type: String, nullable: true }) deviceName: string | null;
  @ApiProperty() code: string;
  @ApiProperty({ enum: DOOR_DOC_KINDS, nullable: true }) docKind: DoorDocKind | null;
  @ApiProperty({ type: String, nullable: true }) docNumber: string | null;
  @ApiProperty() ok: boolean;
  @ApiProperty({ type: String, nullable: true, description: `One of ${DOOR_REFUSALS.join(', ')}` })
  reason: string | null;
  @ApiProperty({ type: String, nullable: true }) ip: string | null;
  @ApiProperty() createdAt: string;
}

@ApiSchema({ name: 'DoorLogPage' })
export class DoorLogPageDto {
  @ApiProperty({ type: [DoorLogEntryDto] }) data: DoorLogEntryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class DoorVerifyQueryDto {
  @ApiPropertyOptional({ description: 'What the scanner read', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  code?: string;
}

@ApiSchema({ name: 'DoorVerdict' })
export class DoorVerdictDto {
  @ApiProperty() ok: boolean;
  @ApiPropertyOptional({ description: 'The document’s number (let in)' }) doc?: string;
  @ApiPropertyOptional({ description: 'Seconds the lock stays open (let in)' }) sec?: number;
  @ApiPropertyOptional({ description: 'Why not, in Mongolian (refused)' }) reason?: string;
}
