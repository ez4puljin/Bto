import { ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * A section of a record that opens as its own summary (owner 2026-12-28): the title, the few facts
 * people look for, and «Дэлгэрэнгүй» for the rest. A press anywhere on the head opens it, except on
 * the section's own buttons. What needs a person's attention goes into `notice`, which stays in
 * sight while the section is folded.
 */
export function FoldCard(props: {
  title: string;
  /** What the folded section says: `Fact`s. */
  summary: ReactNode;
  notice?: ReactNode;
  /** The section's own buttons, before «Дэлгэрэнгүй». */
  actions?: ReactNode;
  /** Nothing to unfold: the summary says it all. */
  empty?: boolean;
  /** Given together, the owner of the section opens it too (a form that needs the room). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hidden?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [own, setOwn] = useState(false);
  const open = !props.empty && (props.open ?? own);
  const setOpen = props.onOpenChange ?? setOwn;
  return (
    <Card size="sm" role="region" aria-labelledby={`${ids}-title`} hidden={props.hidden}>
      <CardHeader className="relative flex items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <CardTitle id={`${ids}-title`}>{props.title}</CardTitle>
          {open ? null : (
            <dl className="flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem]">{props.summary}</dl>
          )}
        </div>
        {props.actions ? <div className="relative z-10 shrink-0">{props.actions}</div> : null}
        {props.empty ? null : (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-link after:absolute after:inset-0"
            aria-expanded={open}
            aria-controls={open ? `${ids}-body` : undefined}
            aria-label={t(open ? 'common.hideDetailsOf' : 'common.detailsOf', {
              name: props.title,
            })}
            onClick={() => setOpen(!open)}
          >
            {t(open ? 'common.hideDetails' : 'common.details')}
            <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
          </Button>
        )}
      </CardHeader>
      {props.notice ? (
        <CardContent className="flex flex-col gap-2 empty:hidden">{props.notice}</CardContent>
      ) : null}
      {open ? (
        <CardContent id={`${ids}-body`} className="flex flex-col gap-3">
          {props.children}
        </CardContent>
      ) : null}
    </Card>
  );
}

/** One fact of a folded section: its name, small, and its value. */
export function Fact(props: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{props.label}</dt>
      <dd className={cn('min-w-0 font-medium break-words', props.className)}>{props.children}</dd>
    </div>
  );
}
