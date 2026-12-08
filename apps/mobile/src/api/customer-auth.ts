import type { ApiClient, components } from '@tugeel/api-client';

/**
 * How «Bto300» signs in, sets its password, refreshes and signs out. On a phone (this file): the
 * native routes `/auth/customer/*`, the refresh token in the JSON body and in the phone's secure
 * storage (ADR-0079 #3). In a browser (`customer-auth.web.ts`, the stores' copy at `/bto300/`,
 * ADR-0303): the browser routes `/auth/customer/web/*` with an httpOnly cookie.
 */
export type CustomerSignInAnswer = {
  data?: components['schemas']['CustomerLoginResponse'];
  error?: unknown;
  response: Response;
};

export type CustomerRefreshAnswer = {
  data?: components['schemas']['MobileTokens'];
  error?: unknown;
  response: Response;
};

/** The session's own calls: never refreshed or retried on a 401. */
export const CUSTOMER_AUTH_ROUTES =
  /\/api\/v1\/auth\/customer\/(login|refresh|logout|password\/setup)$/;

export function customerLogin(
  client: ApiClient,
  phone: string,
  password: string,
): Promise<CustomerSignInAnswer> {
  return client.POST('/api/v1/auth/customer/login', { body: { phone, password } });
}

export function customerSetupPassword(
  client: ApiClient,
  phone: string,
  code: string,
  newPassword: string,
): Promise<CustomerSignInAnswer> {
  return client.POST('/api/v1/auth/customer/password/setup', {
    body: { phone, code, newPassword },
  });
}

export function customerRefresh(
  client: ApiClient,
  refreshToken: string,
): Promise<CustomerRefreshAnswer> {
  return client.POST('/api/v1/auth/customer/refresh', { body: { refreshToken } });
}

export function customerLogout(client: ApiClient, refreshToken: string): Promise<unknown> {
  return client.POST('/api/v1/auth/customer/logout', { body: { refreshToken } });
}
