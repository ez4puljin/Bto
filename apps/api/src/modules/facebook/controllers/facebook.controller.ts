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
  StreamableFile,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger';
import { notFound } from '../../../common/errors/app-error';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  FacebookCaptionDto,
  FacebookCaptionRequestDto,
  FacebookCommentCreatedDto,
  FacebookCommentDto,
  FacebookCommentRequestDto,
  FacebookConversationDto,
  FacebookDraftDto,
  FacebookSendFileDto,
  FacebookConversationPageDto,
  FacebookConversationsQueryDto,
  FacebookMessageDto,
  FacebookMessagePageDto,
  FacebookMessagesQueryDto,
  FacebookPagePostPageDto,
  FacebookPagePostsQueryDto,
  FacebookPostDto,
  FacebookPostRequestDto,
  FacebookReplyDto,
  FacebookSettingsDto,
  FacebookUnreadDto,
  UpdateFacebookSettingsDto,
} from '../dto/facebook.dto';
import { FacebookInboxFlowService } from '../services/facebook-inbox-flow.service';
import { FacebookInboxService } from '../services/facebook-inbox.service';
import { FacebookPagePostsFlowService } from '../services/facebook-page-posts-flow.service';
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
    private readonly pagePosts: FacebookPagePostsFlowService,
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
    return this.flow.list({ cursor: query.cursor, limit: query.limit, unreadOnly: query.unread });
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

  @Get('conversations/:id/picture')
  @RequirePermission(ANSWER)
  @ApiProduces('image/jpeg', 'image/png', 'image/webp', 'image/gif')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async picture(@Param('id', ParseIntPipe) id: number): Promise<StreamableFile> {
    const picture = await this.flow.picture(id);
    if (!picture) throw notFound('facebook profile picture', id);
    return new StreamableFile(picture.bytes, {
      type: picture.contentType,
      length: picture.bytes.length,
      disposition: 'inline',
    });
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

  @Post('conversations/:id/files')
  @RequirePermission(ANSWER)
  @Idempotent()
  @ApiCreatedResponse({ type: FacebookMessageDto })
  sendFile(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: FacebookSendFileDto,
  ): Promise<FacebookMessageDto> {
    return this.flow.sendFile(ctx, id, body.fileId, body.name);
  }

  /** The model drafts a reply; nothing is sent. */
  @Post('conversations/:id/draft')
  @HttpCode(200)
  @RequirePermission(ANSWER)
  @ApiOkResponse({ type: FacebookDraftDto })
  async draft(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<FacebookDraftDto> {
    return { text: await this.flow.draft(ctx, id) };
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

  /** A post's text drafted by the model from the picture (ADR-0276); the person edits it. */
  @Post('posts/caption')
  @HttpCode(200)
  @RequirePermission(PUBLISH)
  @ApiOkResponse({ type: FacebookCaptionDto })
  async caption(
    @CurrentUser() ctx: AuthContext,
    @Body() body: FacebookCaptionRequestDto,
  ): Promise<FacebookCaptionDto> {
    return { caption: await this.pagePosts.caption(ctx, body.imageId, body.note ?? null) };
  }

  /** The Page's latest posts with their counts, as Meta reports them now (ADR-0276). */
  @Get('page-posts')
  @RequirePermission(PUBLISH)
  @ApiOkResponse({ type: FacebookPagePostPageDto })
  pagePostList(@Query() query: FacebookPagePostsQueryDto): Promise<FacebookPagePostPageDto> {
    return this.pagePosts.list(query.after ?? null);
  }

  @Get('page-posts/:postId/comments')
  @RequirePermission(PUBLISH)
  @ApiOkResponse({ type: [FacebookCommentDto] })
  postComments(@Param('postId') postId: string): Promise<FacebookCommentDto[]> {
    return this.pagePosts.comments(postId);
  }

  @Post('page-posts/:postId/comments')
  @RequirePermission(PUBLISH)
  @Idempotent()
  @ApiCreatedResponse({ type: FacebookCommentCreatedDto })
  comment(
    @CurrentUser() ctx: AuthContext,
    @Param('postId') postId: string,
    @Body() body: FacebookCommentRequestDto,
  ): Promise<FacebookCommentCreatedDto> {
    return this.pagePosts.comment(ctx, postId, body.parentId ?? null, body.message);
  }
}
