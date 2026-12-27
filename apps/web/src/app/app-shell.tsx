import { type CSSProperties, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useMatches } from 'react-router';
import { useAuthState, useHasPermission } from '@/app/auth-context';
import { CommandPalette } from '@/app/command-palette';
import { navTrail } from '@/app/nav-items';
import { SalesWorkPage } from '@/app/pages';
import { SoonGate } from '@/app/soon-gate';
import { PAGE_WIDTHS, type PageWidth, widthOf } from '@/app/page-width';
import { Sidebar } from '@/app/sidebar';
import { TopBar } from '@/app/top-bar';
import { PrintHost } from '@/features/sales/print-host';
import { AutoPaperPrinter } from '@/features/sales/transfer-papers';
import { useScreenUsage } from '@/features/system/use-screen-usage';
import { NEWS_DIALOG } from '@/lib/features';
import { usePageLoading } from '@/lib/page-loading';
import { rememberRecentPage } from '@/lib/recent-pages';
import { cn } from '@/lib/utils';
import { whenIdle } from '@/lib/when-idle';

/** Every news entry's text comes with it, so it is read after the page; without it nothing is missed. */
const NewsDialog = lazy(() =>
  import('@/features/news/news-pages').then(
    (module) => ({ default: module.NewsDialog }),
    () => ({ default: () => null }),
  ),
);

/**
 * The frame of every signed-in page (ADR-0042, ADR-0114): the top bar with the modules, the page
 * in its route's width (ADR-0066) on the grey canvas, the Ctrl/⌘+K search and the «Бүх цэс»
 * drawer the bar's ⋮⋮ slides in. The shell's only API calls are the bar's bell and the minute's
 * screen counts (ADR-0197).
 */
export function AppShell() {
  const configuredLabel: unknown = import.meta.env.VITE_QA_LABEL;
  const qaLabel = typeof configuredLabel === 'string' ? configuredLabel.trim() : '';
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLAnchorElement>(null);
  const width =
    useMatches()
      .map((match) => widthOf(match.handle))
      .filter((value): value is PageWidth => value !== null)
      .at(-1) ?? 'reading';
  const auth = useAuthState();
  const userId = auth.status === 'authenticated' ? auth.me.id : null;
  const loading = usePageLoading();
  // What the first screen does not need waits until it stands: the news and the boards' code.
  const [settled, setSettled] = useState(false);
  useEffect(() => whenIdle(() => setSettled(true)), []);
  const usesBoards = useHasPermission('sales.orders.read');
  useEffect(() => {
    // The page most tabs live on. Code that does not come now is read when the page is opened.
    if (settled && usesBoards) SalesWorkPage.preload().catch(() => undefined);
  }, [settled, usesBoards]);
  // Which screens are used (ADR-0197): names and seconds only, sent once a minute.
  useScreenUsage();

  useEffect(() => {
    setMenuOpen(false);
    const trail = navTrail(location.pathname);
    if (trail && userId !== null) rememberRecentPage(userId, trail.item.to);
  }, [location.pathname, userId]);

  // Ctrl/⌘+K anywhere opens the search. Matched on the physical key too: with the Mongolian
  // keyboard layout active, `key` is a Cyrillic letter.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.code !== 'KeyK' && event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      setMenuOpen(false);
      setPaletteOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // The drawer: Escape closes it; focus moves into it and back to the menu button.
  useEffect(() => {
    if (!menuOpen) return;
    firstLink.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const button = menuButton.current;
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      button?.focus();
    };
  }, [menuOpen]);

  const openSearch = () => {
    setMenuOpen(false);
    setPaletteOpen(true);
  };

  return (
    <div
      className="flex min-h-svh flex-col bg-canvas bg-[linear-gradient(to_bottom,var(--background),var(--canvas)_18rem)] bg-no-repeat"
      style={qaLabel ? ({ '--qa-banner-height': '2rem' } as CSSProperties) : undefined}
    >
      <TopBar
        qaLabel={qaLabel}
        menuOpen={menuOpen}
        onMenu={() => setMenuOpen((open) => !open)}
        onSearch={openSearch}
        menuButtonRef={menuButton}
      />
      {menuOpen ? (
        <div
          aria-hidden
          className="fixed inset-0 z-40 bg-black/30"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}
      {loading ? (
        <div
          aria-hidden
          className="fixed inset-x-0 top-0 z-50 h-0.5 animate-in bg-primary delay-200 fade-in-0 fill-mode-backwards print:hidden"
        />
      ) : null}
      <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} firstLinkRef={firstLink} />
      <main
        inert={menuOpen || loading ? true : undefined}
        className="min-w-0 flex-1 px-4 pt-5 pb-10 md:px-8 lg:has-data-[slot=document-window]:py-2.5 print:p-0"
      >
        {/* A page whose code is not read yet: the one before it stays until it comes. */}
        <Suspense fallback={null}>
          {/*
           * A new page rises in (`page-enter`): the key is the module and the page (the first two
           * segments), so a record's own moves — /receipts/new → /receipts/12 on the first scan, an
           * order → its detail — keep the page mounted, its typed state and its focus; a changed
           * query (a dialog, a filter) keeps it too.
           */}
          <div
            key={location.pathname.split('/').slice(0, 3).join('/')}
            data-width={width}
            className={cn(PAGE_WIDTHS[width], 'page-enter motion-reduce:animate-none')}
          >
            <SoonGate>
              <Outlet />
            </SoonGate>
          </div>
        </Suspense>
      </main>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      {/* What changed since this user last looked (ADR-0251). */}
      {NEWS_DIALOG && settled ? (
        <Suspense fallback={null}>
          <NewsDialog />
        </Suspense>
      ) : null}
      {/* What a sales screen prints without leaving it (ADR-0404). */}
      <PrintHost />
      {/* The hall movements' papers on the warehouse lead's PC (ADR-0411). */}
      <AutoPaperPrinter />
    </div>
  );
}
