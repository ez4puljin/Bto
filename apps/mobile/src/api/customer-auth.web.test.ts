import { createApiClient } from '@tugeel/api-client';
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_AUTH_ROUTES,
  customerLogin,
  customerLogout,
  customerRefresh,
  customerSetupPassword,
} from './customer-auth.web';
import { COOKIE_SESSION } from './staff-auth.web';

const SERVER = 'https://bto.example';
const TOKENS = {
  accessToken: 'at-1',
  accessTokenExpiresAt: '2026-12-08T10:15:00.000Z',
  sessionExpiresAt: '2027-03-08T10:00:00.000Z',
};
const ACCOUNT = {
  id: 4,
  customerId: 12,
  phone: '+97699112233',
  sessionStartedAt: '2026-12-08T10:00:00.000Z',
  sessionExpiresAt: '2027-03-08T10:00:00.000Z',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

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

/** «Bto300» in a browser (ADR-0303): the cookie routes, never a refresh token in a body. */
describe('«Bto300» in a browser (ADR-0303)', () => {
  it('signs in on the browser route and keeps only a marker in place of the refresh token', async () => {
    const { client, calls } = setup({
      '/api/v1/auth/customer/web/login': () => json(200, { ...TOKENS, account: ACCOUNT }),
    });
    const answer = await customerLogin(client, '99112233', 'secret-99');
    expect(calls).toEqual([
      {
        path: '/api/v1/auth/customer/web/login',
        body: JSON.stringify({ phone: '99112233', password: 'secret-99' }),
      },
    ]);
    expect(answer.data?.refreshToken).toBe(COOKIE_SESSION);
    expect(answer.data?.account.id).toBe(4);
  });

  it('sets the password with the office code on the browser route', async () => {
    const { client, calls } = setup({
      '/api/v1/auth/customer/web/password/setup': () => json(200, { ...TOKENS, account: ACCOUNT }),
    });
    const answer = await customerSetupPassword(client, '99112233', 'AAAAA-BBBBB', 'shine-nuuts-9');
    expect(calls[0]?.path).toBe('/api/v1/auth/customer/web/password/setup');
    expect(answer.data?.refreshToken).toBe(COOKIE_SESSION);
  });

  it('passes a refused sign-in on as it came', async () => {
    const { client } = setup({
      '/api/v1/auth/customer/web/login': () => json(401, { code: 'INVALID_CREDENTIALS' }),
    });
    const answer = await customerLogin(client, '99112233', 'wrong');
    expect(answer.data).toBeUndefined();
    expect(answer.response.status).toBe(401);
  });

  it('refreshes and signs out through the cookie alone', async () => {
    const { client, calls } = setup({
      '/api/v1/auth/customer/web/refresh': () => json(200, TOKENS),
      '/api/v1/auth/customer/web/logout': () => new Response(null, { status: 204 }),
    });
    const answer = await customerRefresh(client, COOKIE_SESSION);
    expect(answer.data).toEqual({ ...TOKENS, refreshToken: null });
    await customerLogout(client, COOKIE_SESSION);
    expect(calls).toEqual([
      { path: '/api/v1/auth/customer/web/refresh', body: '' },
      { path: '/api/v1/auth/customer/web/logout', body: '' },
    ]);
  });

  it('treats only its own routes as the session’s', () => {
    expect(CUSTOMER_AUTH_ROUTES.test('/api/v1/auth/customer/web/refresh')).toBe(true);
    expect(CUSTOMER_AUTH_ROUTES.test('/api/v1/auth/customer/refresh')).toBe(false);
    expect(CUSTOMER_AUTH_ROUTES.test('/api/v1/customer-app/me')).toBe(false);
  });
});
