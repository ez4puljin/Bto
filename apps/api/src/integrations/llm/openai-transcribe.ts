import { z } from 'zod';
import { endpoint, postForm } from './http';
import type { FetchFn, LlmConfig } from './llm.types';
import { OPENAI_BASE_URL } from './openai.client';

/** OpenAI's speech model for a picker's short Mongolian clip (ADR-0380). */
export const OPENAI_TRANSCRIBE_MODEL = 'gpt-4o-transcribe';
export const OPENAI_TRANSCRIBE_TIMEOUT_MS = 15_000;

const TranscriptionAnswer = z.object({ text: z.string() });

/**
 * `POST /audio/transcriptions` in Mongolian with an OpenAI key: the second recogniser of voice
 * picking, used while ElevenLabs is not configured or refuses (ADR-0380). `prompt` carries product
 * names the model should prefer. Throws an `LlmError` like the other OpenAI calls.
 */
export async function transcribeWithOpenAi(
  config: Pick<LlmConfig, 'apiKey' | 'baseUrl'>,
  fetchFn: FetchFn,
  audio: Uint8Array,
  mimeType: string,
  prompt: string,
): Promise<string> {
  const form = new FormData();
  form.append('model', OPENAI_TRANSCRIBE_MODEL);
  form.append('language', 'mn');
  if (prompt !== '') form.append('prompt', prompt);
  form.append('file', new Blob([new Uint8Array(audio)], { type: mimeType }), fileNameOf(mimeType));
  const answer = await postForm(
    fetchFn,
    endpoint(config.baseUrl ?? OPENAI_BASE_URL, 'audio/transcriptions'),
    { authorization: `Bearer ${config.apiKey ?? ''}` },
    form,
    OPENAI_TRANSCRIBE_TIMEOUT_MS,
    TranscriptionAnswer,
  );
  return answer.text.trim();
}

/** OpenAI reads the format from the file name's extension. */
function fileNameOf(mimeType: string): string {
  if (mimeType.includes('webm')) return 'clip.webm';
  if (mimeType.includes('wav')) return 'clip.wav';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'clip.mp3';
  if (mimeType.includes('ogg')) return 'clip.ogg';
  return 'clip.m4a';
}
