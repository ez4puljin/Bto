import { ApiProperty, ApiSchema } from '@nestjs/swagger';

/** An app's newest published APK (ADR-0166). */
@ApiSchema({ name: 'AppRelease' })
export class AppReleaseDto {
  @ApiProperty({ example: '0.4.0' })
  version!: string;

  /** Grows with every build; the phone compares it with its own. */
  @ApiProperty({ example: 445441 })
  versionCode!: number;

  @ApiProperty({ example: 78_500_000 })
  sizeBytes!: number;

  /**
   * The same APK on the store's LAN (ADR-0166, docs/modules/mobile.md §9): a phone that reaches it downloads from there, at
   * LAN speed; any other phone uses the public address. Null when the centre has no LAN address set.
   */
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'http://192.168.1.250/api/v1/app-releases/staff/apk/bto-staff-0.28.6-493000.apk',
  })
  lanUrl!: string | null;
}

@ApiSchema({ name: 'AppReleaseLookup' })
export class AppReleaseLookupDto {
  @ApiProperty({ type: AppReleaseDto, nullable: true })
  release!: AppReleaseDto | null;
}
