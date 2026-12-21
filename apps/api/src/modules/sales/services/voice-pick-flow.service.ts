import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error';
import { ChimegeError, ChimegeGateway } from '../../../integrations/chimege';
import { ElevenLabsError, ElevenLabsGateway } from '../../../integrations/elevenlabs';
import { type LlmClient, LlmError, LlmGateway } from '../../../integrations/llm';
import type { AuthContext } from '../../identity';

// Voice picking (ADR-0380, owner 2026-12-21, a trial in the staff app): the picker speaks, the
// clip's Mongolian words come from Chimege (else ElevenLabs Scribe, else OpenAI's speech model with the key of
// «Маркетингийн зураг»), the connected Claude model turns them into one command over what the
// phone shows, and the phone applies it to its own counts. Nothing here reads or writes the
// database: the counts are confirmed through the ordinary «Батлах» (ADR-0132), so every picking
// rule stays where it is. No clip, words or answer is kept or logged (ADR-0045 #7).

export const VOICE_INTENTS = [
  'OPEN_ORDER',
  'TAKE',
  'COUNT',
  'CONFIRM',
  'YES',
  'NO',
  'NEXT',
  'REPEAT',
  'STOP',
  'NONE',
] as const;
export type VoiceIntent = (typeof VOICE_INTENTS)[number];

export const VOICE_RESULTS = ['FULL', 'OUT', 'QTY'] as const;
export type VoiceResult = (typeof VOICE_RESULTS)[number];

export type VoiceRecogniser = 'CHIMEGE' | 'ELEVENLABS' | 'OPENAI';

export interface VoiceOrderOption {
  key: string;
  label: string;
}

export interface VoiceLineUnit {
  id: number;
  name: string;
  factor: string;
}

export interface VoiceLineOption {
  id: number;
  name: string;
  ordered: string;
  units: VoiceLineUnit[];
  counted: string | null;
}

export interface VoiceRequest {
  audio: Uint8Array;
  mimeType: string;
  mode: 'ORDERS' | 'LINES';
  orders: VoiceOrderOption[];
  lines: VoiceLineOption[];
  currentLineId: number | null;
  awaitingConfirm: boolean;
  speak: boolean;
}

export interface VoiceCount {
  lineId: number;
  result: VoiceResult;
  qty: string | null;
  unitId: number | null;
}

export interface VoiceAnswer {
  heard: string;
  intent: VoiceIntent;
  orderKey: string | null;
  counts: VoiceCount[];
  say: string;
  audio: string | null;
  recogniser: VoiceRecogniser | null;
}

const REFUSED_PAUSE_MS = 5 * 60_000;
/** The recogniser is told up to this many product names to prefer. */
const KEYTERMS_MAX = 100;
const KEYTERM_MAX_LENGTH = 50;

const ANSWER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'orderKey', 'counts', 'say'],
  properties: {
    intent: { type: 'string', enum: [...VOICE_INTENTS] },
    orderKey: { type: ['string', 'null'] },
    counts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['lineId', 'result', 'qty', 'unitId'],
        properties: {
          lineId: { type: 'integer' },
          result: { type: 'string', enum: [...VOICE_RESULTS] },
          qty: { type: ['string', 'null'] },
          unitId: { type: ['integer', 'null'] },
        },
      },
    },
    say: { type: 'string' },
  },
};

const INSTRUCTIONS = `You understand a warehouse picker who speaks Mongolian while preparing a customer's order in a wholesale warehouse. You get what a speech recogniser heard (it makes mistakes: wrong letters, split or joined words, Russian/English brand names in Cyrillic, numbers as words) and what the picker's phone shows. Answer with ONE command as JSON.

Workers speak in a few words and say other things too (to colleagues, filler like "за", "өө", "тэгээд", "нөгөө"). Ignore everything that is not a command. When nothing is a command, answer intent NONE with say "".

Mode ORDERS (choosing an order): the options list orders by key. "<customer or number> захиалга", "энийг", "эхнийх", "дараагийн захиалга" choose one: intent OPEN_ORDER with its key. Match the customer's name loosely (sounds alike, partial name). "эхлэх", "бэлдэж эхлэх", "авъя" also open the order named or, when only one fits, the first one.

Mode LINES (picking one order): the lines have ids, the product's name, what was ordered and the units a quantity can be in (unit id 0 is the base unit, e.g. ш; a pack unit has its factor in base units). The current line is the one the phone just read aloud; a result said without a product name is for the current line.
- "авсан", "авлаа", "бүтэн", "болсон", "за авсан", "бэлэн" = FULL (the ordered quantity).
- "байхгүй", "дууссан", "алга", "үгүй байна", "олдсонгүй" after a product = OUT (0).
- A number, optionally with a unit ("5", "тав ширхэг", "2 хайрцаг", "гурван уут", "арван хоёр") = QTY with qty as a plain decimal string ("5", "2.5") and unitId of the unit said (base unit when none is said or it does not match).
- A product's name then a result counts that product's line: match names loosely, by brand, flavour, size or a few sounds; pick the best line, never invent one. Several products in one sentence give several counts.
- intent COUNT for any of these. "дараагийх", "алгас", "дараа нь" = NEXT. "давт", "дахиад", "юу гэсэн", "сонсоогүй" = REPEAT. "батал", "баталъя", "дуусгая", "бүгдийг батал" = CONFIRM. While awaitingConfirm is true, "тийм", "за", "батал" = YES and "үгүй", "болих" = NO. "бэлдэж эхлэх" = TAKE. "зогс", "болъё", "дуугаа унтраа" = STOP.

say: a very short Mongolian reply the phone speaks back (at most 8 words), e.g. "Кока кола 12 ширхэг", "Спрайт байхгүй", "Ойлгосонгүй, дахин хэлнэ үү". For COUNT name the product shortly and the result. For a command you are unsure of, prefer intent NONE with say "Ойлгосонгүй". Never say anything that is not true about the lines.`;

