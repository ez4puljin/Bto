import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadForNewVersion } from './new-version';
import { reportWork } from './unfinished-work';

const reload = vi.fn();
let script: HTMLScriptElement;
const servesBuild = (name: string) => script.setAttribute('src', `/assets/main-${name}.js`);
const serverIs = (ok: boolean) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => (ok ? Promise.resolve(new Response(null)) : Promise.reject(new TypeError('away')))),
  );
const missing = () => reloadForNewVersion(window.location.pathname, reload);

describe('a page whose code is gone from the server', () => {
  beforeEach(() => {
    script = document.head.appendChild(document.createElement('script'));
    script.type = 'module';
    servesBuild('old');
    serverIs(true);
    reload.mockClear();
  });
  afterEach(() => {
    script.remove();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reloads the tab once; the same build coming back is not reloaded again, however late', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await missing()).toBe(true);
    vi.advanceTimersByTime(3_600_000);
    expect(await missing()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads for the next update, but never twice within a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await missing()).toBe(true);
    servesBuild('new');
    expect(await missing()).toBe(false);
    vi.advanceTimersByTime(61_000);
    expect(await missing()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('stays when the server is away', async () => {
    serverIs(false);
    expect(await missing()).toBe(false);
  });

  it('stays when the user is on another page by now, so what is typed there is kept', async () => {
    expect(await reloadForNewVersion('/somewhere/else', reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('stays while paper is being printed', async () => {
    document.body.appendChild(document.createElement('div')).setAttribute('data-print-job', 'A4');
    expect(await missing()).toBe(false);
  });

  it('waits for what the user started before, and gives up when it never ends', async () => {
    vi.useFakeTimers();
    let works = true;
    reportWork(() => works);
    const first = missing();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).not.toHaveBeenCalled();
    works = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(await first).toBe(true);

    works = true;
    servesBuild('new');
    const second = missing();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(await second).toBe(false);
    works = false;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stays in a browser that cannot remember that it reloaded', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(await missing()).toBe(false);
  });
});
