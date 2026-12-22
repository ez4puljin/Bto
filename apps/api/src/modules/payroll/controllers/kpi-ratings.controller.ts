import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  type AuthContext,
  Authenticated,
  CurrentUser,
  Idempotent,
  RequirePermission,
} from '../../identity';
import {
  PayrollKpiSettingsDto,
  PayrollRatingDto,
  PayrollRatingEntryDto,
  PayrollRatingPhotoDto,
  PayrollRatingPhotoRequestDto,
  PayrollRatingsMonthDto,
  PayrollRatingsQueryDto,
  PayrollRatingsRequestDto,
  PayrollRatingsStatusDto,
} from '../dto/kpi-ratings.dto';
import { PAYROLL_MANAGE, PAYROLL_VIEW } from '../payroll.rights';
import {
  type KpiRatingEntry,
  type KpiRatingPhotoView,
  type KpiRatingsMonth,
  type KpiRatingView,
  PayrollKpiRatingsService,
} from '../services/payroll-kpi-ratings.service';
import { PayrollSettingsService } from '../services/payroll-settings.service';

const toPhoto = (photo: KpiRatingPhotoView): PayrollRatingPhotoDto => ({
  id: photo.id,
  url: photo.url,
  takenAt: photo.takenAt.toISOString(),
});
const toRating = (rating: KpiRatingView): PayrollRatingDto => ({
  ...rating,
  ratedAt: rating.ratedAt.toISOString(),
  photos: rating.photos.map(toPhoto),
  history: rating.history.map((change) => ({ ...change, at: change.at.toISOString() })),
});
const toEntry = (entry: KpiRatingEntry): PayrollRatingEntryDto => ({
  ...entry,
  rating: entry.rating ? toRating(entry.rating) : null,
});
const toMonth = (month: KpiRatingsMonth): PayrollRatingsMonthDto => ({
  ...month,
  entries: month.entries.map(toEntry),
});

/**
 * «KPI-ийн үнэлгээ» (ADR-0385). An evaluator is whoever a position's KPI item or the employee's card
 * names, so the evaluator's routes ask only for a sign-in and the service checks the name; no route
 * here shows an amount.
 */
@ApiTags('payroll')
@Controller('payroll')
export class KpiRatingsController {
  constructor(
    private readonly ratings: PayrollKpiRatingsService,
    private readonly settings: PayrollSettingsService,
  ) {}

  @Get('ratings/status')
  @Authenticated()
  @ApiOkResponse({ type: PayrollRatingsStatusDto })
  status(@CurrentUser() ctx: AuthContext): Promise<PayrollRatingsStatusDto> {
    return this.ratings.status(ctx);
  }

  @Get('ratings/mine')
  @Authenticated()
  @ApiOkResponse({ type: PayrollRatingsMonthDto })
  async mine(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PayrollRatingsQueryDto,
  ): Promise<PayrollRatingsMonthDto> {
    return toMonth(await this.ratings.mine(ctx, query.month));
  }

  /** Everyone's ratings: `hr.payroll.view`, `score` or `manage`, checked in the service. */
  @Get('ratings')
  @Authenticated()
  @ApiOkResponse({ type: PayrollRatingsMonthDto })
  async all(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PayrollRatingsQueryDto,
  ): Promise<PayrollRatingsMonthDto> {
    return toMonth(await this.ratings.all(ctx, query.month));
  }

  @Put('ratings')
  @Authenticated()
  @ApiOkResponse({ type: [PayrollRatingDto] })
  async save(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PayrollRatingsRequestDto,
  ): Promise<PayrollRatingDto[]> {
    return (await this.ratings.save(ctx, body.ratings)).map(toRating);
  }

  @Post('ratings/photos')
  @Authenticated()
  @Idempotent()
  @ApiCreatedResponse({ type: PayrollRatingPhotoDto })
  async addPhoto(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PayrollRatingPhotoRequestDto,
  ): Promise<PayrollRatingPhotoDto> {
    return toPhoto(await this.ratings.addPhoto(ctx, body.fileId));
  }

  /** The caller's own ratings, with the comments and photos their evaluators left. */
  @Get('me/ratings')
  @Authenticated()
  @ApiOkResponse({ type: [PayrollRatingEntryDto] })
  async received(
    @CurrentUser() ctx: AuthContext,
    @Query() query: PayrollRatingsQueryDto,
  ): Promise<PayrollRatingEntryDto[]> {
    return (await this.ratings.received(ctx, query.month)).map(toEntry);
  }

  @Get('kpi-settings')
  @RequirePermission(PAYROLL_VIEW)
  @ApiOkResponse({ type: PayrollKpiSettingsDto })
  async kpiSettings(): Promise<PayrollKpiSettingsDto> {
    return { kpiFrom: await this.settings.kpiFrom() };
  }

  @Put('kpi-settings')
  @RequirePermission(PAYROLL_MANAGE)
  @ApiOkResponse({ type: PayrollKpiSettingsDto })
  async saveKpiSettings(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PayrollKpiSettingsDto,
  ): Promise<PayrollKpiSettingsDto> {
    return { kpiFrom: await this.settings.saveKpiFrom(ctx, body.kpiFrom) };
  }
}
