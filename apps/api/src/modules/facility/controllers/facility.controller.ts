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
  FacilityCleaningDayDto,
  FacilityCleaningMonthDto,
  FacilityCleaningQueryDto,
  FacilityCriterionDto,
  FacilityCriterionRequestDto,
  FacilityDayDto,
  FacilityDayQueryDto,
  FacilityHandoverDto,
  FacilityMediaRangeDto,
  FacilityMediaTotalDto,
  FacilityMediaUsageDto,
  FacilityMonthQueryDto,
  FacilityPhotoDto,
  FacilityPhotoRequestDto,
  FacilityPointDto,
  FacilityPointRequestDto,
  FacilityRatingRequestDto,
  FacilityReadingsRequestDto,
  FacilityReviewDto,
  FacilityReviewRequestDto,
  FacilitySetupDto,
  FacilitySetupQueryDto,
  FacilityShelfQueryDto,
  FacilityStatusDto,
  FacilityTaskDto,
  FacilityTaskRequestDto,
} from '../dto/facility.dto';
import { type DayView, FacilityService, type PhotoView } from '../services/facility.service';
import { HandoverService, type ReviewView } from '../services/handover.service';

const TAKE: Permission = 'facility.photos.take';
const RECORD: Permission = 'facility.checks.record';
const SETTINGS: Permission = 'facility.settings.manage';
const SHELF: Permission = 'facility.shelf.photos';

