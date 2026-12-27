import { Printer } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { EmptyState, ListTable, TruncateCell } from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbTime } from '@/lib/dayjs';
import { usePrintFormat } from '@/lib/print-format';
import { problemFromError } from '@/lib/problem';
import {
  paperWaits,
  type TransferPaper,
  type TransferPaperState,
  useAutoPapers,
  usePrintPapers,
  useTransferPapers,
  useWaitingPapers,
} from './transfer-papers-api';

const OVERSEE = 'sales.boards.overview';

const TONES: Record<TransferPaperState, 'success' | 'warning' | 'destructive' | 'secondary'> = {
  lead: 'warning',
  no_printer: 'warning',
  not_ready: 'destructive',
  failed: 'destructive',
  late: 'destructive',
  printing: 'secondary',
  printed: 'success',
  taken: 'success',
};

/** In rem: 9 + 7.5 + 8 + 11.5 + 4.5 = 40.5, inside an upright tablet's 41; the time joins on more. */
const COLUMNS: readonly ColumnSpec[] = [
  { key: 'order', kind: 'text', weight: 2, min: 9 },
  { key: 'warehouse', kind: 'text', weight: 2, min: 7.5 },
  { key: 'paper', kind: 'text', min: 8 },
  { key: 'state', kind: 'status', width: 11.5 },
  { key: 'at', kind: 'number', width: 5.5, drop: 1 },
  { key: 'print', kind: 'actions', width: 4.5 },
];

/** The papers of each warehouse, in the order the warehouses first come. */
function byWarehouse(papers: readonly TransferPaper[]) {
  const groups = new Map<number, { id: number; name: string; papers: TransferPaper[] }>();
  for (const paper of papers) {
    const group = groups.get(paper.warehouseId) ?? {
      id: paper.warehouseId,
      name: paper.warehouseName,
      papers: [],
    };
    group.papers.push(paper);
    groups.set(paper.warehouseId, group);
  }
  return [...groups.values()];
}

/**
 * Prints what waits for the warehouse lead's PC by itself (ADR-0411), on the PC where it was switched
 * on and for as long as Bto is open there, whichever page is shown. It stands in the shell beside the
 * `PrintHost`.
 */
export function AutoPaperPrinter() {
  const allowed = useHasPermission(OVERSEE);
  const [auto] = useAutoPapers();
  return allowed && auto ? <AutoPapers /> : null;
}

function AutoPapers() {
  const [format] = usePrintFormat();
  const waiting = useWaitingPapers({ enabled: true, auto: true });
  const { mutate, isPending } = usePrintPapers(format);
  // One answer is printed once: the next one no longer holds what was taken.
  const seen = useRef(0);
  const papers = waiting.data;
  const at = waiting.dataUpdatedAt;
  useEffect(() => {
    if (isPending || !papers || papers.length === 0 || seen.current === at) return;
    seen.current = at;
    // The oldest first: the answer has the newest on top.
    mutate([...papers].reverse());
  }, [papers, at, isPending, mutate]);
  return null;
}

/** Above a board: papers wait and no PC prints them by itself; a press prints a warehouse's. */
export function WaitingPapersStrip() {
  const { t } = useTranslation();
  const allowed = useHasPermission(OVERSEE);
  const [auto] = useAutoPapers();
  const [format] = usePrintFormat();
  const papers = useWaitingPapers({ enabled: allowed && !auto, auto: false }).data ?? [];
  const print = usePrintPapers(format);
  if (!allowed || auto || papers.length === 0) return null;
  return (
    <div
      role="status"
      className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-warning-soft px-3 py-2 text-[0.8125rem]"
    >
      <span className="mr-1 font-medium">
        {t('sales.papers.waiting', { count: papers.length })}
      </span>
      <WarehouseButtons papers={papers} busy={print.isPending} onPrint={print.mutate} />
      <ProblemAlert problem={problemFromError(print.error)} />
    </div>
  );
}

/** A warehouse whose own printer is out: all of its waiting papers here, at one press. */
function WarehouseButtons({
  papers,
  busy,
  onPrint,
}: {
  papers: readonly TransferPaper[];
  busy: boolean;
  onPrint: (papers: readonly TransferPaper[]) => void;
}) {
  const { t } = useTranslation();
  return byWarehouse(papers).map((group) => (
    <Button
      key={group.id}
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => onPrint(group.papers)}
    >
      <Printer />
      {t('sales.papers.printWarehouse', { warehouse: group.name, count: group.papers.length })}
    </Button>
  ));
}

/**
 * «Заалны хөдөлгөөний падаан» on «Бэлтгэлийн хяналт» (ADR-0411): the warehouse lead follows every
 * paper of the open movements — printed at the warehouse, on its way, or waiting for this PC and why —
 * and prints any of them here, one paper or a whole warehouse's.
 */
