// Chimege's Mongolian speech-to-text (voice picking, ADR-0380): POST /v1.2/transcribe with the clip
// as the raw body and the token in the `Token` header. Chimege converts the phone's AAC (m4a) clip
// itself. Errors carry a code and a status only: never the token or a word of the clip.

export const CHIMEGE_BASE_URL = 'https://api.chimege.com/v1.2';
export const CHIMEGE_TIMEOUT_MS = 10_000;
/**
 * Chimege refuses a clip under 5 KB as «too small»; a short «авсан» at 32 kbps can be under it.
 * Zero bytes after the clip's end change nothing in what it hears (checked 2026-12-21).
 */
export const CHIMEGE_MIN_BYTES = 5_200;

/** `fetch` as the client uses it; tests pass a scripted one, never the network. */
export type ChimegeFetch = (url: string, init: RequestInit) => Promise<Response>;

export type ChimegeErrorCode = 'NOT_CONFIGURED' | 'TIMEOUT' | 'NETWORK' | 'HTTP';

export class ChimegeError extends Error {
  constructor(
    readonly code: ChimegeErrorCode,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'ChimegeError';
  }
}

/** The clip, padded with zero bytes up to Chimege's smallest accepted size. */
export function paddedClip(audio: Uint8Array): Uint8Array {
  if (audio.length >= CHIMEGE_MIN_BYTES) return audio;
  const padded = new Uint8Array(CHIMEGE_MIN_BYTES);
  padded.set(audio);
  return padded;
}

export class ChimegeClient {
  constructor(
    private readonly token: string,
    private readonly fetchFn: ChimegeFetch,
    private readonly baseUrl: string = CHIMEGE_BASE_URL,
  ) {}

  /** The clip's words, lower-case Cyrillic with punctuation; empty when nothing was heard. */
  async transcribe(audio: Uint8Array): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHIMEGE_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/transcribe`, {
        method: 'POST',
        headers: {
          Token: this.token,
          'Content-Type': 'application/octet-stream',
          Punctuate: 'true',
        },
        body: new Blob([new Uint8Array(paddedClip(audio))]),
        signal: controller.signal,
      });
    } catch (error: unknown) {
      if (controller.signal.aborted) throw new ChimegeError('TIMEOUT', 'Chimege did not answer');
      throw new ChimegeError('NETWORK', error instanceof Error ? error.name : 'network error');
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new ChimegeError('HTTP', 'Chimege refused the clip', response.status);
    }
    return (await response.text()).trim();
  }
}
