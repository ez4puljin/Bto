import { type ComponentType, lazy, type LazyExoticComponent, useState } from 'react';
import { reloadForNewVersion } from '@/lib/new-version';
import { countWaiting } from '@/lib/page-loading';

/** A page that did not come may be asked for again after this long, on its next opening. */
const RETRY_MS = 5000;

type AnyPage = ComponentType<Record<string, unknown>>;
export type LazyPage<P> = ComponentType<P> & { preload: () => Promise<void> };

const preloads: (() => Promise<void>)[] = [];

/** Reads every page's code at once: the tests' pages then render at the first look, as built. */
export const preloadAllPages = () => Promise.all(preloads.map((preload) => preload()));

/** A tab told to reload is gone by then, or the user chose to stay in it. */
const GONE_MS = 5000;

/**
 * A page whose code is read when it is first opened. Until it comes, React Router's transition keeps
 * the page before it on the screen; code already read (`preload`, an earlier visit) renders at once.
 */
export function lazyPage<M, K extends keyof M>(
  load: () => Promise<M>,
  name: K,
): LazyPage<M[K] extends ComponentType<infer P> ? P : never> {
  let page: AnyPage | undefined;
  let loading: Promise<AnyPage> | undefined;
  let opened: LazyExoticComponent<AnyPage> | undefined;
  let failedAt: number | undefined;

  const read = () =>
    (loading ??= load().then(
      (module) => (page = module[name] as AnyPage),
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    ));

  const open = async () => {
    // The router has put the new address in the bar before it renders the page.
    const { pathname } = window.location;
    // React is rendering: who shows the wait hears of it right after.
    await Promise.resolve();
    countWaiting(1);
    try {
      return { default: await read() };
    } catch (error) {
      // The tab is reloading: neither a page nor an error is shown on the way out. The browser may
      // have asked about unsent work, and the user stayed: then the error page has its own button.
      if (await reloadForNewVersion(pathname)) {
        await new Promise((resolve) => window.setTimeout(resolve, GONE_MS));
      }
      failedAt = Date.now();
      throw error;
    } finally {
      countWaiting(-1);
    }
  };

  const choose = () => {
    if (page) return page;
    if (!opened || (failedAt !== undefined && Date.now() - failedAt > RETRY_MS)) {
      failedAt = undefined;
      opened = lazy(open);
    }
    return opened;
  };

  function Page(props: Record<string, unknown>) {
    // Chosen once: a page on the screen keeps its state when its code turns out to be read.
    const [Shown] = useState(choose);
    return <Shown {...props} />;
  }
  Page.preload = async () => {
    await read();
  };
  preloads.push(Page.preload);
  return Page as unknown as LazyPage<M[K] extends ComponentType<infer P> ? P : never>;
}