export function TransferPapersSection({
  onOpenOrder,
}: {
  onOpenOrder: (order: { id: number; number: string | null; pipelineId: number }) => void;
}) {
  const { t } = useTranslation();
  const switchId = useId();
  const [auto, setAuto] = useAutoPapers();
  const [format] = usePrintFormat();
  const list = useTransferPapers();
  const print = usePrintPapers(format);
  // A movement that ended leaves the list, unless a paper of it is still to be printed.
  const papers = (list.data ?? []).filter((paper) => !paper.closed || paperWaits(paper));
  const waiting = papers.filter(paperWaits);
  // What needs a hand stands first.
  const rows = [...waiting, ...papers.filter((paper) => !paperWaits(paper))];
  return (
    <Card className="min-w-0 gap-3 pb-0">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t('sales.papers.title')}
          {papers.length === 0 ? null : waiting.length > 0 ? (
            <Badge variant="warning">{t('sales.papers.waiting', { count: waiting.length })}</Badge>
          ) : (
            <Badge variant="success">{t('sales.papers.allPrinted')}</Badge>
          )}
        </CardTitle>
        <CardDescription>{t('sales.papers.hint')}</CardDescription>
        <CardAction className="flex items-center gap-2">
          <label htmlFor={switchId} className="text-[0.8125rem] font-medium">
            {t('sales.papers.auto')}
          </label>
          <Switch id={switchId} checked={auto} onCheckedChange={setAuto} />
        </CardAction>
      </CardHeader>
      {waiting.length > 0 && !auto ? (
        <div className="flex flex-wrap gap-2 px-4">
          <WarehouseButtons papers={waiting} busy={print.isPending} onPrint={print.mutate} />
        </div>
      ) : null}
      <ProblemAlert
        problem={problemFromError(print.error) ?? problemFromError(list.error)}
        onRetry={() => void list.refetch()}
      />
      <div className="max-h-96 overflow-y-auto border-t border-border/80">
        {list.isPending ? (
          <div aria-hidden className="h-24 animate-pulse bg-fill" />
        ) : rows.length === 0 ? (
          <EmptyState title={t('sales.papers.empty')} />
        ) : (
          <ListTable columns={COLUMNS} aria-label={t('sales.papers.title')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sales.papers.order')}</TableHead>
                <TableHead>{t('sales.overview.warehouse')}</TableHead>
                <TableHead>{t('sales.papers.paper')}</TableHead>
                <TableHead>{t('sales.papers.state')}</TableHead>
                <TableHead className="text-right">{t('sales.papers.at')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((paper) => (
                <PaperRow
                  key={paper.id}
                  paper={paper}
                  busy={print.isPending}
                  onPrint={() => print.mutate([paper])}
                  onOpenOrder={onOpenOrder}
                />
              ))}
            </TableBody>
          </ListTable>
        )}
      </div>
    </Card>
  );
}

function PaperRow({
  paper,
  busy,
  onPrint,
  onOpenOrder,
}: {
  paper: TransferPaper;
  busy: boolean;
  onPrint: () => void;
  onOpenOrder: (order: { id: number; number: string | null; pipelineId: number }) => void;
}) {
  const { t } = useTranslation();
  const { pipelineId, batchId } = paper;
  const number =
    batchId === null
      ? (paper.orderNumber ?? String(paper.orderId))
      : t('sales.batch.title', { id: batchId });
  const label = t(paperWaits(paper) ? 'sales.papers.print' : 'sales.papers.printAgain', { number });
  return (
    <TableRow>
      <TruncateCell text={`${number} ${paper.orderedByName ?? ''}`}>
        <button
          type="button"
          className="block max-w-full truncate font-mono text-link enabled:hover:underline disabled:text-foreground"
          // A batch is opened on its board: it is no one order.
          disabled={pipelineId === null || batchId !== null}
          onClick={() => {
            if (pipelineId !== null) {
              onOpenOrder({ id: paper.orderId, number: paper.orderNumber, pipelineId });
            }
          }}
        >
          {number}
        </button>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {paper.urgent ? <Badge variant="destructive">{t('sales.priority.urgent')}</Badge> : null}
          <span className="truncate">
            {[
              batchId === null
                ? paper.orderedByName
                : t('sales.batch.orders', { count: paper.orders }),
              paper.hallName,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
      </TruncateCell>
      <TruncateCell text={paper.warehouseName} />
      <TruncateCell text={t(`sales.papers.kinds.${paper.kind}`)} />
      <TableCell>
        <Badge variant={TONES[paper.state]}>{t(`sales.papers.states.${paper.state}`)}</Badge>
      </TableCell>
      <TableCell className="text-right font-mono">
        {formatUbTime(paper.printedAt ?? paper.createdAt)}
      </TableCell>
      <TableCell className="text-right">
        <Button
          size="icon-sm"
          variant={paperWaits(paper) ? 'default' : 'outline'}
          aria-label={label}
          title={label}
          disabled={busy}
          onClick={onPrint}
        >
          <Printer />
        </Button>
      </TableCell>
    </TableRow>
  );
}
