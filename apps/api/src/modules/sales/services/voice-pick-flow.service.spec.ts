import type { ChimegeGateway } from '../../../integrations/chimege';
import { ChimegeError } from '../../../integrations/chimege';
import type { ElevenLabsGateway } from '../../../integrations/elevenlabs';
import { ElevenLabsError } from '../../../integrations/elevenlabs';
import type { LlmClient, LlmGateway, LlmRequest } from '../../../integrations/llm';
import type { AuthContext } from '../../identity';
import { type VoiceRequest, VoicePickFlowService, sanitised } from './voice-pick-flow.service';

const actor = { userId: 7 } as unknown as AuthContext;

const line = {
  id: 11,
  name: 'Кока кола 1.5л',
  ordered: '12 ш',
  units: [
    { id: 0, name: 'ш', factor: '1' },
    { id: 5, name: 'хайрцаг', factor: '6' },
  ],
  counted: null,
};

const request: VoiceRequest = {
  audio: new Uint8Array([1, 2, 3]),
  mimeType: 'audio/mp4',
  mode: 'LINES',
  orders: [],
  lines: [line],
  currentLineId: 11,
  awaitingConfirm: false,
  speak: false,
};

/** Voice picking (ADR-0380) with stubs: the recogniser's fallback and what survives the model. */
describe('VoicePickFlowService', () => {
  let chimege: { configured: boolean; transcribe: jest.Mock };
  let elevenLabs: { configured: boolean; transcribe: jest.Mock; speak: jest.Mock };
  let llm: { transcribe: jest.Mock; guideClient: jest.Mock; forWork: jest.Mock };
  let calls: LlmRequest[];
  let flow: VoicePickFlowService;

  beforeEach(() => {
    calls = [];
    const model: LlmClient = {
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      complete: (input) => {
        calls.push(input);
        return Promise.resolve({
          text: JSON.stringify({
            intent: 'COUNT',
            orderKey: null,
            counts: [{ lineId: 11, result: 'QTY', qty: '2', unitId: 5 }],
            say: 'Кока кола 2 хайрцаг',
          }),
          model: 'claude-haiku-5-5',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
      },
    };
    chimege = { configured: false, transcribe: jest.fn().mockResolvedValue('кока кола авсан') };
    elevenLabs = {
      configured: true,
      transcribe: jest.fn().mockResolvedValue('кока кола хоёр хайрцаг'),
      speak: jest.fn(),
    };
    llm = {
      transcribe: jest.fn().mockResolvedValue('кока кола хоёр хайрцаг'),
      guideClient: jest.fn().mockResolvedValue(model),
      forWork: jest.fn(),
    };
    flow = new VoicePickFlowService(
      chimege as unknown as ChimegeGateway,
      elevenLabs as unknown as ElevenLabsGateway,
      llm as unknown as LlmGateway,
    );
  });

  it('hears with ElevenLabs and counts the line in the unit said', async () => {
    const answer = await flow.understand(actor, request);
    expect(answer).toMatchObject({
      heard: 'кока кола хоёр хайрцаг',
      intent: 'COUNT',
      counts: [{ lineId: 11, result: 'QTY', qty: '2', unitId: 5 }],
      recogniser: 'ELEVENLABS',
      audio: null,
    });
    expect(llm.transcribe).not.toHaveBeenCalled();
    expect(calls[0]?.messages[0]?.content).toContain('кока кола хоёр хайрцаг');
  });

  it('falls back to OpenAI when ElevenLabs refuses (an unpaid account)', async () => {
    elevenLabs.transcribe.mockRejectedValue(new ElevenLabsError('HTTP', 'HTTP 402', 402));
    const answer = await flow.understand(actor, request);
    expect(answer.recogniser).toBe('OPENAI');
  });

  it('hears with Chimege first when it is configured', async () => {
    chimege.configured = true;
    const answer = await flow.understand(actor, request);
    expect(answer.recogniser).toBe('CHIMEGE');
    expect(chimege.transcribe).toHaveBeenCalledWith(request.audio);
    expect(elevenLabs.transcribe).not.toHaveBeenCalled();
    expect(calls[0]?.messages[0]?.content).toContain('кока кола авсан');
  });

  it('falls back to ElevenLabs when Chimege fails', async () => {
    chimege.configured = true;
    chimege.transcribe.mockRejectedValue(new ChimegeError('HTTP', 'refused', 503));
    const answer = await flow.understand(actor, request);
    expect(answer.recogniser).toBe('ELEVENLABS');
  });

  it('asks no model when nothing was heard', async () => {
    elevenLabs.transcribe.mockResolvedValue('');
    const answer = await flow.understand(actor, request);
    expect(answer.intent).toBe('NONE');
    expect(calls).toHaveLength(0);
  });

  it('refuses when no recogniser is configured', async () => {
    elevenLabs.configured = false;
    llm.transcribe.mockResolvedValue(null);
    await expect(flow.understand(actor, request)).rejects.toMatchObject({
      code: 'AI_NOT_CONFIGURED',
    });
  });
});

describe('sanitised', () => {
  it('keeps only lines, units and orders the screen offered', () => {
    expect(
      sanitised(
        {
          intent: 'COUNT',
          counts: [
            { lineId: 11, result: 'QTY', qty: '3', unitId: 99 },
            { lineId: 12, result: 'FULL' },
            { lineId: 11, result: 'QTY', qty: 'гурав', unitId: 0 },
          ],
          say: 'ok',
        },
        { orders: [], lines: [line] },
      ),
    ).toEqual({
      intent: 'COUNT',
      orderKey: null,
      counts: [{ lineId: 11, result: 'QTY', qty: '3', unitId: 0 }],
      say: 'ok',
    });
    expect(
      sanitised({ intent: 'OPEN_ORDER', orderKey: '9:9', say: '' }, { orders: [], lines: [] }),
    ).toMatchObject({ intent: 'NONE' });
    expect(sanitised({ intent: 'HACK' }, { orders: [], lines: [] }).intent).toBe('NONE');
  });
});
