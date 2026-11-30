import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiAcceptedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  AdImageDto,
  AdImageStartedDto,
  ImageCheckDto,
  ImageSettingsDto,
  MarketingSkillDto,
  MarketingStatusDto,
  StartAdImageDto,
  TestImageSettingsDto,
  UpdateImageSettingsDto,
} from '../dto/marketing.dto';
import { AdImageFlowService } from '../services/ad-image-flow.service';
import { ImageSettingsFlowService } from '../services/image-settings-flow.service';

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
}
