import { Inject, Injectable } from '@nestjs/common';
import type { EbarimtApiEnvironment } from '@tugeel/shared/ebarimt-check';
import { findTaxpayer, type TaxpayerLookup } from '@tugeel/shared/taxpayer';
import { EbarimtApiClient, EbarimtTokenCache } from './ebarimt-api.client';
import { EBARIMT_FETCH, EBARIMT_HOSTS } from './ebarimt.tokens';
import {
  type EbarimtApiAccount,
  EbarimtApiError,
  type EbarimtFetch,
  type EbarimtHosts,
} from './ebarimt.types';

/** The public taxpayer lookup answers fast; a person waits on it. */
const LOOKUP_TIMEOUT_MS = 5_000;
/** A buyer found once is not asked again for this long (the move checks it again). */
const LOOKUP_CACHE_MS = 10 * 60_000;

/**
 * e-Barimt's purchases service for one pull (ADR-0228): a fresh client per call, so a changed
 * connection works at once; the tokens are kept here until they end.
 */
@Injectable()
export class EbarimtApiGateway {
  private readonly tokens = new EbarimtTokenCache();
  private readonly found = new Map<string, { at: number; lookup: TaxpayerLookup }>();

  constructor(
    @Inject(EBARIMT_FETCH) private readonly fetchFn: EbarimtFetch,
    @Inject(EBARIMT_HOSTS)
    private readonly hosts: Readonly<Record<EbarimtApiEnvironment, EbarimtHosts>>,
  ) {}

  clientFor(account: EbarimtApiAccount): EbarimtApiClient {
    return new EbarimtApiClient(
      account,
      this.hosts[account.environment],
      this.fetchFn,
      this.tokens,
    );
  }

  /**
   * A buyer of a VAT receipt on the tax office's public lookup (`findTaxpayer`, the same rule the
   * till's edge uses): reachable only from Mongolian addresses, which the centre on the store PC
   * has. Throws `EbarimtApiError` UNREACHABLE when the lookup cannot be reached.
   */
  async lookupTaxpayer(input: string): Promise<TaxpayerLookup> {
    const key = input.trim().toUpperCase();
    const cached = this.found.get(key);
    if (cached && Date.now() - cached.at < LOOKUP_CACHE_MS) return cached.lookup;
    const lookup = await findTaxpayer(input, (path) => this.lookupGet(path));
    if (lookup.ok) this.found.set(key, { at: Date.now(), lookup });
    return lookup;
  }

  private async lookupGet(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(new URL(path, this.hosts.PRODUCTION.api).toString(), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      });
    } catch (error) {
      throw new EbarimtApiError('UNREACHABLE', 'the taxpayer lookup cannot be reached', {
        detail: error instanceof Error ? error.name : null,
      });
    }
    const body: unknown = await response.json().catch(() => null);
    if (response.status >= 500 || !body || typeof body !== 'object') {
      throw new EbarimtApiError('UNREACHABLE', `the taxpayer lookup answered ${response.status}`, {
        status: response.status,
      });
    }
    return (body as { data?: unknown }).data ?? null;
  }
}
