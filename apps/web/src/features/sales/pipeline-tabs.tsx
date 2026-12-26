import { Gauge } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { PipelineCount } from './pipeline-count';
import { pipelinesByKind } from './pipeline-kinds';
import type { SalesBoard } from './pipelines-api';

/**
 * Every pipeline one press away, with how many of its orders are not finished (ADR-0404): the
 * page's head while the list on the left is folded, on windows of 1280px and more. The boards'
 * order, the sales and the transfer pipelines of a board apart; «Бэлтгэлийн хяналт» stands first
 * for whoever may see it. A long name takes two lines, then it is cut and whole on hover.
 */
export function PipelineTabs({
  boards,
  current,
  counts,
  onChoose,
  onOverview,
  onNear,
  className,
}: {
  boards: readonly SalesBoard[];
  /** The pipeline shown, or the overview. */
  current: number | 'overview' | null;
  counts: ReadonlyMap<number, number>;
  onChoose: (pipelineId: number) => void;
  /** Opens «Бэлтгэлийн хяналт»; undefined for a user without its right. */
  onOverview?: () => void;
  /** The pointer has reached a pipeline: it is read ahead. */
  onNear: (pipelineId: number) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const tab = (chosen: boolean) =>
    cn(
      'flex min-h-8.5 max-w-56 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg px-1 py-0.5 text-center text-xs leading-tight font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring 2xl:gap-2 2xl:px-2 touch:min-h-11',
      chosen ? 'bg-secondary text-secondary-foreground hover:bg-secondary' : 'text-foreground',
    );
  const groups = boards.flatMap((board) =>
    pipelinesByKind(board.pipelines).map((group) => ({
      key: `${board.id}-${group.kind}`,
      ...group,
    })),
  );
  return (
    <nav aria-label={t('sales.work.boards')} className={cn('flex items-center gap-1', className)}>
      {onOverview ? (
        <button
          type="button"
          aria-current={current === 'overview' ? 'page' : undefined}
          className={tab(current === 'overview')}
          onClick={onOverview}
        >
          <Gauge aria-hidden className="size-4 shrink-0" />
          <span className="line-clamp-2 min-w-0 break-words">{t('sales.overview.title')}</span>
        </button>
      ) : null}
      {groups.map((group, index) => (
        <div
          key={group.key}
          role="group"
          aria-label={t(`sales.work.kinds.${group.kind}`)}
          className={cn(
            'flex min-w-0 gap-1',
            (index > 0 || onOverview) && 'border-l border-border pl-1',
          )}
          // Every tab of the row takes the same share of it, whichever group it stands in.
          style={{ flex: `${group.pipelines.length} 1 0%` }}
        >
          {group.pipelines.map((pipeline) => (
            <button
              key={pipeline.id}
              type="button"
              aria-current={current === pipeline.id ? 'page' : undefined}
              title={pipeline.name}
              className={tab(current === pipeline.id)}
              onPointerEnter={() => onNear(pipeline.id)}
              onFocus={() => onNear(pipeline.id)}
              onClick={() => onChoose(pipeline.id)}
            >
              <span className="line-clamp-2 min-w-0 break-words">{pipeline.name}</span>
              <PipelineCount count={counts.get(pipeline.id) ?? 0} />
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}
