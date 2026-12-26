import { PosapiClient } from './posapi.client';
import { TaxpayerClient } from './taxpayer.client';
import type { EdgeConfig } from '../config/edge-env';

/** The tax office's lookup as a fake fetch: a path answers its `data`. */
function client(answers: Record<string, unknown>) {
  const calls: string[] = [];
  const config = { get: () => 'https://lookup.test' } as unknown as EdgeConfig;
  jest.spyOn(global, 'fetch').mockImplementation((input) => {
    const url = input as URL;
    const key = decodeURIComponent(`${url.pathname}${url.search}`);
    calls.push(key);
    return Promise.resolve(
      new Response(JSON.stringify({ data: answers[key] ?? null }), { status: 200 }),
    );
  });
  return { taxpayers: new TaxpayerClient(config), calls };
}

describe('the buyer of a VAT receipt at the till', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });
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

describe('online lookup failure', () => {
  const config = {
    get: (key: string) => (key === 'EBARIMT_PROVIDER' ? 'posapi' : 'https://lookup.test'),
  } as unknown as EdgeConfig;
  const tin = '10000000001';
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('resolves the registration first and only then falls back on a server error', async () => {
    const local = jest
      .spyOn(PosapiClient.prototype, 'knownCustomer')
      .mockResolvedValue({ name: 'Local', vatPayer: true });
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: tin })))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(new TaxpayerClient(config).lookup('1111111')).resolves.toEqual({
      tin,
      name: 'Local',
      vatPayer: true,
    });
    expect(local).toHaveBeenCalledWith(tin);
  });
  it('keeps the service error when PosAPI is unavailable or has no reliable match', async () => {
    jest
      .spyOn(PosapiClient.prototype, 'knownCustomer')
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('down'));
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    const taxpayers = new TaxpayerClient(config);
    await expect(taxpayers.lookup(tin)).rejects.toMatchObject({
      code: 'EBARIMT_LOOKUP_UNAVAILABLE',
    });
    await expect(taxpayers.lookup(tin)).rejects.toMatchObject({
      code: 'EBARIMT_LOOKUP_UNAVAILABLE',
    });
  });
  it('never substitutes local details for a negative, unresolved registration or outage', async () => {
    const local = jest.spyOn(PosapiClient.prototype, 'knownCustomer');
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('{"data":null}', { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockRejectedValueOnce(new Error('offline'));
    const client = new TaxpayerClient(config);
    await expect(client.lookup(tin)).rejects.toMatchObject({ code: 'EBARIMT_TAXPAYER_NOT_FOUND' });
    await expect(client.lookup('1111111')).rejects.toMatchObject({
      code: 'EBARIMT_LOOKUP_UNAVAILABLE',
    });
    await expect(client.lookup(tin)).rejects.toMatchObject({ code: 'EBARIMT_LOOKUP_UNAVAILABLE' });
    expect(local).not.toHaveBeenCalled();
  });
});
