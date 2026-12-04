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
import { PageQueryDto } from '../../../common/pagination/page';
import { type AuthContext, CurrentUser, Idempotent, RequirePermission } from '../../identity';
import {
  PhoneAliasCreateRequestDto,
  PhoneAliasDecideRequestDto,
  PhoneAliasDto,
  PhoneAliasPageDto,
  PhoneAliasQueryDto,
  PhoneCallbackCloseRequestDto,
  PhoneCallbackDto,
  PhoneCallbackPageDto,
  PhoneCallbackQueryDto,
  PhoneCallDetailDto,
  PhoneCallDto,
  PhoneCallPageDto,
  PhoneCallQueryDto,
  PhoneLineCreatedDto,
  PhoneLineCreateRequestDto,
  PhoneLineDto,
  PhoneLessonCreateRequestDto,
  PhoneLessonDto,
  PhoneLessonUpdateRequestDto,
  PhoneLineUpdateRequestDto,
  PhoneNoHitSearchPageDto,
} from '../dto/phone-agent.dto';
import {
  type PhoneCallbackView,
  PhoneCallsService,
  type PhoneCallView,
} from '../services/phone-calls.service';
import {
  type PhoneAliasView,
  PhoneLearningService,
  type PhoneLessonView,
} from '../services/phone-learning.service';
import { type PhoneLine, PhoneLinesService, staffAnswer } from '../services/phone-lines.service';

const LINES = 'phone.lines.manage';
const CALLS = 'phone.calls.read';

const lineDto = (
  line: PhoneLine,
  guests: ReadonlyMap<number, { name: string; code: string }>,
): PhoneLineDto => ({
  id: line.id,
  name: line.name,
  active: line.active,
  schedule: {
    week: Object.fromEntries(
      Object.entries(line.schedule.week).map(([day, intervals]) => [
        day,
        intervals.map(([from, to]): [string, string] => [from, to]),
      ]),
    ),
    exceptions: line.schedule.exceptions.map((entry) => ({
      date: entry.date,
      intervals: entry.intervals.map(([from, to]): [string, string] => [from, to]),
    })),
  },
  greeting: line.greeting,
  guestCustomerId: line.guestCustomerId,
  guestCustomerName:
    line.guestCustomerId === null ? null : (guests.get(line.guestCustomerId)?.name ?? null),
  guestCustomerCode:
    line.guestCustomerId === null ? null : (guests.get(line.guestCustomerId)?.code ?? null),
  lastSeenAt: line.lastSeenAt?.toISOString() ?? null,
  online: line.online,
  workingHours: staffAnswer(line, new Date()),
  createdAt: line.createdAt.toISOString(),
  updatedAt: line.updatedAt.toISOString(),
});

const callDto = (call: PhoneCallView): PhoneCallDto => ({
  id: call.id,
  lineId: call.lineId,
  lineName: call.lineName,
  callerPhone: call.callerPhone,
  callerRaw: call.callerRaw,
  customerId: call.customerId,
  customerName: call.customerName,
  answered: call.answered,
  declineReason: call.declineReason,
  startedAt: call.startedAt.toISOString(),
  endedAt: call.endedAt?.toISOString() ?? null,
  endReason: call.endReason,
  durationS: call.durationS,
  outcome: call.outcome,
  salesOrderId: call.salesOrderId,
  orderNumber: call.orderNumber,
  costEstimate: call.costEstimate,
  reconciled: call.reconciled,
});

const aliasDto = (alias: PhoneAliasView): PhoneAliasDto => ({
  ...alias,
  createdAt: alias.createdAt.toISOString(),
  decidedAt: alias.decidedAt?.toISOString() ?? null,
});

const lessonDto = (lesson: PhoneLessonView): PhoneLessonDto => ({
  ...lesson,
  createdAt: lesson.createdAt.toISOString(),
  updatedAt: lesson.updatedAt.toISOString(),
});

const callbackDto = (callback: PhoneCallbackView): PhoneCallbackDto => ({
  ...callback,
  doneAt: callback.doneAt?.toISOString() ?? null,
  createdAt: callback.createdAt.toISOString(),
});

/** «Систем → Утасны AI шугам» (ADR-0232 #10): the lines, their hours, greeting and key. */
@ApiTags('phone-agent')
@Controller('phone-lines')
export class PhoneLinesController {
  constructor(private readonly lines: PhoneLinesService) {}

