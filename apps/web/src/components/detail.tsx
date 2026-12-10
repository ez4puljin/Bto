import { Pencil } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * A record's card, read first and edited in place (ADR-0042): «Засах» (named «Засах: {title}»)
 * switches it to its form; the form's Cancel or a successful save returns to reading. Entering the
 * form focuses its first field; leaving it gives the focus back to «Засах». Without the right,
 * people only read.
 */
export function DetailCard(props: {
  title: string;
  canEdit: boolean;
  view: ReactNode;
  edit: (close: () => void) => ReactNode;
  /** More buttons beside «Засах» while reading. */
  actions?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);

  useEffect(() => {
    if (editing) {
      body.current
        ?.querySelector<HTMLElement>(
          'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])',
        )
        ?.focus();
    } else if (wasEditing.current) {
      editButton.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  const showActions = !editing && (props.canEdit || props.actions);
  return (
    <Card role="region" aria-labelledby={titleId} className={props.className}>
      <CardHeader>
        <CardTitle id={titleId}>{props.title}</CardTitle>
        {editing ? (
          <CardAction>
            <Badge>{t('common.editing')}</Badge>
          </CardAction>
        ) : null}
        {showActions ? (
          <CardAction className="flex flex-wrap justify-end gap-2">
            {props.actions}
            {props.canEdit ? (
              <Button
                ref={editButton}
                variant="secondary"
                size="sm"
                aria-label={t('common.editRecord', { name: props.title })}
                onClick={() => setEditing(true)}
              >
                <Pencil />
                {t('common.edit')}
              </Button>
            ) : null}
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent ref={body}>
        {editing ? props.edit(() => setEditing(false)) : props.view}
      </CardContent>
    </Card>
  );
}

export interface Field {
  label: string;
  /** null, undefined or '' shows «—». */
  value: ReactNode;
  /** A smaller line under the value (where it came from, a unit). */
  hint?: ReactNode;
  /** Kept for callers; every row already takes the whole width. */
  wide?: boolean;
}

/**
 * The reading side of a DetailCard: label-and-value pairs inside a hairline box. Where its box is
 * at least 36rem wide (a record's main column, a card on a PC screen) the pairs are tiles, the
 * label over the value, as many to a line as fit at 14rem or more (the PC review, 2026-12-11: a
 * label on the left with its value 50rem away and every pair a whole line tall read badly on a
 * 1920px or wider screen, and a long label broke over two lines in its 11rem). Narrower, each
 * pair is a row with the label beside its value. `columns={1}` keeps the rows at every width, for
 * values that run long; `columns` 2 is kept for callers and tiles like the default.
 */
export function FieldList(props: {
  items: readonly Field[];
  title?: string;
  description?: string;
  className?: string;
  columns?: 1 | 2;
}) {
  const { t } = useTranslation();
  const tiles = props.columns !== 1;
  return (
    <section className={cn('@container flex flex-col gap-2', props.className)}>
      {props.title || props.description ? (
        <div className="px-1">
          {props.title ? (
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {props.title}
            </h3>
          ) : null}
          {props.description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{props.description}</p>
          ) : null}
        </div>
      ) : null}
      <dl
        className={cn(
          'grid overflow-hidden rounded-xl border border-border/90',
          tiles && '@min-[36rem]:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]',
        )}
      >
        {props.items.map((item) => (
          <div
            key={item.label}
            className={cn(
              'grid gap-1 border-b border-border/80 px-3.5 py-2.5 last:border-b-0 @md:grid-cols-[11rem_minmax(0,1fr)] @md:gap-4',
              // A tile draws only its bottom line and stands a pixel over the box's foot, so the
              // lines run between the lines of tiles and the box keeps its own edge, however few
              // tiles the last line holds (no vertical lines: an empty end of a line reads as a cell).
              tiles &&
                '@min-[36rem]:-mb-px @min-[36rem]:grid-cols-1 @min-[36rem]:gap-0.5 @min-[36rem]:py-2 @min-[36rem]:last:border-b',
            )}
          >
            <dt
              className={cn(
                'text-[0.8125rem] leading-snug text-muted-foreground',
                tiles && '@min-[36rem]:text-xs',
              )}
            >
              {item.label}
            </dt>
            <div className="min-w-0">
              <dd className="text-sm break-words">
                {item.value === null || item.value === undefined || item.value === ''
                  ? t('common.none')
                  : item.value}
              </dd>
              {item.hint ? (
                <dd className="mt-0.5 text-xs text-muted-foreground">{item.hint}</dd>
              ) : null}
            </div>
          </div>
        ))}
      </dl>
    </section>
  );
}
