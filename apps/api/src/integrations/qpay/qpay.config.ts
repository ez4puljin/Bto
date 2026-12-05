import type { QpayConfig } from './qpay.types';

/**
 * QPay's configuration from the environment (ADR-0290): all five values, or null (QPay off). The
 * client secret is a secret like JWT_SECRET: never logged, sent only to QPay.
 */
export function qpayConfigFromEnv(env: {
  QPAY_BASE_URL?: string | undefined;
  QPAY_CLIENT_ID?: string | undefined;
  QPAY_CLIENT_SECRET?: string | undefined;
  QPAY_INVOICE_CODE?: string | undefined;
  QPAY_CALLBACK_BASE_URL?: string | undefined;
}): QpayConfig | null {
  const baseUrl = env.QPAY_BASE_URL?.trim() ?? '';
  const clientId = env.QPAY_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.QPAY_CLIENT_SECRET?.trim() ?? '';
  const invoiceCode = env.QPAY_INVOICE_CODE?.trim() ?? '';
  const callbackBaseUrl = env.QPAY_CALLBACK_BASE_URL?.trim() ?? '';
  if (!baseUrl || !clientId || !clientSecret || !invoiceCode || !callbackBaseUrl) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    clientId,
    clientSecret,
    invoiceCode,
    callbackBaseUrl: callbackBaseUrl.replace(/\/+$/, ''),
  };
}
