import { ExternalLink, History, Printer } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { TransferBoardData } from './transfer-board-api';
import { useTransferPapers } from './transfer-papers-api';
import {
  cellView,
  DOCUMENT_PARAMS,
  DOCUMENTS_WINDOW,
  inWindow,
  narrowBoard,
  ordersOn,
  TRANSFER_WINDOWS,
  type TransferFilters,
  type TransferWindow,
  windowParam,
} from './transfer-rows';

const TAB =
  'flex min-h-10 min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-xl border px-3 py-1 text-center text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11';
const CHOSEN = 'border-primary bg-secondary text-secondary-foreground';
const OTHER = 'border-border bg-card text-foreground hover:bg-accent';

/**
 * «Ачилт» and «Яаралтай» (owner 2026-12-28): the main load and the urgent orders are run in windows
 * of their own. Each has its address, so both may stand open side by side, on two screens too. A tab
 * tells what waits in the window that is not looked at: its orders, and its papers no printer took.
 * Beside them the documents of the days gone by (ADR-0432).
 */
export function TransferWindows({
  board,
  filters,
  current,
  onChoose,
}: {
  board: TransferBoardData | undefined;
  filters: TransferFilters;
  current: TransferWindow | typeof DOCUMENTS_WINDOW;
  onChoose: (window: TransferWindow) => void;
}) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const oversees = useHasPermission('sales.boards.overview');
  const papers = useTransferPapers({ enabled: oversees }).data;
  const { hall, author, q } = filters;
  const windows = useMemo(
    () =>
      TRANSFER_WINDOWS.map((window) => {
        const shown = board && narrowBoard(inWindow(board, window), { hall, author, q });
        return {
          window,
          orders: shown ? ordersOn(shown) : 0,
          unprinted: shown
            ? [...shown.open, ...shown.doneToday].reduce(
                (sum, row) =>
                  sum +
                  row.cells.reduce(
                    (own, cell) => own + cellView(row, cell, papers ?? []).waiting.length,
                    0,
                  ),
                0,
              )
            : 0,
        };
      }),
    [board, hall, author, q, papers],
  );
  /** The other window beside this one; the open order stays where it is. */
  const addressOf = (window: TransferWindow | typeof DOCUMENTS_WINDOW) => {
    const next = new URLSearchParams(params);
    for (const key of ['order', 'tab', 'new', 'stage', ...DOCUMENT_PARAMS]) next.delete(key);
    next.set('view', 'board');
    next.set('window', windowParam(window));
    return `/sales/boards?${next.toString()}`;
  };
  const other = current === 'LOAD' ? 'URGENT' : 'LOAD';

  return (
    <div className="mb-2 flex items-center gap-2">
      <nav
        aria-label={t('sales.transferBoard.windows.label')}
        className="grid min-w-0 flex-1 grid-cols-3 gap-2 sm:max-w-2xl"
      >
        {windows.map(({ window, orders, unprinted }) => {
          const chosen = window === current;
          return (
            <Link
              key={window}
              to={addressOf(window)}
              replace
              aria-current={chosen ? 'page' : undefined}
              className={cn(TAB, chosen ? CHOSEN : OTHER)}
              onClick={(event) => {
                // Ctrl or the wheel opens the other one in a window of its own: this one stays.
                if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                onChoose(window);
              }}
            >
              {t(`sales.transferBoard.windows.${window}`)}
              <Badge variant={window === 'URGENT' && orders > 0 ? 'destructive' : 'secondary'}>
                {orders}
              </Badge>
              {unprinted > 0 ? (
                <Badge variant="warning">
                  <Printer aria-hidden />
                  {t('sales.transferBoard.windows.unprinted', { count: unprinted })}
                </Badge>
              ) : null}
            </Link>
          );
        })}
        <Link
          to={addressOf(DOCUMENTS_WINDOW)}
          replace
          aria-current={current === DOCUMENTS_WINDOW ? 'page' : undefined}
          className={cn(TAB, current === DOCUMENTS_WINDOW ? CHOSEN : OTHER)}
        >
          <History className="size-4 max-sm:hidden" aria-hidden />
          {t('sales.transferDocuments.window')}
        </Link>
      </nav>
      <Button asChild variant="outline" size="sm">
        <Link
          to={addressOf(other)}
          target="_blank"
          rel="noreferrer"
          aria-label={t('sales.transferBoard.windows.apart', {
            name: t(`sales.transferBoard.windows.${other}`),
          })}
          title={t('sales.transferBoard.windows.apart', {
            name: t(`sales.transferBoard.windows.${other}`),
          })}
        >
          <ExternalLink />
          <span className="max-lg:sr-only">
            {t('sales.transferBoard.windows.apart', {
              name: t(`sales.transferBoard.windows.${other}`),
            })}
          </span>
        </Link>
      </Button>
    </div>
  );
}
