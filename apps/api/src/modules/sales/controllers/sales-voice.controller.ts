import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type AuthContext, CurrentUser, RequirePermission } from '../../identity';
import {
  SalesSpeakAnswerDto,
  SalesSpeakRequestDto,
  SalesVoiceAnswerDto,
  SalesVoiceRequestDto,
} from '../dto/sales-voice.dto';
import { VoicePickFlowService } from '../services/voice-pick-flow.service';

/**
 * Voice picking (ADR-0380, a trial): the staff app sends a spoken command with what its screen
 * shows and applies the answer to its own counts; nothing is written here.
 */
@ApiTags('sales')
@Controller('sales-voice')
export class SalesVoiceController {
  constructor(private readonly voice: VoicePickFlowService) {}

  @Post('understand')
  @HttpCode(200)
  @RequirePermission('sales.orders.pick')
  @ApiOkResponse({ type: SalesVoiceAnswerDto })
  understand(
    @CurrentUser() ctx: AuthContext,
    @Body() body: SalesVoiceRequestDto,
  ): Promise<SalesVoiceAnswerDto> {
    return this.voice.understand(ctx, {
      audio: new Uint8Array(Buffer.from(body.audio, 'base64')),
      mimeType: body.mimeType,
      mode: body.mode,
      orders: body.orders ?? [],
      lines: (body.lines ?? []).map((line) => ({ ...line, counted: line.counted ?? null })),
      currentLineId: body.currentLineId ?? null,
      awaitingConfirm: body.awaitingConfirm ?? false,
      speak: body.speak ?? false,
    });
  }

  @Post('speak')
  @HttpCode(200)
  @RequirePermission('sales.orders.pick')
  @ApiOkResponse({ type: SalesSpeakAnswerDto })
  async speak(@Body() body: SalesSpeakRequestDto): Promise<SalesSpeakAnswerDto> {
    return { audio: await this.voice.speak(body.text) };
  }
}
