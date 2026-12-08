import { TaxpayerClient } from './taxpayer.client';
import type { EdgeConfig } from '../config/edge-env';

/** The tax office's lookup as a fake fetch: a path answers its `data`. */
function client(answers: Record<string, unknown>) {
  const calls: string[] = [];
  const config = { get: () => 'https://lookup.test' } as unknown as EdgeConfig;
  global.fetch = ((url: URL) => {
    const key = decodeURIComponent(`${url.pathname}${url.search}`);
    calls.push(key);
    return Promise.resolve(
      new Response(JSON.stringify({ data: answers[key] ?? null }), { status: 200 }),
    );
  }) as typeof fetch;
  return { taxpayers: new TaxpayerClient(config), calls };
}

describe('the buyer of a VAT receipt at the till', () => {
  it('finds a citizen by the registration number (owner 2026-12-08, МЮ91101217)', async () => {
    const { taxpayers, calls } = client({
      '/api/info/check/getTinInfo?regNo=МЮ91101217': 150000000001,
      '/api/info/check/getInfo?tin=150000000001': { name: 'Бат', found: true, vatPayer: false },
    });
    await expect(taxpayers.lookup(' мю 91101217 ')).resolves.toEqual({
      tin: '150000000001',
      name: 'Бат',
      vatPayer: false,
    });
    expect(calls).toHaveLength(2);
  });

  it('still finds a company by its 7 digits', async () => {
    const { taxpayers } = client({
      '/api/info/check/getTinInfo?regNo=5317878': 10000000002,
      '/api/info/check/getInfo?tin=10000000002': { name: 'Компани ХХК', vatPayer: true },
    });
    await expect(taxpayers.lookup('5317878')).resolves.toMatchObject({ name: 'Компани ХХК' });
  });

  it('refuses a number of no known shape', async () => {
    const { taxpayers } = client({});
    await expect(taxpayers.lookup('АБВ123')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