/**
 * One spoken command (ADR-0380): recognise, understand, and optionally speak the reply back in the
 * phone line's voice. A flow service: the providers are called with no transaction open.
 */
@Injectable()
export class VoicePickFlowService {
  private readonly logger = new Logger(VoicePickFlowService.name);
  /** After ElevenLabs refuses the account (401/402), it is skipped for a while: no lost half-second. */
  private elevenLabsRefusedUntil = 0;

  constructor(
    private readonly chimege: ChimegeGateway,
    private readonly elevenLabs: ElevenLabsGateway,
    private readonly llm: LlmGateway,
  ) {}

  async understand(actor: AuthContext, request: VoiceRequest): Promise<VoiceAnswer> {
    const { heard, recogniser } = await this.recognise(request);
    if (heard === '') {
      return {
        heard,
        intent: 'NONE',
        orderKey: null,
        counts: [],
        say: '',
        audio: null,
        recogniser,
      };
    }
    const model = await this.model(actor.userId);
    const command = await this.command(model, heard, request);
    const audio = request.speak && command.say !== '' ? await this.speakOrNull(command.say) : null;
    return { heard, ...command, audio, recogniser };
  }

  /** A sentence in the phone line's voice as base64 MP3, or null while ElevenLabs cannot speak. */
  async speak(text: string): Promise<string | null> {
    return this.speakOrNull(text);
  }

  private async recognise(
    request: VoiceRequest,
  ): Promise<{ heard: string; recogniser: VoiceRecogniser | null }> {
    if (this.chimege.configured) {
      try {
        const heard = await this.chimege.transcribe(request.audio);
        return { heard, recogniser: 'CHIMEGE' };
      } catch (error: unknown) {
        if (!(error instanceof ChimegeError)) throw error;
        // An outage or a refused token: the next recogniser takes over.
        this.logger.warn(
          { code: error.code, status: error.status },
          'Chimege could not transcribe',
        );
      }
    }
    const names = keytermsOf(request);
    if (this.elevenLabs.configured && Date.now() >= this.elevenLabsRefusedUntil) {
      try {
        const heard = await this.elevenLabs.transcribe(request.audio, request.mimeType, names);
        return { heard, recogniser: 'ELEVENLABS' };
      } catch (error: unknown) {
        if (!(error instanceof ElevenLabsError)) throw error;
        if (error.status === 401 || error.status === 402) {
          this.elevenLabsRefusedUntil = Date.now() + REFUSED_PAUSE_MS;
        }
        // A refused account (an unpaid invoice) or an outage: the second recogniser takes over.
        this.logger.warn(
          { code: error.code, status: error.status },
          'ElevenLabs could not transcribe',
        );
      }
    }
    try {
      const heard = await this.llm.transcribe(request.audio, request.mimeType, names.join(', '));
      if (heard === null) {
        throw new AppError('AI_NOT_CONFIGURED', 'no speech recogniser is configured');
      }
      return { heard, recogniser: 'OPENAI' };
    } catch (error: unknown) {
      throw providerFailed(error, 'speech recognition failed at the provider');
    }
  }

  /** The fast model for a spoken command (Haiku with an Anthropic key), else the one in force. */
  private async model(userId: number): Promise<LlmClient> {
    const client =
      (await this.llm.guideClient(userId)) ?? (await this.llm.forWork({ purpose: 'ASK', userId }));
    if (!client) throw new AppError('AI_NOT_CONFIGURED', 'no model is configured');
    return client;
  }

