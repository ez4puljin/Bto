import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { PageQueryDto, queryBoolean, queryInteger } from '../../../common/pagination/page';
import { FACEBOOK_TEXT_MAX } from '../facebook-webhook';
import { FACEBOOK_AI_MODES, type FacebookAiMode } from '../schema';
import { COMMENT_MAX } from '../services/facebook-page-posts-flow.service';
import { CAPTION_MAX } from '../services/facebook-post-flow.service';

const DATE = { type: String, format: 'date-time' } as const;
const NULL_DATE = { ...DATE, nullable: true } as const;
const NULL_TEXT = { type: String, nullable: true } as const;
const WINDOWS = ['OPEN', 'HUMAN_AGENT', 'CLOSED'] as const;

/** A saved secret's mask (owner 2026-12-02): its first characters, then ****; the whole value never. */
const SECRET_MASK_PROPERTY = {
  description: 'The first characters of the saved value, then ****; null when none is saved',
  type: String,
  nullable: true,
} as const;

@ApiSchema({ name: 'FacebookSettings' })
export class FacebookSettingsDto {
  @ApiProperty({ description: 'The webhook path under the public host, for Meta’s dashboard' })
  webhookPath: string;
  @ApiProperty({ description: 'The verify token to type into Meta’s dashboard' })
  verifyToken: string;
  @ApiProperty(NULL_TEXT) pageId: string | null;
  @ApiProperty(NULL_TEXT) pageName: string | null;
  @ApiProperty({ ...NULL_TEXT, description: 'The company’s public Facebook group' })
  groupUrl: string | null;
  @ApiProperty({ enum: FACEBOOK_AI_MODES, description: 'DRAFT: the model drafts; AUTO: it sends' })
  aiMode: FacebookAiMode;
  @ApiProperty() hasPageToken: boolean;
  @ApiProperty() hasAppSecret: boolean;
  @ApiProperty(SECRET_MASK_PROPERTY) pageTokenMask: string | null;
  @ApiProperty(SECRET_MASK_PROPERTY) appSecretMask: string | null;
  @ApiProperty({ description: 'A saved value ERKHET_KEY_SECRET no longer opens' })
  unreadable: boolean;
  @ApiProperty({ description: 'ERKHET_KEY_SECRET is set, so secrets can be saved' })
  secretReady: boolean;
  @ApiProperty() connected: boolean;
  @ApiProperty(NULL_DATE) lastEventAt: Date | null;
  @ApiProperty(NULL_DATE) lastBadSignatureAt: Date | null;
  @ApiProperty(NULL_DATE) updatedAt: Date | null;
  @ApiProperty(NULL_TEXT) updatedBy: string | null;
}

@ApiSchema({ name: 'FacebookSettingsUpdateRequest' })
export class UpdateFacebookSettingsDto {
  @ApiPropertyOptional({
    ...NULL_TEXT,
    writeOnly: true,
    description: 'A Page access token; null disconnects the Page. Never returned',
  })
  @IsOptional()
  @IsString()
  @Length(20, 1000)
  pageToken?: string | null;

  @ApiPropertyOptional({
    ...NULL_TEXT,
    writeOnly: true,
    description: 'The app secret; null removes it. Never returned',
  })
  @IsOptional()
  @IsString()
  @Length(16, 200)
  appSecret?: string | null;

  @ApiPropertyOptional({
    ...NULL_TEXT,
    description:
      'The company’s public group (https://www.facebook.com/groups/…); null or empty removes it',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  groupUrl?: string | null;

  @ApiPropertyOptional({ enum: FACEBOOK_AI_MODES })
  @IsOptional()
  @IsIn(FACEBOOK_AI_MODES)
  aiMode?: FacebookAiMode;
}

@ApiSchema({ name: 'FacebookConversation' })
export class FacebookConversationDto {
  @ApiProperty() id: number;
  @ApiProperty() psid: string;
  @ApiProperty(NULL_TEXT) name: string | null;
  @ApiProperty(DATE) lastMessageAt: Date;
  @ApiProperty(NULL_TEXT) lastMessageText: string | null;
  @ApiProperty(NULL_DATE) lastIncomingAt: Date | null;
  @ApiProperty() unread: number;
  @ApiProperty({
    enum: WINDOWS,
    description: 'OPEN: 24 h after their message; HUMAN_AGENT: up to 7 days; CLOSED: no reply',
  })
  window: (typeof WINDOWS)[number];
}

@ApiSchema({ name: 'FacebookConversationPage' })
export class FacebookConversationPageDto {
  @ApiProperty({ type: [FacebookConversationDto] }) data: FacebookConversationDto[];
  @ApiProperty(NULL_TEXT) nextCursor: string | null;
}

export class FacebookConversationsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Only conversations with unread messages' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  unread?: boolean;
}

@ApiSchema({ name: 'FacebookAttachment' })
export class FacebookAttachmentDto {
  @ApiProperty({ example: 'image' }) type: string;
  @ApiProperty(NULL_TEXT) url: string | null;
  @ApiPropertyOptional({ ...NULL_TEXT, description: 'The name of a file sent from Bto' })
  name?: string | null;
}

@ApiSchema({ name: 'FacebookSendFileRequest' })
export class FacebookSendFileDto {
  @ApiProperty({ description: 'An uploaded file of kind facebook.attachment' })
  @IsInt()
  @Min(1)
  fileId: number;

