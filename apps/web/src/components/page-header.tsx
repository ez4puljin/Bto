import { ChevronRight, Star } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAuthState } from '@/app/auth-context';
import { modulePath, navTrail } from '@/app/nav-items';
import { Button } from '@/components/ui/button';
import { useFavoritePages } from '@/lib/favorite-pages';
import { cn } from '@/lib/utils';

export interface Crumb {
  label: string;
  to?: string;
}

/**
 * The top of every page (ADR-0042): where the page sits (module › group › list, from the menu
 * itself, the module linking to its page, ADR-0114; deeper pages add `crumbs`), the large title
 * with ☆ on a menu page (the top bar's favourites), a meta row (code, status, dates), an optional
 * one-line `description` and the actions.
 * The current page is never a crumb and a crumb that repeats the next one or the title is dropped,
 * so the title text appears once. Also names the browser tab «Title · Bto».
 * `compact` (the reports' paper pages, whose paper carries the visible title as the page's h1):
 * one row of the breadcrumb with ☆ and the actions; the title only names the tab.
 * `dense` (a document window, whose lines should start high): the breadcrumb, a smaller title, the
 * meta and the actions on one row; a `switcher` stands in place of the title.
 */
export function PageHeader({
  title,
  meta,
  actions,
  media,
  titleAction,
  description,
  crumbs = [],
  compact = false,
  dense = false,
  switcher,
}: {
  title: string;
  meta?: ReactNode;
  /** One muted line under the title: what the page is for (never a status or a code). */
  description?: ReactNode;
  actions?: ReactNode;
  /** A picture beside the title (a product's photo). */
  media?: ReactNode;
  /** A small control right after the title (a product's edit pencil). */
  titleAction?: ReactNode;
  crumbs?: readonly Crumb[];
  /** The breadcrumb and the actions on one row, no visible title (the page shows its own). */
  compact?: boolean;
  /** The breadcrumb, a smaller title, the meta and the actions on one row. */
  dense?: boolean;
  /**
   * With `dense`: the page's own switch between what it shows, naming the one shown, in place of
   * the title and the meta (the title stays for screen readers). From 1280px it has the whole row
   * beside the actions, the breadcrumb's too.
   */
  switcher?: ReactNode;
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = `${title} · ${t('app.name')}`;
  }, [title, t]);

  const trail = navTrail(pathname);
  const all: Crumb[] = trail
    ? [
        { label: t(trail.module.label), to: modulePath(trail.module.key) },
        ...(trail.module.groups.length > 1 ? [{ label: t(trail.group.label) }] : []),
        ...(trail.exact ? [] : [{ label: t(trail.item.label), to: trail.item.to }]),
        ...crumbs,
      ]
    : [...crumbs];
  const shown = all.filter(
    (crumb, index) => crumb.label !== (all[index + 1]?.label ?? title) && crumb.label !== title,
  );
  const linked = shown.some((crumb) => crumb.to);

  const items = shown.map((crumb, index) => (
    <li key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1">
      {index > 0 ? <ChevronRight aria-hidden className="size-3.5 shrink-0 opacity-60" /> : null}
      {crumb.to ? (
        <Link to={crumb.to} className="truncate text-link hover:underline">
          {crumb.label}
        </Link>
      ) : (
        <span className="truncate">{crumb.label}</span>
      )}
    </li>
  ));

  if (compact) {
    const listClass = 'flex flex-wrap items-center gap-1 text-[0.8125rem] text-muted-foreground';
    return (
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-1 print:hidden">
          {shown.length > 0 ? (
            linked ? (
              <nav aria-label={t('shell.breadcrumb')}>
                <ol className={listClass}>{items}</ol>
              </nav>
            ) : (
              <ol className={listClass}>{items}</ol>
            )
          ) : null}
          {trail?.exact ? <FavoriteToggle path={trail.item.to} /> : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 print:hidden">{actions}</div>
        ) : null}
      </div>
    );
  }

  if (dense) {
    const listClass = 'flex flex-wrap items-center gap-1 text-[0.8125rem] text-muted-foreground';
    return (
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        {shown.length > 0 ? (
          <div
            className={cn(
              'flex min-w-0 items-center gap-1 print:hidden',
              switcher ? 'xl:hidden' : undefined,
            )}
          >
            {linked ? (
              <nav aria-label={t('shell.breadcrumb')}>
                <ol className={listClass}>{items}</ol>
              </nav>
            ) : (
              <ol className={listClass}>{items}</ol>
            )}
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground opacity-60"
            />
          </div>
        ) : null}
        <h1 className={switcher ? 'sr-only' : 'text-lg leading-tight font-semibold tracking-tight'}>
          {title}
        </h1>
        {switcher ? (
          <div className="min-w-0 xl:flex-1 print:hidden">{switcher}</div>
        ) : (
          <>
            {trail?.exact ? <FavoriteToggle path={trail.item.to} /> : null}
            {meta ? (
              <div className="ml-1.5 flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
                {meta}
              </div>
            ) : null}
          </>
        )}
        {actions ? (
          <div className="ml-auto flex flex-wrap items-center gap-2 print:hidden">{actions}</div>
        ) : null}
      </div>
    );
  }

  // The actions sit on the title's line (ADR-0066), whatever lines follow the title. The
  // description stands under that row at the page's width, so a long line of text never pushes
  // the buttons onto a row of their own (ADR-0201); they move under the title only when it would
  // be left less than 18rem.
  return (
    <div className="mb-4">
      {shown.length > 0 ? (
        linked ? (
          <nav aria-label={t('shell.breadcrumb')} className="mb-1 print:hidden">
            <ol className="flex flex-wrap items-center gap-1 text-[0.8125rem] text-muted-foreground">
              {items}
            </ol>
          </nav>
        ) : (
          <ol className="mb-1 flex flex-wrap items-center gap-1 text-[0.8125rem] text-muted-foreground print:hidden">
            {items}
          </ol>
        )
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-[1_1_18rem] items-center gap-4">
          {media ? <div className="shrink-0">{media}</div> : null}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight text-balance">
                {title}
              </h1>
              {titleAction}
              {trail?.exact ? <FavoriteToggle path={trail.item.to} /> : null}
            </div>
            {meta ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
                {meta}
              </div>
            ) : null}
          </div>
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 print:hidden">{actions}</div>
        ) : null}
      </div>
      {description ? (
        <p className="mt-1 max-w-3xl text-[0.8125rem] text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}

/** ☆ beside a menu page's title: stars it for the top bar's favourites in this browser (ADR-0114). */
function FavoriteToggle({ path }: { path: string }) {
  const { t } = useTranslation();
  const state = useAuthState();
  const { paths, toggle } = useFavoritePages(state.status === 'authenticated' ? state.me.id : null);
  if (state.status !== 'authenticated') return null;
  const starred = paths.includes(path);
  const label = t(starred ? 'shell.removeFavorite' : 'shell.addFavorite');
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={starred}
      title={label}
      className="shrink-0 text-muted-foreground print:hidden"
      onClick={() => toggle(path)}
    >
      <Star className={cn(starred && 'fill-warning text-warning')} />
    </Button>
  );
}
