import { z } from 'zod';

/** OpenAI's Images API (https://platform.openai.com/docs/api-reference/images). */
export const OPENAI_IMAGES_BASE_URL = 'https://api.openai.com/v1';
/** The image model used until the owner names another on the settings screen. */
export const DEFAULT_IMAGE_MODEL = 'gpt-image-1';
/** A picture takes from twenty seconds to two minutes; no retry, the person presses again. */
export const IMAGE_TIMEOUT_MS = 240_000;
/** A free check of the key: the model's own record. */
const CHECK_TIMEOUT_MS = 20_000;
const MAX_RESULT_BYTES = 30 * 1024 * 1024;
const PROVIDER_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
/** The catalogue picture's cut-out: the product exactly as photographed, nothing else. */
const CUT_OUT_PROMPT =
  'Remove the background of this product photo. Keep only the product itself, exactly as it is ' +
  'in the photo: the same shape, colours, label, printed text, logos and proportions, nothing ' +
  'redrawn, added or translated. Remove hands, fingers, shelves, tables and every other object. ' +
  'Fully transparent background, no shadow, no reflection, the product centred and upright.';

export const IMAGE_SIZES = ['1024x1024', '1024x1536', '1536x1024'] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
export const IMAGE_QUALITIES = ['low', 'medium', 'high'] as const;
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];

/** `fetch` as the client uses it; tests pass a fake. */
export type ImageFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A picture the model is shown and asked to keep (the product's own photo). */
export interface ImageReference {
  data: Buffer;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export interface ImageRequest {
  prompt: string;
  size: ImageSize;
  quality: ImageQuality;
  references: readonly ImageReference[];
}

export const IMAGE_ERROR_REASONS = ['TIMEOUT', 'NETWORK', 'HTTP', 'INVALID_RESPONSE'] as const;
export type ImageErrorReason = (typeof IMAGE_ERROR_REASONS)[number];

/**
 * A failed call of the image service. Carries no prompt, picture or response text; `providerCode`
 * is the provider's short code (`invalid_api_key`, `moderation_blocked`, …) when it sends one.
 */
export class ImageGenError extends Error {
  readonly reason: ImageErrorReason;
  readonly status?: number;
  readonly providerCode?: string;

  constructor(
    reason: ImageErrorReason,
    message: string,
    details: { status?: number; providerCode?: string } = {},
  ) {
    super(message);
    this.name = 'ImageGenError';
    this.reason = reason;
    this.status = details.status;
    this.providerCode = details.providerCode;
  }
}

const ImagesAnswer = z.object({
  data: z.array(z.object({ b64_json: z.string().min(1) })).min(1),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
      input_tokens_details: z
        .object({
          text_tokens: z.number().int().nonnegative().optional(),
          image_tokens: z.number().int().nonnegative().optional(),
        })
        .nullish(),
    })
    .nullish(),
});

/** What the service says a picture used; null where it said nothing. */
export interface ImageUsage {
  inputTokens: number;
  outputTokens: number;
  /** Of the input, the reference photos' part; null when not told. */
  imageInputTokens: number | null;
}

export interface ImageResult {
  png: Buffer;
  usage: ImageUsage | null;
}

/**
 * Advertising pictures through OpenAI's Images API over plain `fetch` (no SDK, like the model
 * providers of ADR-0045). With reference photos the picture is an edit of them
 * (`/images/edits`, multipart), so the product keeps its own look; without, a new picture
 * (`/images/generations`). The key travels only to this host and is never logged.
 */
