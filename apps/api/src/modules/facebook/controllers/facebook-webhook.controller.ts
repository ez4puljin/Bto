import { Controller, Get, Headers, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../../common/auth/public.decorator';
import { FacebookInboxFlowService } from '../services/facebook-inbox-flow.service';

/**
 * Meta's calls (ADR-0276 #4): the only Bto address answered outside Mongolia, so it trusts nothing
 * but the app secret's signature. Not in the published contract: no Bto client calls it.
 */
@ApiExcludeController()
@Controller('facebook/webhook')
export class FacebookWebhookController {
  constructor(private readonly flow: FacebookInboxFlowService) {}

  @Get()
  @Public()
  async verify(
    @Query('hub.mode') mode: unknown,
    @Query('hub.verify_token') token: unknown,
    @Query('hub.challenge') challenge: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const answer = await this.flow.verify(mode, token, challenge);
    if (answer === null) {
      response.status(403).type('text/plain').send('forbidden');
      return;
    }
    response.status(200).type('text/plain').send(answer);
  }

  /** Answers 200 once the messages are kept; a wrong signature gets 403 and nothing is kept. */
  @Post()
  @Public()
  @HttpCode(200)
  async receive(
    @Req() request: Request,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    // The raw parser of http-app.ts left the bytes as Meta sent them.
    const raw: unknown = request.body;
    const outcome = await this.flow.receive(Buffer.isBuffer(raw) ? raw : undefined, signature);
    response
      .status(outcome === 'BAD_SIGNATURE' ? 403 : 200)
      .type('text/plain')
      .send('ok');
  }
}
