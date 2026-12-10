import { useId } from 'react';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

/**
 * One open/closed setting turned at once (owner 2026-12-08: «Апп», «Зээл»): the name, the state in
 * words and colour, what it means, and the switch. The row tints green while open and red once
 * closed, so the state reads from across the room; without the right the switch is only shown.
 */
export function StatusSwitch(props: {
  label: string;
  checked: boolean;
  onLabel: string;
  offLabel: string;
  hint: string;
  canChange: boolean;
  pending?: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  const hintId = useId();
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-xl px-3.5 py-3 ring-1 transition-colors',
        props.checked
          ? 'bg-success-soft/60 ring-success/20'
          : 'bg-danger-soft/60 ring-destructive/20',
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
          {props.label}
          <span
            className={cn(
              'inline-flex items-center gap-1 text-[0.8125rem] font-semibold',
              props.checked ? 'text-success' : 'text-destructive',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'size-1.5 rounded-full',
                props.checked ? 'bg-success' : 'bg-destructive',
              )}
            />
            {props.checked ? props.onLabel : props.offLabel}
          </span>
        </label>
        <p id={hintId} className="text-xs text-muted-foreground">
          {props.hint}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={hintId}
        checked={props.checked}
        disabled={!props.canChange || props.pending}
        onCheckedChange={props.onChange}
      />
    </div>
  );
}
