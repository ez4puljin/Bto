import { Inject, Injectable } from '@nestjs/common';
import { QpayClient } from './qpay.client';
import { QPAY_CONFIG, QPAY_FETCH } from './qpay.tokens';
import { type QpayConfig, QpayError, type QpayFetch } from './qpay.types';

/**
 * QPay at the supermarket till (ADR-0290). One client for the process, so its token is kept once.
 * Only `pos-qpay-flow.service.ts` injects it and calls QPay between transactions (TX_GUARD).
 * Without the five QPAY_* values it is off: `client()` throws NOT_CONFIGURED.
 */
@Injectable()
export class QpayGateway {
  private readonly qpay: QpayClient | null;
  private readonly settings: QpayConfig | null;

  constructor(
    @Inject(QPAY_CONFIG) config: QpayConfig | null,
    @Inject(QPAY_FETCH) fetchFn: QpayFetch,
  ) {
    this.settings = config;
    this.qpay = config ? new QpayClient(config, fetchFn) : null;
  }

  get enabled(): boolean {
    return this.qpay !== null;
  }

  /** The public base QPay calls back on; null when QPay is off. */
  get callbackBaseUrl(): string | null {
    return this.settings?.callbackBaseUrl ?? null;
  }

  client(): QpayClient {
    if (!this.qpay) throw new QpayError('NOT_CONFIGURED', 'QPay is not configured');
    return this.qpay;
  }
}
