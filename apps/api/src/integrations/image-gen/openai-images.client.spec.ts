import { ImageGenError, OpenAiImageClient } from './openai-images.client';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('OpenAiImageClient (ADR-0261)', () => {
  it('makes a new picture without references', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = new OpenAiImageClient('sk-test-key', 'gpt-image-1', (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(answer(200, { data: [{ b64_json: PNG.toString('base64') }] }));
    });
    const { png, usage } = await client.generate({
      prompt: 'A poster',
      size: '1024x1536',
      quality: 'medium',
      references: [],
    });
    expect(png.equals(PNG)).toBe(true);
    expect(usage).toBeNull();
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/images/generations');
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe(
      'Bearer sk-test-key',
    );
    expect(JSON.parse(calls[0]?.init.body as string)).toMatchObject({
      model: 'gpt-image-1',
      size: '1024x1536',
      quality: 'medium',
    });
  });

  it('edits the product photo when one is given', async () => {
    let sent: RequestInit | undefined;
    let address = '';
    const client = new OpenAiImageClient('sk-test-key', 'gpt-image-1', (url, init) => {
      address = url;
      sent = init;
      return Promise.resolve(answer(200, { data: [{ b64_json: PNG.toString('base64') }] }));
    });
    await client.generate({
      prompt: 'A poster',
      size: '1024x1024',
      quality: 'low',
      references: [{ data: Buffer.from([1, 2, 3]), mediaType: 'image/jpeg' }],
    });
    expect(address).toBe('https://api.openai.com/v1/images/edits');
    const form = sent?.body as FormData;
    expect(form.get('prompt')).toBe('A poster');
    expect(form.getAll('image[]')).toHaveLength(1);
  });

  it('cuts a product out on a transparent background (owner 2026-12-03)', async () => {
    let sent: RequestInit | undefined;
    let address = '';
    const client = new OpenAiImageClient('sk-test-key', 'gpt-image-1', (url, init) => {
      address = url;
      sent = init;
      return Promise.resolve(answer(200, { data: [{ b64_json: PNG.toString('base64') }] }));
    });
    const { png } = await client.cutOut({ data: Buffer.from([1, 2, 3]), mediaType: 'image/jpeg' });
    expect(png.equals(PNG)).toBe(true);
    expect(address).toBe('https://api.openai.com/v1/images/edits');
    const form = sent?.body as FormData;
    expect(form.get('background')).toBe('transparent');
    expect(form.get('output_format')).toBe('png');
    expect(form.getAll('image[]')).toHaveLength(1);
  });

  it('keeps only the provider code of a refusal', async () => {
    const client = new OpenAiImageClient('sk-test-key', 'gpt-image-1', () =>
      Promise.resolve(
        answer(401, { error: { code: 'invalid_api_key', message: 'Incorrect key sk-…' } }),
      ),
    );
    const failure = await client.check().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ImageGenError);
    expect(failure).toMatchObject({ reason: 'HTTP', status: 401, providerCode: 'invalid_api_key' });
    expect((failure as Error).message).not.toContain('sk-');
  });
});