/**
 * `@RequirePermission` asks for every right it lists; these routes are for one who holds any of
 * them, so they are `@Authenticated()` and check here.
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

const toReviewDto = (review: ReviewView): FacilityReviewDto => ({
  ...review,
  reviewedAt: review.reviewedAt.toISOString(),
  photos: review.photos.map(toPhotoDto),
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
  constructor(
    private readonly facility: FacilityService,
    private readonly handover: HandoverService,
  ) {}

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

  /**
   * A camera photo: a cleaner's task, a seller's counter in the evening, or the organiser's evidence
   * for a review; stamped with the server's date and time and kept small. The kind's right is
   * checked by the service.
   */
  @Post('photos')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityPhotoDto })
  async addPhoto(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityPhotoRequestDto,
  ): Promise<FacilityPhotoDto> {
    requireAny(ctx, TAKE, SHELF, RECORD);
    return toPhotoDto(
      await this.facility.addPhoto(ctx, {
        kind: dto.kind ?? 'CLEANING',
        fileId: dto.fileId,
        taskId: dto.taskId ?? null,
        deviceTakenAt: dto.deviceTakenAt ? new Date(dto.deviceTakenAt) : null,
        media: dto.media ?? 'IMAGE',
      }),
    );
  }

  /** «Зураг, бичлэгийн хэмжээ»: what the kept pictures and videos weigh, by month (ADR-0312). */
  @Get('media/usage')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacilityMediaUsageDto })
  mediaUsage(): Promise<FacilityMediaUsageDto> {
    return this.facility.mediaUsage();
  }

  /** What a cleanup of these days and kinds would let go. */
  @Get('media/range')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacilityMediaTotalDto })
  mediaInRange(@Query() query: FacilityMediaRangeDto): Promise<FacilityMediaTotalDto> {
    return this.facility.mediaInRange(query);
  }

  /**
   * The admin's cleanup: the pictures and videos of the days and kinds leave the disk at once; the
   * rows, ratings and reviews stay. It cannot be taken back.
   */
  @Post('media/purge')
  @HttpCode(200)
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacilityMediaTotalDto })
  purgeMedia(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityMediaRangeDto,
  ): Promise<FacilityMediaTotalDto> {
    return this.facility.purgeMedia(ctx, dto);
  }

  /** The person's own photos of a day (today when left out). */
  @Get('photos/mine')
  @Authenticated()
  @ApiOkResponse({ type: [FacilityPhotoDto] })
  async myPhotos(
    @CurrentUser() ctx: AuthContext,
    @Query() query: FacilityDayQueryDto,
  ): Promise<FacilityPhotoDto[]> {
    requireAny(ctx, TAKE, SHELF);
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

  // ------------------------------------------------------------------------------- cleaning

  /** «Цэвэрлэгээний зураг» of a day for the organiser: tasks, cleaners and photos by the minute. */
  @Get('cleaning')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityCleaningDayDto })
  async cleaningDay(@Query() query: FacilityCleaningQueryDto): Promise<FacilityCleaningDayDto> {
    const day = await this.facility.cleaningDay(
      query.date ?? businessDate(),
      query.takenBy ?? null,
    );
    return { ...day, photos: day.photos.map(toPhotoDto) };
  }

  /** The month's cleaning ratings by cleaner and day: the web's printable table. */
  @Get('cleaning/month')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityCleaningMonthDto })
  cleaningMonth(@Query() query: FacilityMonthQueryDto): Promise<FacilityCleaningMonthDto> {
    return this.facility.cleaningMonth(query.month);
  }

  // ------------------------------------------------------------------ the 16:00 handover (ADR-0273)

  /** A seller's counter photos of a day, for the organiser's review. */
  @Get('handover/shelf')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: [FacilityPhotoDto] })
  async shelfPhotos(@Query() query: FacilityShelfQueryDto): Promise<FacilityPhotoDto[]> {
    return (await this.facility.shelfPhotos(query.date ?? businessDate(), query.sellerId)).map(
      toPhotoDto,
    );
  }

  /**
   * A day's handover sheet, any day: the criteria, the sellers, the reviews given and every
   * seller's counter videos and photos of that day (the organiser looks a past day up, ADR-0312).
   */
  @Get('handover')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityHandoverDto })
  async handoverDay(@Query() query: FacilityDayQueryDto): Promise<FacilityHandoverDto> {
    const today = businessDate();
    const date = query.date ?? today;
    const [criteria, sellers, reviews, shelf, unratedDays] = await Promise.all([
      this.handover.criteria(false),
      this.handover.sellers(date),
      this.handover.ofDay(date),
      this.facility.shelfPhotos(date, null),
      this.facility.unratedShelfDays(date.slice(0, 7)),
    ]);
    return {
      date,
      today,
      criteria,
      sellers,
      reviews: reviews.map(toReviewDto),
      shelf: shelf.map(toPhotoDto),
      unratedDays,
    };
  }

  /** Today's review of a seller; given again the same day it replaces the earlier one. */
  @Put('handover/reviews')
  @RequirePermission(RECORD)
  @ApiOkResponse({ type: FacilityReviewDto })
  async saveReview(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityReviewRequestDto,
  ): Promise<FacilityReviewDto> {
    return toReviewDto(
      await this.handover.save(ctx, {
        sellerId: dto.sellerId,
        scores: dto.scores,
        note: dto.note,
        photoIds: dto.photoIds ?? [],
      }),
    );
  }

  /** The seller's own reviews, newest first. */
  @Get('handover/mine')
  @RequirePermission(SHELF)
  @ApiOkResponse({ type: [FacilityReviewDto] })
  async myReviews(@CurrentUser() ctx: AuthContext): Promise<FacilityReviewDto[]> {
    return (await this.handover.mine(ctx)).map(toReviewDto);
  }

  /** The seller's own counter videos with the rating and the reason given, newest first. */
  @Get('handover/mine/videos')
  @RequirePermission(SHELF)
  @ApiOkResponse({ type: [FacilityPhotoDto] })
  async myRatedVideos(@CurrentUser() ctx: AuthContext): Promise<FacilityPhotoDto[]> {
    return (await this.facility.myRatedShelf(ctx)).map(toPhotoDto);
  }

  /** Every criterion, archived ones too. */
  @Get('handover/criteria')
  @Authenticated()
  @ApiOkResponse({ type: [FacilityCriterionDto] })
  criteria(@CurrentUser() ctx: AuthContext): Promise<FacilityCriterionDto[]> {
    requireAny(ctx, RECORD, SETTINGS);
    return this.handover.criteria(true);
  }

  @Post('handover/criteria')
  @RequirePermission(SETTINGS)
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityCriterionDto })
  createCriterion(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityCriterionRequestDto,
  ): Promise<FacilityCriterionDto> {
    return this.handover.saveCriterion(ctx, null, dto);
  }

  @Put('handover/criteria/:id')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacilityCriterionDto })
  updateCriterion(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityCriterionRequestDto,
  ): Promise<FacilityCriterionDto> {
    return this.handover.saveCriterion(ctx, id, dto);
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

  /** A cleaning task: the settings' keeper or the floor organiser (owner 2026-12-02). */
  @Post('tasks')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: FacilityTaskDto })
  createTask(
    @CurrentUser() ctx: AuthContext,
    @Body() dto: FacilityTaskRequestDto,
  ): Promise<FacilityTaskDto> {
    requireAny(ctx, RECORD, SETTINGS);
    return this.facility.saveTask(ctx, null, dto);
  }

  @Put('tasks/:id')
  @Authenticated()
  @HttpCode(200)
  @ApiOkResponse({ type: FacilityTaskDto })
  updateTask(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FacilityTaskRequestDto,
  ): Promise<FacilityTaskDto> {
    requireAny(ctx, RECORD, SETTINGS);
    return this.facility.saveTask(ctx, id, dto);
  }
}
