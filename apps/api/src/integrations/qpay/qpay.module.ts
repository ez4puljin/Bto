import { Global, Module } from '@nestjs/common';
import { AppConfig } from '../../common/config/app-config';
import { qpayConfigFromEnv } from './qpay.config';
import { QpayGateway } from './qpay.gateway';
import { QPAY_CONFIG, QPAY_FETCH } from './qpay.tokens';
import type { QpayConfig, QpayFetch } from './qpay.types';

export { QPAY_CONFIG, QPAY_FETCH };

/**
 * Imported only by the api's composition root (ADR-0290: neither the worker nor the edge calls
 * QPay). Tests replace QPAY_CONFIG with a fake QPay's address and made-up values: no test reaches
 * QPay.
 */
@Global()
@Module({
  providers: [
    {
      provide: QPAY_FETCH,
      useValue: ((url, init) => fetch(url, init)) satisfies QpayFetch,
    },
    {
      provide: QPAY_CONFIG,
      inject: [AppConfig],
      useFactory: (config: AppConfig): QpayConfig | null =>
        qpayConfigFromEnv({
          QPAY_BASE_URL: config.get('QPAY_BASE_URL'),
          QPAY_CLIENT_ID: config.get('QPAY_CLIENT_ID'),
          QPAY_CLIENT_SECRET: config.get('QPAY_CLIENT_SECRET'),
          QPAY_INVOICE_CODE: config.get('QPAY_INVOICE_CODE'),
          QPAY_CALLBACK_BASE_URL: config.get('QPAY_CALLBACK_BASE_URL'),
        }),
    },
    QpayGateway,
  ],
  exports: [QpayGateway],
})
export class QpayIntegrationModule {}
