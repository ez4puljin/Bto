import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  AdImageDto,
  AdImageStartedDto,
  GalleryPageDto,
  GalleryPictureQueryDto,
  GalleryQueryDto,
  ImageCheckDto,
  ImageSettingsDto,
  MarketingSkillDto,
  MarketingStatusDto,
  MarketingUsageDto,
  ProductFactsDto,
  StartAdImageDto,
  TestImageSettingsDto,
  UpdateImageSettingsDto,
} from '../dto/marketing.dto';
import { AdImageFlowService } from '../services/ad-image-flow.service';
import { ImageSettingsFlowService } from '../services/image-settings-flow.service';
import { MarketingGalleryService } from '../services/marketing-gallery.service';
import { ProductFactsService } from '../services/product-facts.service';
import {
  MarketingUsageService,
  USAGE_PERIODS,
  type UsagePeriod,
} from '../services/marketing-usage.service';

const CREATE = 'marketing.images.create';
/** The key, like the AI's, is the AI settings' holder's (ADR-0162). */
const MANAGE = 'ai.settings.manage';

/**
 * «Маркетингийн зураг» (ADR-0261): the skills, a picture made from one and the image service's
 * settings. No response ever carries the key.
 */
@ApiTags('marketing')
@Controller('marketing')
export class MarketingController {
  constructor(
    private readonly images: AdImageFlowService,
    private readonly settings: ImageSettingsFlowService,
    private readonly usageService: MarketingUsageService,
    private readonly gallery: MarketingGalleryService,
    private readonly productFacts: ProductFactsService,
  ) {}

  @Get('skills')
  @RequirePermission(CREATE)
  @ApiOkResponse({ type: [MarketingSkillDto] })
  skills(): MarketingSkillDto[] {
    return this.images.list().map(({ id, title, description, shape, fields }) => ({
      id,
      title,
      description,
      shape,
      fields,
    }));
  }

  @Get('status')
  @RequirePermission(CREATE)
  @ApiOkResponse({ type: MarketingStatusDto })
  status(): Promise<MarketingStatusDto> {
    return this.images.status();
  }

  /** What a skill's fields take from a product: its name, prices and discount (ADR-0265). */
  @Get('products/:id/facts')
  @RequirePermission(CREATE)
  @ApiOkResponse({ type: ProductFactsDto })
  facts(@Param('id', ParseIntPipe) id: number): Promise<ProductFactsDto> {
    return this.productFacts.facts(id);
  }

  /** Starts a picture and answers at once; GET images/:id tells when it is done. */
  @Post('images')
  @HttpCode(202)
  @RequirePermission(CREATE)
  @ApiAcceptedResponse({ type: AdImageStartedDto })
  start(
    @CurrentUser() ctx: AuthContext,
    @Body() body: StartAdImageDto,
  ): Promise<AdImageStartedDto> {
    return this.images.start(ctx, body);
  }

  @Get('images/:id')
  @RequirePermission(CREATE)
  @ApiOkResponse({ type: AdImageDto })
  image(@CurrentUser() ctx: AuthContext, @Param('id') id: string): AdImageDto {
    return this.images.get(ctx, id);
  }

  /** «Хадгалсан зургууд» (ADR-0264): the company's kept pictures, newest first. */
  @Get('gallery')
  @RequirePermission(CREATE)
  @ApiOkResponse({ type: GalleryPageDto })
  galleryPage(
    @CurrentUser() ctx: AuthContext,
    @Query() query: GalleryQueryDto,
  ): Promise<GalleryPageDto> {
    return this.gallery.list(ctx, query);
  }

  @Get('gallery/:id/picture')
  @RequirePermission(CREATE)
  @ApiProduces('image/png', 'image/jpeg')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async galleryPicture(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: GalleryPictureQueryDto,
  ): Promise<StreamableFile> {
    const picture = await this.gallery.picture(id, query.thumb === true);
    return new StreamableFile(picture.body, {
      type: picture.contentType,
      length: picture.size,
      disposition: `inline; filename="bto-${id}.${query.thumb === true ? 'jpg' : 'png'}"`,
    });
  }

  @Delete('gallery/:id')
  @HttpCode(204)
  @RequirePermission(CREATE)
  @ApiNoContentResponse()
  removeFromGallery(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.gallery.remove(ctx, id);
  }

  @Get('settings')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: ImageSettingsDto })
  view(): Promise<ImageSettingsDto> {
    return this.settings.view();
  }

  @Patch('settings')
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: ImageSettingsDto })
  update(
    @CurrentUser() ctx: AuthContext,
    @Body() body: UpdateImageSettingsDto,
  ): Promise<ImageSettingsDto> {
    return this.settings.update(ctx, body);
  }

  /** A free request to the service: it makes no picture and saves nothing. */
  @Post('settings/test')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  @ApiOkResponse({ type: ImageCheckDto })
  test(@Body() body: TestImageSettingsDto): Promise<ImageCheckDto> {
    return this.settings.test(body.apiKey, body.model);
  }

  /** Who made how many pictures, with which skill, at what estimated cost (ADR-0262). */
  @Get('usage')
  @RequirePermission(MANAGE)
  @ApiQuery({ name: 'days', required: false, enum: [...USAGE_PERIODS] })
  @ApiOkResponse({ type: MarketingUsageDto })
  async usage(@Query('days') days?: string): Promise<MarketingUsageDto> {
    const period = (USAGE_PERIODS as readonly number[]).find((value) => String(value) === days);
    const usage = await this.usageService.usage((period ?? 30) as UsagePeriod);
    const titles = new Map(this.images.list().map((skill) => [skill.id, skill.title]));
    const title = (skillId: string) => titles.get(skillId) ?? null;
    return {
      ...usage,
      bySkill: usage.bySkill.map((row) => ({ ...row, title: title(row.skillId) })),
      recent: usage.recent.map((row) => ({ ...row, title: title(row.skillId) })),
    };
  }
}
