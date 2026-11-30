import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const TONES = {
  primary: 'bg-secondary text-primary',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  neutral: 'bg-fill text-muted-foreground',
} as const;

/**
 * One headline figure above a list (2026-11-30 refresh): an icon in a tinted square, the label, the
 * figure large in tabular digits with an optional `progress` bar beside it, and an optional line
 * under it. A row of
 * them sits in `StatGrid`, which lays itself out by its own width.
 */
export function StatCard(props: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  tone?: keyof typeof TONES;
  hint?: ReactNode;
  /**
   * A bar under the figure: the percent filled, already within 0–100 (`progressSoft`: a second,
   * paler bar under it). Undefined: no bar.
   */
  progress?: string | number | null;
  progressSoft?: string | number | null;
  className?: string;
}) {
  const Icon = props.icon;
  return (
    <section
      aria-label={props.label}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl bg-card px-4 py-3.5 shadow-card ring-1 ring-black/[0.06]',
        props.className,
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className={cn(
            'grid size-8 shrink-0 place-items-center rounded-lg',
            TONES[props.tone ?? 'primary'],
          )}
        >
          <Icon className="size-4" />
        </span>
        <span className="truncate text-[0.8125rem] font-medium text-muted-foreground">
          {props.label}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <p className="truncate font-mono text-[1.375rem] leading-tight font-semibold tracking-tight">
          {props.value}
        </p>
        {props.progress !== undefined ? (
          <span
            aria-hidden
            className="relative h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-fill"
          >
            {props.progressSoft != null ? (
              <span
                className="absolute inset-y-0 left-0 rounded-full bg-primary/30"
                style={{ width: `${props.progressSoft}%` }}
              />
            ) : null}
            {props.progress != null ? (
              <span
                className="absolute inset-y-0 left-0 rounded-full bg-primary"
                style={{ width: `${props.progress}%` }}
              />
            ) : null}
          </span>
        ) : null}
      </div>
      {props.hint ? <p className="truncate text-xs text-muted-foreground">{props.hint}</p> : null}
    </section>
  );
}

/** A row of `StatCard`s: four across on a wide page, two on a tablet, one in a narrow box. */
export function StatGrid(props: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('@container mb-4', props.className)}>
      <div className="grid grid-cols-1 gap-3 @md:grid-cols-2 @4xl:grid-cols-4">
        {props.children}
      </div>
    </div>
  );
}