  @Get()
  @RequirePermission(LINES)
  @ApiOkResponse({ type: [PhoneLineDto] })
  async list(): Promise<PhoneLineDto[]> {
    const lines = await this.lines.list();
    const guests = await this.lines.guests(lines);
    return lines.map((line) => lineDto(line, guests));
  }

  private async dto(line: PhoneLine): Promise<PhoneLineDto> {
    return lineDto(line, await this.lines.guests([line]));
  }

  /** A new line, switched off; its key comes back this once and is never stored in the replay. */
  @Post()
  @RequirePermission(LINES)
  @Idempotent({ storeWithout: ['key'] })
  @ApiCreatedResponse({ type: PhoneLineCreatedDto })
  async create(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PhoneLineCreateRequestDto,
  ): Promise<PhoneLineCreatedDto> {
    const { line, key } = await this.lines.create(ctx, {
      name: body.name,
      ...(body.schedule === undefined ? {} : { schedule: body.schedule }),
      greeting: body.greeting ?? null,
      guestCustomerId: body.guestCustomerId ?? null,
    });
    return { line: await this.dto(line), key };
  }

  /** The name, the working hours, the greeting, and on or off. */
  @Put(':id')
  @RequirePermission(LINES)
  @ApiOkResponse({ type: PhoneLineDto })
  async update(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PhoneLineUpdateRequestDto,
  ): Promise<PhoneLineDto> {
    return this.dto(
      await this.lines.update(ctx, id, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.active === undefined ? {} : { active: body.active }),
        ...(body.schedule === undefined ? {} : { schedule: body.schedule }),
        ...(body.greeting === undefined ? {} : { greeting: body.greeting }),
        ...(body.guestCustomerId === undefined ? {} : { guestCustomerId: body.guestCustomerId }),
      }),
    );
  }

  /** The station's new key (the old one stops at once); shown this once. */
  @Post(':id/key')
  @HttpCode(200)
  @RequirePermission(LINES)
  @Idempotent({ storeWithout: ['key'] })
  @ApiOkResponse({ type: PhoneLineCreatedDto })
  async rotateKey(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PhoneLineCreatedDto> {
    const { line, key } = await this.lines.rotateKey(ctx, id);
    return { line: await this.dto(line), key };
  }
}

/**
 * «Борлуулалт → Утасны дуудлага» (ADR-0232 #10): the calls with their transcripts, the callbacks
 * to work through and the searches that found nothing.
 */
@ApiTags('phone-agent')
@Controller()
export class PhoneCallsController {
  constructor(private readonly calls: PhoneCallsService) {}

