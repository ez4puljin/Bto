import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { PERMISSIONS } from '@tugeel/shared/auth';
import { ArrayMaxSize, IsArray, IsString } from 'class-validator';

@ApiSchema({ name: 'StaffAppMenuPosition' })
export class StaffAppMenuPositionDto {
  @ApiProperty({ type: String, nullable: true, description: "A system role's code" })
  code: string | null;
  @ApiProperty({ type: String, nullable: true, description: "The position's name" })
  name: string | null;
}

@ApiSchema({ name: 'StaffAppMenuPerson' })
export class StaffAppMenuPersonDto {
  @ApiProperty() id: number;
  @ApiProperty() fullName: string;
  @ApiProperty() username: string;
  @ApiProperty({ type: [StaffAppMenuPositionDto] }) positions: StaffAppMenuPositionDto[];
  @ApiProperty({ description: 'ADMIN: every menu' }) admin: boolean;
  @ApiProperty({ enum: PERMISSIONS, enumName: 'Permission', isArray: true })
  positionPermissions: string[];
  @ApiProperty({ enum: PERMISSIONS, enumName: 'Permission', isArray: true })
  extraPermissions: string[];
}

@ApiSchema({ name: 'StaffAppMenuPersonList' })
export class StaffAppMenuPersonListDto {
  @ApiProperty({ type: [StaffAppMenuPersonDto] }) data: StaffAppMenuPersonDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

@ApiSchema({ name: 'StaffAppMenuExtrasRequest' })
export class StaffAppMenuExtrasRequestDto {
  @ApiProperty({ enum: PERMISSIONS, enumName: 'Permission', isArray: true })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  permissions: string[];
}
