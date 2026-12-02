import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  FacebookConversationDto,
  FacebookConversationPageDto,
  FacebookConversationsQueryDto,
  FacebookMessageDto,
  FacebookMessagePageDto,
  FacebookMessagesQueryDto,
  FacebookPostDto,
  FacebookPostRequestDto,
  FacebookReplyDto,
  FacebookSettingsDto,
  FacebookUnreadDto,
  UpdateFacebookSettingsDto,
} from '../dto/facebook.dto';
import { FacebookInboxFlowService } from '../services/facebook-inbox-flow.service';
import { FacebookInboxService } from '../services/facebook-inbox.service';
import { FacebookPostFlowService } from '../services/facebook-post-flow.service';
import { FacebookSettingsFlowService } from '../services/facebook-settings-flow.service';

const SETTINGS = 'facebook.settings.manage';
const ANSWER = 'facebook.messages.answer';
const PUBLISH = 'facebook.posts.publish';

/**
 * The company's Facebook Page in Bto (ADR-0276): the connection, the Messenger conversations and
 * publishing a marketing picture. No response carries the Page token or the app secret.
 */
@ApiTags('facebook')
@Controller('facebook')
export class FacebookController {
  constructor(
    private readonly settings: FacebookSettingsFlowService,
    private readonly inbox: FacebookInboxService,
    private readonly flow: FacebookInboxFlowService,
    private readonly posts: FacebookPostFlowService,
  ) {}

  @Get('settings')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacebookSettingsDto })
  viewSettings(): Promise<FacebookSettingsDto> {
    return this.settings.view();
  }

  /** A new token is checked with Meta and the Page subscribed before anything is saved. */
  @Patch('settings')
  @RequirePermission(SETTINGS)
  @ApiOkResponse({ type: FacebookSettingsDto })
  updateSettings(
    @CurrentUser() ctx: AuthContext,
    @Body() body: UpdateFacebookSettingsDto,
  ): Promise<FacebookSettingsDto> {
    return this.settings.update(ctx, body);
  }

  @Get('conversations')
  @RequirePermission(ANSWER)
  @ApiOkResponse({ type: FacebookConversationPageDto })
  conversations(
    @Query() query: FacebookConversationsQueryDto,
  ): Promise<FacebookConversationPageDto> {
    return this.inbox.list({ cursor: query.cursor, limit: query.limit, unreadOnly: query.unread });
  }

  @Get('unread')
  @RequirePermission(ANSWER)
  @ApiOkResponse({ type: FacebookUnreadDto })
  async unread(): Promise<FacebookUnreadDto> {
    return { conversations: await this.inbox.unreadCount() };
  }

  @Get('conversations/:id')
  @RequirePermission(ANSWER)
  @ApiOkResponse({ type: FacebookConversationDto })
  conversation(@Param('id', ParseIntPipe) id: number): Promise<FacebookConversationDto> {
    return this.inbox.one(id);
  }

  @Get('conversations/:id/messages')
  @RequirePermission(ANSWER)
  @ApiOkResponse({ type: FacebookMessagePageDto })
  messages(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: FacebookMessagesQueryDto,
  ): Promise<FacebookMessagePageDto> {
    return this.inbox.messages(id, query.before);
  }

  @Post('conversations/:id/read')
  @HttpCode(204)
  @RequirePermission(ANSWER)
  async read(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.inbox.markRead(id);
  }

  @Post('conversations/:id/messages')
  @RequirePermission(ANSWER)
  @Idempotent()
  @ApiCreatedResponse({ type: FacebookMessageDto })
  reply(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: FacebookReplyDto,
  ): Promise<FacebookMessageDto> {
    return this.flow.reply(ctx, id, body.text);
  }

  @Post('posts')
  @RequirePermission(PUBLISH)
  @Idempotent()
  @ApiCreatedResponse({ type: FacebookPostDto })
  publish(
    @CurrentUser() ctx: AuthContext,
    @Body() body: FacebookPostRequestDto,
  ): Promise<FacebookPostDto> {
    return this.posts.publish(ctx, body.imageId, body.caption ?? null);
  }

  @Get('posts/image/:imageId')
  @RequirePermission(PUBLISH)
  @ApiOkResponse({ type: [FacebookPostDto] })
  postsOfImage(@Param('imageId', ParseIntPipe) imageId: number): Promise<FacebookPostDto[]> {
    return this.posts.ofImage(imageId);
  }
}
