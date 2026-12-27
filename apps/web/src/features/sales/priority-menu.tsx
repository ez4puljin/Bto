import {
  isUrgentNow,
  type OrderStatus,
  PREPARED_FOR_STATUSES,
  promiseChoices,
} from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { Flag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { useSalesOrderMutations } from './api';
import { promiseText, useSetsPriority } from './priority';

/** What the order of the work is set on (ADR-0409): a card, a row of the overview, the panel. */
export interface PriorityOrder {
  id: number;
  status: OrderStatus;
  urgent: boolean;
  promisedAt: string | null;
}

/** «Яаралтай» while the order is still prepared. */
export function UrgentBadge({ order }: { order: Pick<PriorityOrder, 'urgent' | 'status'> }) {
  const { t } = useTranslation();
  if (!isUrgentNow(order)) return null;
  return (
    <Badge variant="destructive">
      <Flag aria-hidden />
      {t('sales.priority.urgent')}
    </Badge>
  );
}

/**
 * The flag of an order (ADR-0409): a press opens «Яаралтай» and the hours it may be promised for.
 * Red while the order is urgent. Nothing for those who do not order the work, and none on an order
 * already sold, moved or cancelled.
 */
export function PriorityMenu({
  order,
  title,
  className,
}: {
  order: PriorityOrder;
  /** The order's number, said by the button. */
  title: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const allowed = useSetsPriority();
  const { setPriority } = useSalesOrderMutations();
  if (!allowed || !PREPARED_FOR_STATUSES.includes(order.status)) return null;
  const label = `${t('sales.priority.menu')}: ${title}`;
  const promised = order.promisedAt === null ? null : Date.parse(order.promisedAt);
  const choices = promiseChoices(businessDate());
  const save = (change: Partial<Pick<PriorityOrder, 'urgent' | 'promisedAt'>>) =>
    setPriority.mutate(
      {
        id: order.id,
        body: { urgent: order.urgent, promisedAt: order.promisedAt, ...change },
      },
      {
        onSuccess: () => toast.success(t('sales.priority.saved')),
        onError: () => toast.warning(t('sales.priority.failed')),
      },
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn(
            'size-7 text-muted-foreground touch:size-11',
            order.urgent && 'text-destructive',
            className,
          )}
          disabled={setPriority.isPending}
          aria-label={label}
          title={label}
        >
          <Flag className={cn(order.urgent && 'fill-current')} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuCheckboxItem
          checked={order.urgent}
          onCheckedChange={(urgent) => save({ urgent })}
        >
          {t('sales.priority.urgent')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>
          {order.promisedAt === null
            ? t('sales.priority.promised')
            : t('sales.priority.promisedAt', { at: promiseText(order.promisedAt) })}
        </DropdownMenuLabel>
        {choices.map((choice) => (
          <DropdownMenuCheckboxItem
            key={choice.key}
            checked={choice.at.getTime() === promised}
            onCheckedChange={() => save({ promisedAt: choice.at.toISOString() })}
          >
            {t(`sales.priority.choices.${choice.key}`)}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuCheckboxItem
          checked={promised === null}
          onCheckedChange={() => save({ promisedAt: null })}
        >
          {t('sales.priority.none')}
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
