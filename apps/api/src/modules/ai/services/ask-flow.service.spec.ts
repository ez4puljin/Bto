import type { LlmClient, LlmGateway, LlmRequest, LlmResult } from '../../../integrations/llm';
import { LlmError } from '../../../integrations/llm';
import type { AuthContext } from '../../identity';
import type { AiReaderService, AiResult } from '../sql/ai-reader.service';
import { AiQueryError } from '../sql/ai-reader.service';
import { Decimal } from '@tugeel/shared/money';
import { guideWithinBudget } from './ai-limits.service';
import type { AiLimitsService } from './ai-limits.service';
import { AskFlowService } from './ask-flow.service';
import type { ConversationsService, QuestionRecord } from './conversations.service';

const actor = { userId: 7, permissions: new Set(['ai.data.catalog']) } as unknown as AuthContext;
const ROWS: AiResult = {
  columns: [{ name: 'n', kind: 'number' }],
  rows: [['1']],
  truncated: false,
};

/** The flow's decisions with stubs: which failures end a question and which go back to the model. */
describe('AskFlowService', () => {
  let answers: (string | Error)[];
  let calls: LlmRequest[];
  let runs: (AiResult | AiQueryError)[];
  let logged: QuestionRecord[];
  let flow: AskFlowService;

  beforeEach(() => {
    answers = [];
    calls = [];
    runs = [];
    logged = [];
    const llm: LlmClient = {
      provider: 'openai',
      model: 'stub',
      complete(request: LlmRequest): Promise<LlmResult> {
        calls.push(request);
        const next = answers.shift();
        if (next === undefined) return Promise.reject(new Error('no answer'));
        if (next instanceof Error) return Promise.reject(next);
        return Promise.resolve({
          text: next,
          model: 'stub',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
      },
    };
    const reader = {
      configured: true,
      run: () => {
        const next = runs.shift();
        if (!next) return Promise.reject(new Error('no run'));
        return next instanceof AiQueryError ? Promise.reject(next) : Promise.resolve(next);
      },
    } as unknown as AiReaderService;
    const conversations = {
      history: () => Promise.resolve([]),
      record: (_actor: AuthContext, record: QuestionRecord) => {
        logged.push(record);
        return Promise.resolve({ conversationId: 1, question: { id: 1, status: record.status } });
      },
    } as unknown as ConversationsService;
    const gateway = {
      current: () => Promise.resolve(llm),
      forWork: () => Promise.resolve(llm),
      guideClient: () => Promise.resolve(llm),
    } as unknown as LlmGateway;
    const limits = {
      assertUserMayAsk: () => Promise.resolve(),
      withGuideBudget: (run: () => Promise<string>) => run(),
      budgetState: () => Promise.resolve('NONE'),
    } as unknown as AiLimitsService;
    flow = new AskFlowService(gateway, reader, conversations, limits);
  });

  it('uses only a guide excerpt, no database or report conversation', async () => {
    answers.push('1. Open the menu');
    expect(await flow.guide(actor, { question: 'how?', excerpt: 'manual' })).toEqual({
      answer: '1. Open the menu',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.messages).toEqual([
      { role: 'user', content: JSON.stringify({ question: 'how?', excerpt: 'manual' }) },
    ]);
    expect(logged).toHaveLength(0);
  });
  it('leaves room for a whole call below the MNT cap', () => {
    expect(guideWithinBudget(new Decimal('2.75'))).toBe(true);
    expect(guideWithinBudget(new Decimal('2.761'))).toBe(false);
    expect(guideWithinBudget(new Decimal('3'))).toBe(false);
  });
  it('does not use the reporting model if the provider is unavailable', async () => {
    answers.push(new LlmError('REFUSED', 'not available'));
    await expect(flow.guide(actor, { question: 'how?', excerpt: 'manual' })).rejects.toMatchObject({
      code: 'AI_PROVIDER_FAILED',
      params: { reason: 'REFUSED' },
    });
    expect(calls).toHaveLength(1);
  });
  it('clarifies a missing payer, then resolves the short follow-up from the chat without SQL', async () => {
    const titles = ['НӨАТ баримт гаргах', 'Жолоочийн хорогдол'];
    const question = 'жолоочийн хорогдолыг яаж гаргах вж';
    const reply = 'Жолоочоор төлүүлэх үү?';
    answers.push(
      JSON.stringify({ index: -1, keywords: '', reply }),
      JSON.stringify({ index: 1, keywords: 'жолооч хорогдол', reply: 'Хүнд тооцох' }),
    );
    expect(await flow.guideSearch(actor, { question, titles })).toEqual({
      index: -1,
      keywords: '',
      reply,
    });
    const history = [question, reply];
    expect(await flow.guideSearch(actor, { question: 'тийм', titles, history })).toMatchObject({
      index: 1,
    });
    const content = calls[1]?.messages[0]?.content;
    if (typeof content !== 'string') throw Error('missing question');
    expect(JSON.parse(content)).toMatchObject({ history, question: 'тийм' });
    expect(logged).toHaveLength(0);
  });
  it('rejects an unknown article even if the model is confident', async () => {
    answers.push(JSON.stringify({ index: 3, keywords: 'bad', reply: 'bad' }));
    await expect(
      flow.guideSearch(actor, { question: 'how?', titles: ['one'] }),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_FAILED' });
  });
  const query = (sql: string) => JSON.stringify({ kind: 'query', sql, explanation: 'x' });

  it('never asks the model to repair a timeout', async () => {
    answers.push(query('SELECT 1'));
    runs.push(new AiQueryError('DATABASE', '57014', 'canceling statement', false));
    await flow.ask(actor, { question: 'Удаан?' });
    expect(calls).toHaveLength(1);
    expect(logged[0]).toMatchObject({ status: 'FAILED', errorCode: '57014', repaired: false });
  });

  it('keeps the first failure when the repair call itself fails', async () => {
    answers.push(query('SELECT nope'), new LlmError('TIMEOUT', 'no answer'));
    runs.push(new AiQueryError('DATABASE', '42703', 'column "nope" does not exist', true));
    await flow.ask(actor, { question: 'Засах?' });
    expect(calls).toHaveLength(2);
    expect(logged[0]).toMatchObject({ status: 'FAILED', errorCode: '42703', sql: 'SELECT nope' });
  });

  it('answers without a summary when the summary call fails', async () => {
    answers.push(query('SELECT 1'), new LlmError('HTTP', 'overloaded', { status: 529 }));
    runs.push(ROWS);
    const answer = await flow.ask(actor, { question: 'Нэг?' });
    expect(answer.result).toEqual(ROWS);
    expect(logged[0]).toMatchObject({ status: 'ANSWERED', summary: null, rowCount: 1 });
  });

  it('asks for no summary of an empty result', async () => {
    answers.push(query('SELECT 1 WHERE false'));
    runs.push({ ...ROWS, rows: [] });
    await flow.ask(actor, { question: 'Хоосон?' });
    expect(calls).toHaveLength(1);
    expect(logged[0]).toMatchObject({ status: 'ANSWERED', rowCount: 0, summary: null });
  });

  it('turns an answer outside the schema into a provider failure', async () => {
    answers.push('{"kind":"query","sql":""}');
    await expect(flow.ask(actor, { question: 'Буруу?' })).rejects.toMatchObject({
      code: 'AI_PROVIDER_FAILED',
      params: { reason: 'INVALID_RESPONSE' },
    });
    expect(logged).toEqual([]);
  });
});
