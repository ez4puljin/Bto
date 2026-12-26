import { ChevronRight, Gauge, PanelLeftClose } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PipelineCount } from './pipeline-count';
import type { SalesBoard } from './pipelines-api';
import { pipelinesByKind } from './pipeline-kinds';

/**
 * The left panel of the warehouse sales page (ADR-0057 #7): the boards, each with the pipelines
 * the user sees and how many of their orders are not finished (ADR-0404), the current one marked.
 * Every board stands open until it is folded, so any pipeline is one press away. Inside a board
 * the pipelines stand in two groups, «Борлуулалтын самбар» (sales) and «Хөдөлгөөний самбар»
 * (transfers to the halls). Whoever may see the overview (ADR-0388) has it above the boards. Wide
 * screens only; the others choose in the header.
 */
export function WorkPanel({
  boards,
  pipelineId,
  counts,
  onNear,
  onChoose,
  onHide,
  onOverview,
  className,
}: {
  boards: readonly SalesBoard[];
  pipelineId: number | null;
  counts: ReadonlyMap<number, number>;
  /** The pointer has reached a pipeline: it is read ahead. */
  onNear: (pipelineId: number) => void;
  onChoose: (pipelineId: number) => void;
  onHide: () => void;
  /** Opens «Бэлтгэлийн хяналт»; undefined for a user without its right. */
  onOverview?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <nav
      aria-label={t('sales.work.panel')}
      className={cn('w-60 shrink-0 rounded-xl border border-border bg-card p-2', className)}
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t('sales.work.boards')}
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('sales.work.hidePanel')}
          onClick={onHide}
        >
          <PanelLeftClose />
        </Button>
      </div>
      {onOverview ? (
        <button
          type="button"
          className="mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-accent touch:min-h-11"
          onClick={onOverview}
        >
          <Gauge aria-hidden className="size-4 shrink-0" />
          {t('sales.overview.title')}
        </button>
      ) : null}
      <ul className="flex flex-col gap-0.5">
        {boards.map((board) => {
          const open = !folded.has(board.id);
          return (
            <li key={board.id}>
              <button
                type="button"
                aria-expanded={open}
                className="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-accent"
                onClick={() => toggle(board.id)}
              >
                <ChevronRight
                  aria-hidden
                  className={cn('size-4 shrink-0 transition-transform', open && 'rotate-90')}
                />
                <span className="truncate">{board.name}</span>
              </button>
              {open ? (
                <div className="mt-0.5 ml-5 flex flex-col gap-1.5">
                  {pipelinesByKind(board.pipelines).map((group) => (
                    <div key={group.kind} className="flex flex-col gap-0.5">
                      <h3 className="px-2 pt-1 text-xs font-medium text-muted-foreground">
                        {t(`sales.work.kinds.${group.kind}`)}
                      </h3>
                      <ul className="flex flex-col gap-0.5">
                        {group.pipelines.map((pipeline) => {
                          const current = pipeline.id === pipelineId;
                          return (
                            <li key={pipeline.id}>
                              <button
                                type="button"
                                aria-current={current ? 'page' : undefined}
                                title={pipeline.name}
                                className={cn(
                                  'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent touch:min-h-11',
                                  current && 'bg-secondary font-medium text-secondary-foreground',
                                )}
                                onPointerEnter={() => onNear(pipeline.id)}
                                onFocus={() => onNear(pipeline.id)}
                                onClick={() => onChoose(pipeline.id)}
                              >
                                <span className="min-w-0 flex-1 truncate">{pipeline.name}</span>
                                <PipelineCount count={counts.get(pipeline.id) ?? 0} />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