  private async command(
    model: LlmClient,
    heard: string,
    request: VoiceRequest,
  ): Promise<Omit<VoiceAnswer, 'heard' | 'audio' | 'recogniser'>> {
    const screen =
      request.mode === 'ORDERS'
        ? { mode: 'ORDERS', orders: request.orders }
        : {
            mode: 'LINES',
            currentLineId: request.currentLineId,
            awaitingConfirm: request.awaitingConfirm,
            lines: request.lines,
          };
    let text: string;
    try {
      const result = await model.complete({
        instructions: INSTRUCTIONS,
        messages: [
          {
            role: 'user',
            content: `Phone screen:\n${JSON.stringify(screen)}\n\nThe recogniser heard:\n${heard}`,
          },
        ],
        output: { name: 'voice_command', schema: ANSWER_SCHEMA },
        maxOutputTokens: 600,
      });
      text = result.text;
    } catch (error: unknown) {
      throw providerFailed(error, 'understanding the command failed at the provider');
    }
    return sanitised(parseAnswer(text), request);
  }

  private async speakOrNull(text: string): Promise<string | null> {
    if (!this.elevenLabs.configured || Date.now() < this.elevenLabsRefusedUntil) return null;
    try {
      const mp3 = await this.elevenLabs.speak(text.slice(0, 300));
      return mp3 ? Buffer.from(mp3).toString('base64') : null;
    } catch (error: unknown) {
      if (!(error instanceof ElevenLabsError)) throw error;
      if (error.status === 401 || error.status === 402) {
        this.elevenLabsRefusedUntil = Date.now() + REFUSED_PAUSE_MS;
      }
      this.logger.warn({ code: error.code, status: error.status }, 'ElevenLabs could not speak');
      return null;
    }
  }
}

/** The product names of the screen, short enough for the recogniser's hints. */
function keytermsOf(request: VoiceRequest): string[] {
  const names =
    request.mode === 'ORDERS'
      ? request.orders.map((order) => order.label)
      : request.lines.map((line) => line.name);
  const terms = new Set<string>();
  for (const name of names) {
    const term = name
      .replace(/[<>{}[\]\\]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4)
      .join(' ')
      .slice(0, KEYTERM_MAX_LENGTH)
      .trim();
    if (term !== '') terms.add(term);
    if (terms.size >= KEYTERMS_MAX) break;
  }
  return [...terms];
}

interface RawAnswer {
  intent?: unknown;
  orderKey?: unknown;
  counts?: unknown;
  say?: unknown;
}

function parseAnswer(text: string): RawAnswer {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {};
  }
}

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/** Only what the screen offered survives: a known order, known lines and units, plain numbers. */
export function sanitised(
  raw: RawAnswer,
  request: Pick<VoiceRequest, 'orders' | 'lines'>,
): Omit<VoiceAnswer, 'heard' | 'audio' | 'recogniser'> {
  const intent = (VOICE_INTENTS as readonly unknown[]).includes(raw.intent)
    ? (raw.intent as VoiceIntent)
    : 'NONE';
  const orderKey =
    typeof raw.orderKey === 'string' && request.orders.some((order) => order.key === raw.orderKey)
      ? raw.orderKey
      : null;
  const counts: VoiceCount[] = [];
  const entries: unknown[] = Array.isArray(raw.counts) ? raw.counts : [];
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { lineId, result, qty, unitId } = entry as Record<string, unknown>;
    const line = request.lines.find((candidate) => candidate.id === lineId);
    if (!line || !isResult(result)) continue;
    if (result === 'QTY') {
      if (typeof qty !== 'string' || !QTY.test(qty)) continue;
      const unit = line.units.find((candidate) => candidate.id === unitId);
      counts.push({ lineId: line.id, result, qty, unitId: unit ? unit.id : 0 });
    } else {
      counts.push({ lineId: line.id, result, qty: null, unitId: null });
    }
  }
  const say = typeof raw.say === 'string' ? raw.say.slice(0, 200) : '';
  if (intent === 'OPEN_ORDER' && orderKey === null) {
    return { intent: 'NONE', orderKey: null, counts: [], say };
  }
  if (intent === 'COUNT' && counts.length === 0) {
    return { intent: 'NONE', orderKey: null, counts: [], say };
  }
  return { intent, orderKey, counts: intent === 'COUNT' ? counts : [], say };
}

function isResult(value: unknown): value is VoiceResult {
  return (VOICE_RESULTS as readonly unknown[]).includes(value);
}

function providerFailed(error: unknown, message: string): unknown {
  if (error instanceof LlmError) {
    return new AppError('AI_PROVIDER_FAILED', message, {
      reason: error.reason,
      ...(error.status === undefined ? {} : { status: error.status }),
      ...(error.providerCode === undefined ? {} : { providerCode: error.providerCode }),
    });
  }
  return error;
}
