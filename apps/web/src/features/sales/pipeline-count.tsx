import { useTranslation } from 'react-i18next';

/** How many orders of a pipeline are not finished (ADR-0404); nothing while there is none. */
export function PipelineCount({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  const hint = t('sales.work.unfinished', { count });
  return (
    <span
      title={hint}
      className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-border bg-card px-1 font-mono text-xs leading-none font-semibold text-foreground"
    >
      <span aria-hidden>{count}</span>
      <span className="sr-only">{hint}</span>
    </span>
  );
}
