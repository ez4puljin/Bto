import { Injectable } from '@nestjs/common';
import type { EdgeTaxpayer } from '@tugeel/shared/pos';
import { findTaxpayer, TIN_PATTERN } from '@tugeel/shared/taxpayer';
import { AppError } from '../../common/errors/app-error';
import { EdgeConfig } from '../config/edge-env';
import { PosapiClient } from './posapi.client';

const TIMEOUT_MS = 5_000;
/** A company found once is not looked up again for this long (the sale checks it again). */
const CACHE_MS = 10 * 60_000;

/**
 * A company's name for its B2B receipt (ADR-0065): the tax office's public lookup, reachable only
 * from Mongolian addresses (the store's line). A 7-digit registration number, or a citizen's
 * (2 Cyrillic letters and 8 digits, owner 2026-12-08: a citizen may take a VAT receipt on their
 * own TIN too), is turned into the TIN first. Offline the till makes no company receipts (owner 2026-10-26): the lookup refuses
 * with `EBARIMT_LOOKUP_UNAVAILABLE` and the sale is a citizen's.
 */
@Injectable()
export class TaxpayerClient {
  private readonly cache = new Map<string, { at: number; taxpayer: EdgeTaxpayer }>();

  constructor(
    private readonly config: EdgeConfig,
    private readonly posapi: PosapiClient = new PosapiClient(config),
  ) {}

  /** By a 7-digit registration number, a citizen's registration number or an 11–14 digit TIN. */
  async lookup(input: string): Promise<EdgeTaxpayer> {
    const key = input.trim();
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.taxpayer;
    const found = await findTaxpayer(input, (path) => this.get(path));
    if (!found.ok && found.reason === 'INVALID') {
      throw new AppError(
        'VALIDATION_FAILED',
        'a registration number (7 digits or 2 letters and 8 digits) or a TIN',
        { field: 'no' },
      );
    }
    if (!found.ok) {
      throw new AppError('EBARIMT_TAXPAYER_NOT_FOUND', `no taxpayer ${found.no}`, { no: found.no });
    }
    const taxpayer: EdgeTaxpayer = found.taxpayer;
    const at = Date.now();
    this.cache.set(key, { at, taxpayer });
    this.cache.set(taxpayer.tin, { at, taxpayer });
    return taxpayer;
  }

  /** The lookup's `data`; null when it says it found nothing. */
  private async get(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.config.get('EBARIMT_LOOKUP_URL')), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new AppError('EBARIMT_LOOKUP_UNAVAILABLE', 'the taxpayer lookup cannot be reached', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (response.status >= 500) {
      // An authoritative negative, an unresolved registration or an offline till never qualifies.
      const prefix = '/api/info/check/getInfo?tin=';
      const tin = path.startsWith(prefix) ? path.slice(prefix.length) : '';
      if (TIN_PATTERN.test(tin) && this.config.get('EBARIMT_PROVIDER') === 'posapi') {
        const match = await this.posapi.knownCustomer(tin).catch(() => null);
        if (match) return match;
      }
      throw new AppError('EBARIMT_LOOKUP_UNAVAILABLE', `the lookup answered ${response.status}`);
    }
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      throw new AppError('EBARIMT_LOOKUP_UNAVAILABLE', `the lookup answered ${response.status}`);
    }
    return (body as { data?: unknown }).data ?? null;
  }
}
