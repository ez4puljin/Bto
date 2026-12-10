import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { SearchField } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatTugrik } from '@/lib/money';
import { problemFromError, unwrap } from '@/lib/problem';
import { OrderStatusBadge } from './order-badges';
import { SALES_KEYS } from './pipelines-api';

/**
 * «Захиалга хайх» (owner 2026-12-08): an order found by its number (or its customer) on every
 * board the user sees, archived ones too; a click opens it, and the page moves to its board.
 */
export function OrderFinder({ onOpen }: { onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        title={t('sales.finder.title')}
        onClick={() => setOpen(true)}
      >
        <Search />
        {t('sales.finder.button')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <FinderBody
            onOpen={(id) => {
              setOpen(false);
              onOpen(id);
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}

function FinderBody({ onOpen }: { onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const api = useApiClient();
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const found = useQuery({
    queryKey: [...SALES_KEYS.orders, 'finder', q],
    enabled: q.length > 0,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/sales-orders', {
          params: { query: { q, archived: 'include', limit: 20 } },
          signal,
        }),
      ).data,
  });
  const rows = q.length > 0 ? (found.data ?? []) : [];
  return (
    <DialogContent size="md" closeLabel={t('common.close')}>
      <DialogHeader>
        <DialogTitle>{t('sales.finder.title')}</DialogTitle>
        <DialogDescription>{t('sales.finder.description')}</DialogDescription>
      </DialogHeader>
      <SearchField
        autoFocus
        className="sm:w-full"
        aria-label={t('sales.finder.placeholder')}
        placeholder={t('sales.finder.placeholder')}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          const first = rows[0];
          if (event.key === 'Enter' && first) onOpen(first.id);
        }}
      />
      <ProblemAlert problem={problemFromError(found.error)} />
      {q.length > 0 && found.isSuccess && rows.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">{t('sales.finder.empty')}</p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="-mx-2 max-h-96 divide-y divide-border overflow-y-auto">
          {rows.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="flex w-full flex-col gap-1 rounded-md px-2 py-2.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onOpen(row.id)}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {row.number ?? t('sales.order.draftNo', { id: row.id })}
                  </span>
                  <OrderStatusBadge status={row.status} />
                  {row.archivedAt ? (
                    <Badge variant="outline">{t('sales.work.archivedBadge')}</Badge>
                  ) : null}
                  {row.total !== null ? (
                    <span className="ml-auto font-mono text-xs">{formatTugrik(row.total)}</span>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">
                  {[row.customerName, row.pipelineName, row.stageName].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </DialogContent>
  );
}
