import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  VOICE_INTENTS,
  VOICE_RESULTS,
  type VoiceIntent,
  type VoiceRecogniser,
  type VoiceResult,
} from '../services/voice-pick-flow.service';

// Voice picking (ADR-0380): one spoken command over what the picker's phone shows.

/** About 25 s of the app's 32 kbit/s clip as base64; the JSON body limit is 1 MB. */
const AUDIO_MAX = 700_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MIME = /^audio\/[a-z0-9.+-]{1,30}(;[ a-z0-9=.,+-]{0,40})?$/;
const QTY = /^\d{1,11}(\.\d{1,6})?$/;

@ApiSchema({ name: 'SalesVoiceOrderOption' })
export class SalesVoiceOrderOptionDto {
  @ApiProperty({ description: 'The phone\'s key of the part, e.g. "123:4"' })
  @IsString()
  @Length(1, 40)
  key: string;

  @ApiProperty({ description: 'Number and customer as the list shows them' })
  @IsString()
  @Length(1, 200)
  label: string;
}

@ApiSchema({ name: 'SalesVoiceLineUnit' })
export class SalesVoiceLineUnitDto {
  @ApiProperty({ description: '0 = the base unit' }) @IsInt() @Min(0) id: number;
  @ApiProperty() @IsString() @Length(1, 40) name: string;
  @ApiProperty({ description: 'Base units in one' }) @IsString() @Matches(QTY) factor: string;
}

@ApiSchema({ name: 'SalesVoiceLineOption' })
export class SalesVoiceLineOptionDto {
  @ApiProperty() @IsInt() @Min(1) id: number;
  @ApiProperty() @IsString() @Length(1, 250) name: string;
  @ApiProperty({ description: 'What was ordered, as text' })
  @IsString()
  @Length(1, 80)
  ordered: string;

  @ApiProperty({ type: [SalesVoiceLineUnitDto] })
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => SalesVoiceLineUnitDto)
  units: SalesVoiceLineUnitDto[];

  @ApiProperty({ type: String, nullable: true, description: 'The count so far in base units' })
  @IsOptional()
  @IsString()
  @Matches(QTY)
  counted: string | null;
}

@ApiSchema({ name: 'SalesVoiceRequest' })
export class SalesVoiceRequestDto {
  @ApiProperty({ description: 'The recorded clip, base64' })
  @IsString()
  @Length(16, AUDIO_MAX)
  @Matches(BASE64)
  audio: string;

  @ApiProperty({ example: 'audio/mp4' }) @IsString() @Matches(MIME) mimeType: string;

  @ApiProperty({ enum: ['ORDERS', 'LINES'] }) @IsIn(['ORDERS', 'LINES']) mode: 'ORDERS' | 'LINES';

  @ApiPropertyOptional({ type: [SalesVoiceOrderOptionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SalesVoiceOrderOptionDto)
  orders?: SalesVoiceOrderOptionDto[];

  @ApiPropertyOptional({ type: [SalesVoiceLineOptionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => SalesVoiceLineOptionDto)
  lines?: SalesVoiceLineOptionDto[];

  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  currentLineId?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() awaitingConfirm?: boolean;

  @ApiPropertyOptional({ description: 'Speak the reply back (an MP3 in `audio`)' })
  @IsOptional()
  @IsBoolean()
  speak?: boolean;
}

@ApiSchema({ name: 'SalesVoiceCount' })
export class SalesVoiceCountDto {
  @ApiProperty() lineId: number;
  @ApiProperty({ enum: VOICE_RESULTS }) result: VoiceResult;
  @ApiProperty({ type: String, nullable: true }) qty: string | null;
  @ApiProperty({ type: Number, nullable: true }) unitId: number | null;
}

@ApiSchema({ name: 'SalesVoiceAnswer' })
export class SalesVoiceAnswerDto {
  @ApiProperty({ description: 'What the recogniser heard' }) heard: string;
  @ApiProperty({ enum: VOICE_INTENTS }) intent: VoiceIntent;
  @ApiProperty({ type: String, nullable: true }) orderKey: string | null;
  @ApiProperty({ type: [SalesVoiceCountDto] }) counts: SalesVoiceCountDto[];
  @ApiProperty({ description: 'The short reply, in Mongolian' }) say: string;
  @ApiProperty({ type: String, nullable: true, description: 'The reply spoken, MP3 base64' })
  audio: string | null;
  @ApiProperty({ enum: ['CHIMEGE', 'ELEVENLABS', 'OPENAI'], nullable: true })
  recogniser: VoiceRecogniser | null;
}

@ApiSchema({ name: 'SalesSpeakRequest' })
export class SalesSpeakRequestDto {
  @ApiProperty() @IsString() @Length(1, 300) text: string;
}

@ApiSchema({ name: 'SalesSpeakAnswer' })
export class SalesSpeakAnswerDto {
  @ApiProperty({ type: String, nullable: true, description: 'MP3 base64; null without a voice' })
  audio: string | null;
}
