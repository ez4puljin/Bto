import type { ApiClient } from '@tugeel/api-client';
import type { StaffLoginAnswer, StaffRefreshAnswer } from './staff-auth';

/**
 * The staff app in a browser (the iPhone's copy at `/m/`, ADR-0301): a browser always sends
 * `Origin`, so the native routes refuse it (ADR-0061 #4). It signs in like the office's web does:
 * the refresh token stays in the httpOnly cookie (same origin), and the session keeps only this
 * marker in its place, so no script on the page can ever read a refresh token.
 */
export const COOKIE_SESSION = 'cookie';

export const STAFF_AUTH_ROUTES = /\/api\/v1\/auth\/(login|refresh|logout)$/;

export async function staffLogin(
  client: ApiClient,
  login: string,
  password: string,
): Promise<StaffLoginAnswer> {
  const answer = await client.POST('/api/v1/auth/login', { body: { login, password } });
  if (!answer.data) return { error: answer.error, response: answer.response };
  return { data: { ...answer.data, refreshToken: COOKIE_SESSION }, response: answer.response };
}

export async function staffRefresh(client: ApiClient, _token: string): Promise<StaffRefreshAnswer> {
  const answer = await client.POST('/api/v1/auth/refresh');
  if (!answer.data) return { error: answer.error, response: answer.response };
  // The cookie was rotated by the answer itself: the marker stays (null keeps the stored one).
  return { data: { ...answer.data, refreshToken: null }, response: answer.response };
}

export function staffLogout(client: ApiClient, _token: string): Promise<unknown> {
  return client.POST('/api/v1/auth/logout');
}
