import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Permission } from '@tugeel/shared/auth';
import { businessDate } from '@tugeel/shared/time';
import { AppError } from '../../../common/errors/app-error';
import {
  Authenticated,
  type AuthContext,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  FacilityDayDto,
  FacilityDayQueryDto,
  FacilityPhotoDto,
  FacilityPhotoRequestDto,
  FacilityPointDto,
  FacilityPointRequestDto,
  FacilityRatingRequestDto,
  FacilityReadingsRequestDto,
  FacilitySetupDto,
  FacilitySetupQueryDto,
  FacilityStatusDto,
  FacilityTaskDto,
  FacilityTaskRequestDto,
} from '../dto/facility.dto';
import { type DayView, FacilityService, type PhotoView } from '../services/facility.service';

const TAKE: Permission = 'facility.photos.take';
const RECORD: Permission = 'facility.checks.record';
const SETTINGS: Permission = 'facility.settings.manage';

/**
 * `@RequirePermission` asks for every right it lists; a route for one who holds any of them is
 * `@Authenticated()` and checks here.
 */
function requireAny(ctx: AuthContext, ...permissions: Permission[]): void {
  if (!permissions.some((permission) => ctx.permissions.has(permission))) {
    throw new AppError('FORBIDDEN', 'none of the rights this route takes', {
      reason: 'PERMISSION',
    });
  }
}

const toPhotoDto = (photo: PhotoView): FacilityPhotoDto => ({
  ...photo,
  takenAt: photo.takenAt.toISOString(),
  ratedAt: photo.ratedAt?.toISOString() ?? null,
});

const toDayDto = (day: DayView): FacilityDayDto => ({
  ...day,
  points: day.points.map((point) => ({
    ...point,
    reading: point.reading && {
      ...point.reading,
      recordedAt: point.reading.recordedAt.toISOString(),
    },
  })),
  photos: day.photos.map(toPhotoDto),
});

/**
 * «Орчны хяналт» (ADR-0271): the staff app's daily check of the store's chillers, freezers and
 * hall by the floor organiser, the cleaners' camera photos and the organiser's ratings of them.
 */
@ApiTags('facility')
@Controller('facility')
export class FacilityController {
  constructor(private readonly facility: FacilityService) {}

  /** The check points and the cleaning tasks. */
  @Get('setup')
  @Authenticated()
  @ApiOkResponse({ type: FacilitySetupDto })
  setup(
    @CurrentUser() ctx: AuthContext,
    @Query() query: FacilitySetupQueryDto,
  ): Promise<FacilitySetupDto> {
    requireAny(ctx, RECORD, TAKE, SETTINGS);
    return this.facility.setup(query.includeArchived === 'true');
  }

  /** What the staff app keeps reminding of; zeros for one who holds neither right. */
  @Get('status')
  @Authenticated()
  @ApiOkResponse({ type: FacilityStatusDto })
  status(@CurrentUser() ctx: AuthContext): Promise<FacilityStatusDto> {
    return this.facility.status(ctx);
  }

  /** One day's sheet: readings, tasks and the photos by time. */
  @Get('day')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityDayDto })
  async day(@Query() query: FacilityDayQueryDto): Promise<FacilityDayDto> {
    return toDayDto(await this.facility.day(query.date ?? businessDate()));
  }

  /** Today's readings: the points typed; one typed again replaces its value. */
  @Put('day/:date/readings')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityDayDto })
  async readings(
    @CurrentUser() ctx: AuthContext,
    @Param('date') date: string,
    @Body() dto: FacilityReadingsRequestDto,
  ): Promise<FacilityDayDto> {
    return toDayDto(await this.facility.recordReadings(ctx, date, dto.readings));
  }

  /** A cleaner's photo: stamped with the server's date and time and kept small. */
  @Post('photos')
  @RequirePermission(TAKE)
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityPhotoDto })
  async addPhoto(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityPhotoRequestDto,
  ): Promise<FacilityPhotoDto> {
    return toPhotoDto(
      await this.facility.addPhoto(ctx, {
        fileId: dto.fileId,
        taskId: dto.taskId,
        deviceTakenAt: dto.deviceTakenAt ? new Date(dto.deviceTakenAt) : null,
      }),
    );
  }

  /** The person's own photos of a day (today when left out). */
  @Get('photos/mine')
  @RequirePermission(TAKE)
  @ApiOkResponse({ type: [FacilityPhotoDto] })
  async myPhotos(
    @CurrentUser() ctx: AuthContext,
    @Query() query: FacilityDayQueryDto,
  ): Promise<FacilityPhotoDto[]> {
    return (await this.facility.myPhotos(ctx, query.date ?? businessDate())).map(toPhotoDto);
  }

  @Get('photos/:id')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityPhotoDto })
  async photo(@Param('id', ParseIntPipe) id: number): Promise<FacilityPhotoDto> {
    return toPhotoDto(await this.facility.photo(id));
  }

  /** The organiser's rating of a photo, within its days. */
  @Put('photos/:id/rating')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityPhotoDto })
  async rate(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityRatingRequestDto,
  ): Promise<FacilityPhotoDto> {
    return toPhotoDto(await this.facility.rate(ctx, id, dto.rating, dto.note));
  }

  @Post('points')
  @RequirePermission(SETTINGS)
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityPointDto })
  createPoint(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityPointRequestDto,
  ): Promise<FacilityPointDto> {
    return this.facility.savePoint(ctx, null, dto);
  }

  @Put('points/:id')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacilityPointDto })
  updatePoint(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityPointRequestDto,
  ): Promise<FacilityPointDto> {
    return this.facility.savePoint(ctx, id, dto);
  }

  @Post('tasks')
  @RequirePermission(SETTINGS)
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityTaskDto })
  createTask(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityTaskRequestDto,
  ): Promise<FacilityTaskDto> {
    return this.facility.saveTask(ctx, null, dto);
  }

  @Put('tasks/:id')
  @RequirePermission(SETTINGS)
  @HttpCode(200)
  @ApiOkResponse({ type: FacilityTaskDto })
  updateTask(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityTaskRequestDto,
  ): Promise<FacilityTaskDto> {
    return this.facility.saveTask(ctx, id, dto);
  }
}
