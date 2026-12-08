import type { ApiClient, components } from '@tugeel/api-client';

/**
 * How the staff app signs in, refreshes and signs out. On a phone (this file): the native routes
 * `/auth/mobile/*`, the refresh token in the JSON body and in the phone's secure storage (ADR-0061 #4).
 * In a browser (`staff-auth.web.ts`, the iPhone's copy at `/m/`, ADR-0301): the office's cookie routes.
 */
export type StaffLoginAnswer = {
  data?: components['schemas']['MobileLoginResponse'];
  error?: unknown;
  response: Response;
};

export type StaffRefreshAnswer = {
  data?: components['schemas']['MobileTokens'];
  error?: unknown;
  response: Response;
};

/** The session's own calls: never refreshed or retried on a 401. */
export const STAFF_AUTH_ROUTES = /\/api\/v1\/auth\/mobile\/(login|refresh|logout)$/;

export function staffLogin(
  client: ApiClient,
  login: string,
  password: string,
): Promise<StaffLoginAnswer> {
  return client.POST('/api/v1/auth/mobile/login', { body: { login, password } });
}

export function staffRefresh(client: ApiClient, refreshToken: string): Promise<StaffRefreshAnswer> {
  return client.POST('/api/v1/auth/mobile/refresh', { body: { refreshToken } });
}

export function staffLogout(client: ApiClient, refreshToken: string): Promise<unknown> {
  return client.POST('/api/v1/auth/mobile/logout', { body: { refreshToken } });
}
