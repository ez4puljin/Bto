import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Component, type ReactNode, Suspense } from 'react';
import { createMemoryRouter, Link } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { describe, expect, it, vi } from 'vitest';
import { lazyPage } from '@/app/lazy-page';
import { usePageLoading } from '@/lib/page-loading';

const { reloadForNewVersion } = vi.hoisted(() => ({ reloadForNewVersion: vi.fn() }));
vi.mock('@/lib/new-version', () => ({ reloadForNewVersion }));

function Stock({ kind }: { kind?: string }) {
  return <p>{`stock ${kind ?? 'all'}`}</p>;
}
const settle = (work: () => void) =>
  act(() => {
    work();
    return Promise.resolve();
  });

/** A module the test hands over, or refuses, when it wants to. */
function slowModule() {
  let resolve: (module: { Stock: typeof Stock }) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const load = vi.fn(
    () =>
      new Promise<{ Stock: typeof Stock }>((yes, no) => {
        resolve = yes;
        reject = no;
      }),
  );
  return {
    load,
    comes: () => settle(() => resolve({ Stock })),
    fails: () => settle(() => reject(new Error('gone'))),
  };
}
const Loading = () => (usePageLoading() ? <p>{'loading'}</p> : null);

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render = () => (this.state.failed ? <p>{'failed'}</p> : this.props.children);
}

describe('lazyPage', () => {
  it('keeps the page before it on the screen until its code comes, then renders it', async () => {
    const module = slowModule();
    const StockPage = lazyPage(module.load, 'Stock');
    const router = createMemoryRouter([
      { path: '/', element: <Link to="/stock">{'open'}</Link> },
      { path: '/stock', element: <StockPage kind="low" /> },
    ]);
    render(
      <Suspense fallback={<p>{'fallback'}</p>}>
        <Loading />
        <RouterProvider router={router} />
      </Suspense>,
    );
    expect(module.load).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('link', { name: 'open' }));
    expect(screen.getByRole('link', { name: 'open' })).toBeInTheDocument();
    expect(await screen.findByText('loading')).toBeInTheDocument();
    expect(screen.queryByText('fallback')).toBeNull();
    await module.comes();
    expect(await screen.findByText('stock low')).toBeInTheDocument();
    expect(screen.queryByText('loading')).toBeNull();
    expect(module.load).toHaveBeenCalledTimes(1);
  });

  it('renders at the first look when its code was read before', async () => {
    const StockPage = lazyPage(() => Promise.resolve({ Stock }), 'Stock');
    await StockPage.preload();
    render(<StockPage />);
    expect(screen.getByText('stock all')).toBeInTheDocument();
  });

  it('asks for a reload when an opened page does not come, never for one read ahead', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const module = slowModule();
    const StockPage = lazyPage(module.load, 'Stock');
    const ahead = StockPage.preload().catch(() => 'refused');
    await module.fails();
    expect(await ahead).toBe('refused');
    expect(reloadForNewVersion).not.toHaveBeenCalled();

    reloadForNewVersion.mockResolvedValue(false);
    render(
      <Boundary>
        <Suspense fallback={null}>
          <StockPage />
        </Suspense>
      </Boundary>,
    );
    await settle(() => undefined);
    await module.fails();
    expect(await screen.findByText('failed')).toBeInTheDocument();
    expect(reloadForNewVersion).toHaveBeenCalledExactlyOnceWith(window.location.pathname);
  });
});