export class OpenAiImageClient {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchFn: ImageFetch = (url, init) => fetch(url, init),
    private readonly baseUrl: string = OPENAI_IMAGES_BASE_URL,
    private readonly timeoutMs: number = IMAGE_TIMEOUT_MS,
  ) {}

  /** One PNG picture and what it used. */
  async generate(request: ImageRequest): Promise<ImageResult> {
    let init: RequestInit;
    let name: string;
    if (request.references.length > 0) {
      const form = new FormData();
      form.set('model', this.model);
      form.set('prompt', request.prompt);
      form.set('size', request.size);
      form.set('quality', request.quality);
      form.set('n', '1');
      for (const [index, reference] of request.references.entries()) {
        const extension = reference.mediaType.split('/')[1] ?? 'png';
        form.append(
          'image[]',
          new Blob([new Uint8Array(reference.data)], { type: reference.mediaType }),
          `reference-${index + 1}.${extension}`,
        );
      }
      init = { method: 'POST', body: form };
      name = 'images/edits';
    } else {
      init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          prompt: request.prompt,
          size: request.size,
          quality: request.quality,
          n: 1,
        }),
      };
      name = 'images/generations';
    }
    const payload = await this.send(name, init, this.timeoutMs);
    const parsed = ImagesAnswer.safeParse(payload);
    if (!parsed.success) {
      throw new ImageGenError('INVALID_RESPONSE', 'the service answered in an unexpected shape');
    }
    const first = parsed.data.data[0];
    if (!first) throw new ImageGenError('INVALID_RESPONSE', 'the service sent no picture');
    const bytes = Buffer.from(first.b64_json, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_RESULT_BYTES) {
      throw new ImageGenError('INVALID_RESPONSE', 'the picture is empty or too large');
    }
    const usage = parsed.data.usage;
    return {
      png: bytes,
      usage: usage
        ? {
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            imageInputTokens: usage.input_tokens_details?.image_tokens ?? null,
          }
        : null,
    };
  }

  /**
   * The product of one photo on a transparent background (owner 2026-12-03: «AI ашиглах» on the
   * registration form works with this key): an edit of the photo that keeps only the product.
   */
  async cutOut(photo: ImageReference): Promise<ImageResult> {
    const form = new FormData();
    form.set('model', this.model);
    form.set('prompt', CUT_OUT_PROMPT);
    form.set('size', 'auto');
    form.set('quality', 'medium');
    form.set('background', 'transparent');
    form.set('output_format', 'png');
    form.set('n', '1');
    const extension = photo.mediaType.split('/')[1] ?? 'png';
    form.append(
      'image[]',
      new Blob([new Uint8Array(photo.data)], { type: photo.mediaType }),
      `photo.${extension}`,
    );
    const payload = await this.send('images/edits', { method: 'POST', body: form }, this.timeoutMs);
    const parsed = ImagesAnswer.safeParse(payload);
    const first = parsed.success ? parsed.data.data[0] : undefined;
    if (!first) throw new ImageGenError('INVALID_RESPONSE', 'the service sent no picture');
    const bytes = Buffer.from(first.b64_json, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_RESULT_BYTES) {
      throw new ImageGenError('INVALID_RESPONSE', 'the picture is empty or too large');
    }
    return { png: bytes, usage: null };
  }

  /** A free request that tells whether the key reaches the model. */
  async check(): Promise<void> {
    await this.send(
      `models/${encodeURIComponent(this.model)}`,
      { method: 'GET' },
      CHECK_TIMEOUT_MS,
    );
  }

  private async send(name: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, '')}/${name}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${this.apiKey}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: unknown) {
      throw transportError(error, timeoutMs);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error: unknown) {
      if (isAbort(error)) throw transportError(error, timeoutMs);
      payload = undefined; // not JSON
    }
    if (!response.ok) {
      throw new ImageGenError('HTTP', `the service answered HTTP ${response.status}`, {
        status: response.status,
        providerCode: providerCodeOf(payload),
      });
    }
    return payload;
  }
}

/** By name: the abort reason is a DOMException, which may come from another realm than `Error`. */
function isAbort(error: unknown): boolean {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

function transportError(error: unknown, timeoutMs: number): ImageGenError {
  if (isAbort(error)) return new ImageGenError('TIMEOUT', `no answer within ${timeoutMs} ms`);
  return new ImageGenError('NETWORK', 'the service could not be reached');
}

/** OpenAI `{ error: { code, type } }`: the code when it looks like one; the message is dropped. */
function providerCodeOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, type } = error as { code?: unknown; type?: unknown };
  const candidate = typeof code === 'string' ? code : typeof type === 'string' ? type : undefined;
  return candidate !== undefined && PROVIDER_CODE.test(candidate) ? candidate : undefined;
}