  @ApiProperty({ description: 'The file’s name as the person will see it' })
  @IsString()
  @Length(1, 200)
  name: string;
}

@ApiSchema({ name: 'FacebookDraft' })
export class FacebookDraftDto {
  @ApiProperty({ description: 'A reply drafted by the model, for a person to check and send' })
  text: string;
}

@ApiSchema({ name: 'FacebookMessage' })
export class FacebookMessageDto {
  @ApiProperty() id: number;
  @ApiProperty({ enum: ['IN', 'OUT'] }) direction: 'IN' | 'OUT';
  @ApiProperty(NULL_TEXT) body: string | null;
  @ApiProperty({ type: [FacebookAttachmentDto] }) attachments: FacebookAttachmentDto[];
  @ApiProperty(NULL_TEXT) sentByName: string | null;
  @ApiProperty({ description: 'Written in Bto (false: the person, or Facebook’s own inbox)' })
  sentInBto: boolean;
  @ApiProperty({ description: 'Sent by the model on its own (the AUTO mode)' }) byAi: boolean;
  @ApiProperty(DATE) sentAt: Date;
}

@ApiSchema({ name: 'FacebookMessagePage' })
export class FacebookMessagePageDto {
  @ApiProperty({ type: [FacebookMessageDto] }) data: FacebookMessageDto[];
  @ApiProperty() hasOlder: boolean;
}

export class FacebookMessagesQueryDto {
  @ApiPropertyOptional({ description: 'Messages older than this id' })
  @IsOptional()
  @Transform(queryInteger)
  @IsInt()
  @Min(1)
  before?: number;
}

@ApiSchema({ name: 'FacebookReplyRequest' })
export class FacebookReplyDto {
  @ApiProperty({ maxLength: FACEBOOK_TEXT_MAX })
  @IsString()
  @Length(1, FACEBOOK_TEXT_MAX)
  text: string;
}

@ApiSchema({ name: 'FacebookUnread' })
export class FacebookUnreadDto {
  @ApiProperty({ description: 'Conversations with unread messages' }) conversations: number;
}

@ApiSchema({ name: 'FacebookPostRequest' })
export class FacebookPostRequestDto {
  @ApiProperty({ description: 'The kept marketing picture' })
  @IsInt()
  @Min(1)
  imageId: number;

  @ApiPropertyOptional({ ...NULL_TEXT, maxLength: CAPTION_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(CAPTION_MAX)
  caption?: string | null;
}

@ApiSchema({ name: 'FacebookPost' })
export class FacebookPostDto {
  @ApiProperty() id: number;
  @ApiProperty() marketingImageId: number;
  @ApiProperty({ enum: ['PUBLISHED', 'FAILED'] }) status: 'PUBLISHED' | 'FAILED';
  @ApiProperty(NULL_TEXT) facebookPostId: string | null;
  @ApiProperty(NULL_TEXT) url: string | null;
  @ApiProperty(NULL_TEXT) failure: string | null;
  @ApiProperty(DATE) createdAt: Date;
}

@ApiSchema({ name: 'FacebookCaptionRequest' })
export class FacebookCaptionRequestDto {
  @ApiProperty({ description: 'The kept marketing picture' })
  @IsInt()
  @Min(1)
  imageId: number;

  @ApiPropertyOptional({ ...NULL_TEXT, maxLength: 1000, description: 'What the post should say' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

@ApiSchema({ name: 'FacebookCaption' })
export class FacebookCaptionDto {
  @ApiProperty() caption: string;
}

export class FacebookPagePostsQueryDto {
  @ApiPropertyOptional({ description: 'Meta’s cursor of the next page' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  after?: string;
}

@ApiSchema({ name: 'FacebookPagePost' })
export class FacebookPagePostDto {
  @ApiProperty() id: string;
  @ApiProperty(NULL_TEXT) message: string | null;
  @ApiProperty() createdTime: string;
  @ApiProperty(NULL_TEXT) permalinkUrl: string | null;
  @ApiProperty(NULL_TEXT) picture: string | null;
  @ApiProperty() reactions: number;
  @ApiProperty() comments: number;
  @ApiProperty() shares: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'People who saw it; null when Meta will not say',
  })
  viewers: number | null;
}

@ApiSchema({ name: 'FacebookPagePostPage' })
export class FacebookPagePostPageDto {
  @ApiProperty({ type: [FacebookPagePostDto] }) data: FacebookPagePostDto[];
  @ApiProperty(NULL_TEXT) nextCursor: string | null;
  @ApiProperty({ ...NULL_TEXT, description: 'The company’s public group, to share a post into' })
  groupUrl: string | null;
}

@ApiSchema({ name: 'FacebookComment' })
export class FacebookCommentDto {
  @ApiProperty() id: string;
  @ApiProperty() message: string;
  @ApiProperty(NULL_TEXT) fromName: string | null;
  @ApiProperty({ description: 'Written by the Page itself' }) fromPage: boolean;
  @ApiProperty() createdTime: string;
  @ApiProperty({ type: () => [FacebookCommentDto] }) replies: FacebookCommentDto[];
}

@ApiSchema({ name: 'FacebookCommentRequest' })
export class FacebookCommentRequestDto {
  @ApiProperty({ maxLength: COMMENT_MAX })
  @IsString()
  @Length(1, COMMENT_MAX)
  message: string;

  @ApiPropertyOptional({
    ...NULL_TEXT,
    description: 'The comment answered; null comments on the post',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d+(_\d+)?$/)
  parentId?: string | null;
}

@ApiSchema({ name: 'FacebookCommentCreated' })
export class FacebookCommentCreatedDto {
  @ApiProperty() id: string;
}
