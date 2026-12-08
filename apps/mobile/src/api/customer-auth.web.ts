import type { ApiClient, components } from '@tugeel/api-client';
import type { CustomerRefreshAnswer, CustomerSignInAnswer } from './customer-auth';
import { COOKIE_SESSION } from './staff-auth.web';

/**
 * «Bto300» in a browser (the stores' copy at `/bto300/`, ADR-0303): a browser always sends `Origin`,
 * so the native routes refuse it (ADR-0061 #4). It uses the browser routes, where the refresh token
 * stays in an httpOnly cookie of its own (same origin, SameSite=Strict) and the session keeps only
 * a marker in its place, so no script on the page can ever read a refresh token.
 */
export const CUSTOMER_AUTH_ROUTES =
  /\/api\/v1\/auth\/customer\/web\/(login|refresh|logout|password\/setup)$/;

type WebSignIn = {
  data?: components['schemas']['CustomerWebLoginResponse'];
  error?: unknown;
  response: Response;
};

function withMarker(answer: WebSignIn): CustomerSignInAnswer {
  if (!answer.data) return { error: answer.error, response: answer.response };
  return {
    data: { ...answer.data, refreshToken: COOKIE_SESSION },
    response: answer.response,
  };
}

export async function customerLogin(
  client: ApiClient,
  phone: string,
  password: string,
): Promise<CustomerSignInAnswer> {
  return withMarker(
    await client.POST('/api/v1/auth/customer/web/login', { body: { phone, password } }),
  );
}

export async function customerSetupPassword(
  client: ApiClient,
  phone: string,
  code: string,
  newPassword: string,
): Promise<CustomerSignInAnswer> {
  return withMarker(
    await client.POST('/api/v1/auth/customer/web/password/setup', {
      body: { phone, code, newPassword },
    }),
  );
}

export async function customerRefresh(
  client: ApiClient,
  _token: string,
): Promise<CustomerRefreshAnswer> {
  const answer = await client.POST('/api/v1/auth/customer/web/refresh');
  if (!answer.data) return { error: answer.error, response: answer.response };
  // The cookie was rotated by the answer itself: the marker stays (null keeps the stored one).
  return { data: { ...answer.data, refreshToken: null }, response: answer.response };
}

export function customerLogout(client: ApiClient, _token: string): Promise<unknown> {
  return client.POST('/api/v1/auth/customer/web/logout');
}
