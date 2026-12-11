import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DateInput } from '@/components/date-input';
import { cn } from '@/lib/utils';

/**
 * A date range in a filter bar (ADR-0066): one pill «Огноо [from] – [to]» instead of two, so a busy
 * bar keeps one line at 1366px. Tinted while it narrows the list; each date keeps its own name
 * («Эхлэх огноо», «Дуусах огноо») for screen readers and tests, and an empty date clears its end.
 *
 * Owner 2026-12-11 «шууд нэг өдөр сонгох эсвэл date_range оруулдаг байх toggle»: a switch at the
 * end picks «Өдөр» (one date sets both ends) or «Хугацаа» (two dates). It opens on «Өдөр» when
 * both ends are the same day.
 */
export function DateRangeFilter(props: {
  label: string;
  fromLabel: string;
  toLabel: string;
  from: string | undefined;
  to: string | undefined;
  onFrom: (value: string | undefined) => void;
  onTo: (value: string | undefined) => void;
  /** Both ends at once; without it a single day calls `onFrom` and then `onTo`. */
  onRange?: (from: string | undefined, to: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [single, setSingle] = useState(Boolean(props.from) && props.from === props.to);
  const active = Boolean(props.from || props.to);
  const setBoth = (value: string | undefined) => {
    if (props.onRange) {
      props.onRange(value, value);
    } else {
      props.onFrom(value);
      props.onTo(value);
    }
  };
  const choose = (next: boolean) => {
    if (next === single) return;
    setSingle(next);
    if (next && props.from !== props.to) setBoth(props.from ?? props.to);
  };
  return (
    <div
      role="group"
      aria-label={props.label}
      data-active={active ? 'true' : undefined}
      className="group inline-flex h-8.5 max-w-full items-center gap-1 rounded-full border border-border bg-background pl-3 pr-0.5 touch:h-11 text-[0.8125rem] font-medium shadow-control focus-within:border-ring focus-within:ring-1 focus-within:ring-ring hover:bg-accent data-[active=true]:border-transparent data-[active=true]:bg-secondary data-[active=true]:text-secondary-foreground"
    >
      <span className="mr-1 text-muted-foreground group-data-[active=true]:text-secondary-foreground">
        {props.label}
      </span>
      {single ? (
        <DateInput
          variant="bare"
          aria-label={props.label}
          className="pr-1"
          value={props.from}
          onChange={(value) => setBoth(value || undefined)}
        />
      ) : (
        <>
          <DateInput
            variant="bare"
            aria-label={props.fromLabel}
            value={props.from}
            max={props.to}
            onChange={(value) => props.onFrom(value || undefined)}
          />
          <span aria-hidden className="text-muted-foreground">
            –
          </span>
          <DateInput
            variant="bare"
            aria-label={props.toLabel}
            className="pr-1"
            value={props.to}
            min={props.from}
            onChange={(value) => props.onTo(value || undefined)}
          />
        </>
      )}
      <span
        role="radiogroup"
        aria-label={t('common.dateMode.label')}
        className="ml-0.5 inline-flex shrink-0 items-center rounded-full bg-muted p-0.5"
      >
        {[true, false].map((mode) => (
          <button
            key={String(mode)}
            type="button"
            role="radio"
            aria-checked={single === mode}
            onClick={() => choose(mode)}
            className={cn(
              'h-6.5 rounded-full px-2 text-[0.75rem] text-muted-foreground touch:h-10 touch:px-3',
              single === mode && 'bg-background text-foreground shadow-control',
            )}
          >
            {mode ? t('common.dateMode.day') : t('common.dateMode.range')}
          </button>
        ))}
      </span>
    </div>
  );
}
