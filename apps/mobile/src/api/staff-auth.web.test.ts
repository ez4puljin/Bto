import { createApiClient } from '@tugeel/api-client';
import { describe, expect, it } from 'vitest';
import {
  COOKIE_SESSION,
  STAFF_AUTH_ROUTES,
  staffLogin,
  staffLogout,
  staffRefresh,
} from './staff-auth.web';

const SERVER = 'https://bto.example';
const TOKENS = {
  accessToken: 'at-1',
  accessTokenExpiresAt: '2026-12-08T10:15:00.000Z',
  sessionExpiresAt: '2026-12-09T10:00:00.000Z',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The office's cookie routes as the browser copy sees them: never a refresh token in a body. */
function setup(answers: Record<string, () => Response>) {
  const calls: { path: string; body: string }[] = [];
  const client = createApiClient({
    baseUrl: SERVER,
    randomUUID: () => '00000000-0000-4000-8000-000000000000',
    fetch: async (request: Request) => {
      const path = request.url.replace(SERVER, '');
      calls.push({ path, body: await request.text() });
      return (answers[path] ?? (() => json(404, { code: 'NOT_FOUND' })))();
    },
  });
  return { client, calls };
}

describe('the staff app in a browser (ADR-0301)', () => {
  it('signs in on the cookie route and keeps only a marker in place of the refresh token', async () => {
    const { client, calls } = setup({
      '/api/v1/auth/login': () => json(200, { ...TOKENS, me: { id: 7 } }),
    });
    const answer = await staffLogin(client, '99112233', 'secret');
    expect(calls).toEqual([
      {
        path: '/api/v1/auth/login',
        body: JSON.stringify({ login: '99112233', password: 'secret' }),
      },
    ]);
    expect(answer.data?.refreshToken).toBe(COOKIE_SESSION);
    expect(answer.data?.accessToken).toBe('at-1');
  });

  it('passes a refused sign-in on as it came', async () => {
    const { client } = setup({
      '/api/v1/auth/login': () => json(401, { code: 'INVALID_CREDENTIALS' }),
    });
    const answer = await staffLogin(client, '99112233', 'wrong');
    expect(answer.data).toBeUndefined();
    expect(answer.response.status).toBe(401);
  });

  it('refreshes through the cookie and keeps the stored marker', async () => {
    const { client, calls } = setup({ '/api/v1/auth/refresh': () => json(200, TOKENS) });
    const answer = await staffRefresh(client, COOKIE_SESSION);
    expect(calls[0]).toEqual({ path: '/api/v1/auth/refresh', body: '' });
    expect(answer.data).toEqual({ ...TOKENS, refreshToken: null });
  });

  it('signs out on the cookie route', async () => {
    const { client, calls } = setup({
      '/api/v1/auth/logout': () => new Response(null, { status: 204 }),
    });
    await staffLogout(client, COOKIE_SESSION);
    expect(calls.map((call) => call.path)).toEqual(['/api/v1/auth/logout']);
  });

  it('treats only its own three routes as the session’s', () => {
    expect(STAFF_AUTH_ROUTES.test('/api/v1/auth/refresh')).toBe(true);
    expect(STAFF_AUTH_ROUTES.test('/api/v1/auth/me')).toBe(false);
  });
});