  @Get('phone-calls')
  @RequirePermission(CALLS)
  @ApiOkResponse({ type: PhoneCallPageDto })
  async list(@Query() query: PhoneCallQueryDto): Promise<PhoneCallPageDto> {
    const page = await this.calls.page({
      ...(query.outcome ? { outcome: query.outcome } : {}),
      ...(query.answered === undefined ? {} : { answered: query.answered === 'true' }),
      ...(query.from === undefined ? {} : { from: query.from }),
      ...(query.to === undefined ? {} : { to: query.to }),
      ...(query.hasOrder === undefined ? {} : { hasOrder: query.hasOrder === 'true' }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return { data: page.data.map(callDto), nextCursor: page.nextCursor };
  }

  /** One call with its transcript in the order it was spoken. */
  @Get('phone-calls/:id')
  @RequirePermission(CALLS)
  @ApiOkResponse({ type: PhoneCallDetailDto })
  async detail(@Param('id', ParseIntPipe) id: number): Promise<PhoneCallDetailDto> {
    const { call, messages } = await this.calls.detail(id);
    return {
      call: callDto(call),
      messages: messages.map((message) => ({
        ...message,
        meta: message.meta,
        createdAt: message.createdAt.toISOString(),
      })),
    };
  }

  @Get('phone-callbacks')
  @RequirePermission(CALLS)
  @ApiOkResponse({ type: PhoneCallbackPageDto })
  async callbacks(@Query() query: PhoneCallbackQueryDto): Promise<PhoneCallbackPageDto> {
    const page = await this.calls.callbacks({
      ...(query.status ? { status: query.status } : {}),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return { data: page.data.map(callbackDto), nextCursor: page.nextCursor };
  }

  /** «Залгасан» or «Орхих»: only an open task closes (PHONE_CALLBACK_STATE, 409, otherwise). */
  @Post('phone-callbacks/:id/close')
  @HttpCode(200)
  @RequirePermission(CALLS)
  @Idempotent()
  @ApiOkResponse({ type: PhoneCallbackDto })
  async closeCallback(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PhoneCallbackCloseRequestDto,
  ): Promise<PhoneCallbackDto> {
    return callbackDto(await this.calls.closeCallback(ctx, id, body.status));
  }

  /** «Олдоогүй хайлтууд»: what callers asked for and the catalog did not find. */
  @Get('phone-searches/no-hits')
  @RequirePermission(CALLS)
  @ApiOkResponse({ type: PhoneNoHitSearchPageDto })
  async noHits(@Query() query: PageQueryDto): Promise<PhoneNoHitSearchPageDto> {
    const page = await this.calls.noHits({
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return {
      data: page.data.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
      nextCursor: page.nextCursor,
    };
  }
}

/**
 * «Борлуулалт → Утасны дуудлага → Сургалт» (ADR-0283): what the line learns. Staff who read the
 * calls teach the words callers use for products and keep or reject the AI's guesses; the lessons
 * that change what the agent says are the lines' managers'.
 */
@ApiTags('phone-agent')
@Controller()
export class PhoneLearningController {
  constructor(private readonly learning: PhoneLearningService) {}

  @Get('phone-aliases')
  @RequirePermission(CALLS)
  @ApiOkResponse({ type: PhoneAliasPageDto })
  async aliases(@Query() query: PhoneAliasQueryDto): Promise<PhoneAliasPageDto> {
    const page = await this.learning.aliases({
      ...(query.status ? { status: query.status } : {}),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    return { data: page.data.map(aliasDto), nextCursor: page.nextCursor };
  }

  /** A word callers use for a product; the search finds the product by it from the next call. */
  @Post('phone-aliases')
  @RequirePermission(CALLS)
  @Idempotent()
  @ApiCreatedResponse({ type: PhoneAliasDto })
  async teachAlias(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PhoneAliasCreateRequestDto,
  ): Promise<PhoneAliasDto> {
    return aliasDto(
      await this.learning.teachAlias(ctx, { phrase: body.phrase, productId: body.productId }),
    );
  }

  /** «Зөв» keeps a word (an AI guess too), «Буруу» rejects it. */
  @Post('phone-aliases/:id/decide')
  @HttpCode(200)
  @RequirePermission(CALLS)
  @Idempotent()
  @ApiOkResponse({ type: PhoneAliasDto })
  async decideAlias(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PhoneAliasDecideRequestDto,
  ): Promise<PhoneAliasDto> {
    return aliasDto(await this.learning.decideAlias(ctx, id, body.status));
  }

  @Get('phone-lessons')
  @RequirePermission(CALLS)
  @ApiOkResponse({ type: [PhoneLessonDto] })
  async lessons(): Promise<PhoneLessonDto[]> {
    return (await this.learning.lessons()).map(lessonDto);
  }

  /** An instruction the agent hears on every call from the next one. */
  @Post('phone-lessons')
  @RequirePermission(LINES)
  @Idempotent()
  @ApiCreatedResponse({ type: PhoneLessonDto })
  async teachLesson(
    @CurrentUser() ctx: AuthContext,
    @Body() body: PhoneLessonCreateRequestDto,
  ): Promise<PhoneLessonDto> {
    return lessonDto(
      await this.learning.teachLesson(ctx, { text: body.text, callId: body.callId ?? null }),
    );
  }

  @Put('phone-lessons/:id')
  @RequirePermission(LINES)
  @ApiOkResponse({ type: PhoneLessonDto })
  async updateLesson(
    @CurrentUser() ctx: AuthContext,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PhoneLessonUpdateRequestDto,
  ): Promise<PhoneLessonDto> {
    return lessonDto(
      await this.learning.updateLesson(ctx, id, {
        ...(body.text === undefined ? {} : { text: body.text }),
        ...(body.active === undefined ? {} : { active: body.active }),
      }),
    );
  }
}
