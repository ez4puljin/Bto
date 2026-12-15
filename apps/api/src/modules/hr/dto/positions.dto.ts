import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

@ApiSchema({ name: 'HrPositionSalary' })
export class HrPositionSalaryDto {
  @ApiProperty() effectiveMonth: string;
  @ApiProperty() baseSalary: string;
}

@ApiSchema({ name: 'HrPositionRole' })
export class HrPositionRoleDto {
  @ApiProperty() id: number;
  @ApiProperty({ type: String, nullable: true }) code: string | null;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: [String] }) permissions: string[];
}

@ApiSchema({ name: 'HrPosition' })
export class HrPositionDto {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
  @ApiProperty({ description: 'the position’s own permission set (ADR-0275)' }) roleId: number;
  @ApiProperty({ type: [String] }) permissions: string[];
  @ApiProperty() adminPosition: boolean;
  @ApiProperty({ type: [Number] }) roleIds: number[];
  @ApiProperty({ type: [HrPositionRoleDto] }) roles: HrPositionRoleDto[];
  @ApiProperty({ type: String, nullable: true }) baseSalary: string | null;
  @ApiProperty({ type: String, nullable: true }) nextBaseSalary: string | null;
  @ApiProperty({ type: String, nullable: true }) nextEffectiveMonth: string | null;
  @ApiProperty({ type: [HrPositionSalaryDto] }) salaryHistory: HrPositionSalaryDto[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt: string | null;
  @ApiProperty() employeeCount: number;
  @ApiProperty() grantsAdmin: boolean;
  @ApiProperty() canAssign: boolean;
}

@ApiSchema({ name: 'HrPositionRequest' })
export class HrPositionRequestDto {
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(80)
  name: string;
  @ApiProperty({
    type: String,
    nullable: true,
    required: false,
    deprecated: true,
    description: 'ignored since ADR-0359: salaries live on the employee',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(/^\d{1,12}(\.\d{1,2})?$/)
  baseSalary?: string | null;
  @ApiProperty({ type: [String], description: 'the rights the position gives (ADR-0275)' })
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsString({ each: true })
  permissions: string[];
  @ApiProperty({ description: 'the position also gives ADMIN, every right' })
  @IsBoolean()
  grantsAdmin: boolean;
}
