import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('../config/build-id', () => ({ BUILD_ID: 'b1' }));
vi.mock('../device/storage', () => ({
  userKey: (name: string, server: string, id: number) => `${name}:${server}:${id}`,
  readJson: (key: string) => Promise.resolve(JSON.parse(disk.get(key) ?? 'null') as unknown),
  writeJson: (key: string, value: unknown) => {
    if (value === null) disk.delete(key);
    else disk.set(key, JSON.stringify(value));
    return Promise.resolve();
  },
}));

import {
  forgetKeptQueries,
  keepQueries,
  keptOf,
  keptRank,
  restoreKeptQueries,
} from './kept-queries';

const SERVER = 'https://shop.example';
const HOME = ['customer', 'products', 'home'];

beforeEach(() => disk.clear());

describe('what «Оргил» keeps for the time the server is away', () => {
  it('never keeps money, a quote, the chat or a count', () => {
    for (const key of [
      ['customer', 'balance'],
      ['customer', 'invoices', 1],
      ['customer', 'statement'],
      ['customer', 'quote', []],
      ['customer', 'credit', '1'],
      ['customer', 'chat'],
      ['customer', 'products', 'count'],
      ['customer', 'orders', 'count'],
      ['staff', 'products'],
    ]) {
      expect(keptRank(key), key.join('/')).toBeNull();
    }
  });

  it('keeps the basics before the lists when there is no room for all', () => {
    const client = new QueryClient();
    client.setQueryData(['customer', 'products', 'list', 'a'], 'x'.repeat(5_000));
    client.setQueryData(['customer', 'me'], { name: 'Номин' });
    client.setQueryData(['customer', 'balance'], { due: '1.00' });
    expect(keptOf(client, 3_000).map((one) => one.queryKey)).toEqual([['customer', 'me']]);
    expect(keptOf(client)).toHaveLength(2);
  });

  it('keeps only the first pages of a long list', () => {
    const client = new QueryClient();
    const pages = Array.from({ length: 9 }, (_, index) => ({ data: [index] }));
    client.setQueryData(['customer', 'products', 'list'], {
      pages,
      pageParams: pages.map(() => null),
    });
    const data = keptOf(client)[0]?.state.data as { pages: unknown[]; pageParams: unknown[] };
    expect([data.pages.length, data.pageParams.length]).toEqual([5, 5]);
  });

  it('comes back for the same account and build, and is gone at «Гарах»', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const stop = keepQueries(client, SERVER, 1);
    client.setQueryData(HOME, { today: '2026-12-25' });
    await vi.advanceTimersByTimeAsync(5_000);
    stop();
    vi.useRealTimers();

    const again = new QueryClient();
    await restoreKeptQueries(again, SERVER, 1);
    expect(again.getQueryData(HOME)).toEqual({ today: '2026-12-25' });
    const other = new QueryClient();
    await restoreKeptQueries(other, SERVER, 2);
    expect(other.getQueryData(HOME)).toBeUndefined();

    const key = `kept:${SERVER}:1`;
    disk.set(key, (disk.get(key) ?? '').replace('"build":"b1"', '"build":"b0"'));
    const updated = new QueryClient();
    await restoreKeptQueries(updated, SERVER, 1);
    expect(updated.getQueryData(HOME)).toBeUndefined();

    await forgetKeptQueries(SERVER, 1);
    expect(disk.size).toBe(0);
  });
});
