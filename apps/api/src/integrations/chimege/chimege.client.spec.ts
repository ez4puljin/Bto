import { CHIMEGE_MIN_BYTES, ChimegeClient, ChimegeError, paddedClip } from './chimege.client';

/** Not a real token: the «Chimege» here is scripted. */
const TOKEN = 'test-token-not-real';

describe('ChimegeClient', () => {
  it('sends the padded clip with the token and returns the words', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const client = new ChimegeClient(TOKEN, (url, init) => {
      seen.push({ url, init });
      return Promise.resolve(new Response(' кока кола авсан \n', { status: 200 }));
    });
    await expect(client.transcribe(new Uint8Array([1, 2, 3]))).resolves.toBe('кока кола авсан');
    expect(seen[0]?.url).toBe('https://api.chimege.com/v1.2/transcribe');
    const headers = seen[0]?.init.headers as Record<string, string>;
    expect(headers.Token).toBe(TOKEN);
    const body = seen[0]?.init.body as Blob;
    expect(body.size).toBe(CHIMEGE_MIN_BYTES);
  });

  it('turns a refusal into a code and a status, without the token', async () => {
    const client = new ChimegeClient(TOKEN, () =>
      Promise.resolve(new Response('Invalid API token.', { status: 403 })),
    );
    const error = await client.transcribe(new Uint8Array(6000)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChimegeError);
    expect((error as ChimegeError).status).toBe(403);
    expect((error as ChimegeError).message).not.toContain(TOKEN);
  });

  it('leaves a long clip as it is', () => {
    const clip = new Uint8Array(CHIMEGE_MIN_BYTES + 10);
    expect(paddedClip(clip)).toBe(clip);
  });
});
