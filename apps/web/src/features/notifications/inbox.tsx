import { Bell, Megaphone, PackageCheck, PhoneCall, Tags } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatUbMinute, ubTodayDate } from '@/lib/dayjs';
import { formatCount, formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';
import {
  type MyNotice,
  type MyNotification,
  useInboxItems,
  useInboxSummary,
  useMarkInboxRead,
} from './api';

const MAX_SHOWN = 8;

/** One line of the inbox: a running notice or an own notification, newest first. */
type Entry =
  | { kind: 'notice'; at: string; read: boolean; notice: MyNotice }
  | { kind: 'own'; at: string; read: boolean; item: MyNotification };

function entriesOf(notices: readonly MyNotice[], items: readonly MyNotification[]): Entry[] {
  return [
    ...notices.map((notice): Entry => ({
      kind: 'notice',
      at: notice.createdAt,
      read: notice.read,
      notice,
    })),
    ...items.map((item): Entry => ({ kind: 'own', at: item.createdAt, read: item.read, item })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, MAX_SHOWN);
}

function useInbox(itemsEnabled: boolean) {
  const summary = useInboxSummary();
  const items = useInboxItems(itemsEnabled);
  const entries = entriesOf(summary.data?.notices ?? [], items.data?.data ?? []);
  return { unread: summary.data?.unread ?? 0, entries, loaded: summary.isSuccess };
}

function EntryText({ entry }: { entry: Entry }) {
  const { t } = useTranslation();
  if (entry.kind === 'notice') {
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{entry.notice.title}</span>
        <span className="block truncate text-[0.8125rem] text-muted-foreground">
          {t(`notifications.kinds.${entry.notice.kind}`)}
        </span>
      </span>
    );
  }
  const { item } = entry;
  if (item.kind === 'PRICE_CHANGED') {
    const change = item.priceChange;
    const first = change?.changes[0];
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {t('notifications.staffKinds.PRICE_CHANGED')}
        </span>
        <span className="block truncate text-[0.8125rem] text-muted-foreground">
          {change
            ? t('pricing.settings.notificationSummary', {
                number: change.receiptNumber,
                changed: change.changeCount,
                warnings: change.warningCount,
              })
            : t('pricing.settings.receiptChanges')}
        </span>
        {first ? (
          <span className="block truncate text-xs text-muted-foreground">
            {first.name} ·{' '}
            {first.oldBasePrice === null
              ? t('pricing.settings.unknown')
              : formatTugrik(first.oldBasePrice)}{' '}
            → {formatTugrik(first.newBasePrice)}
          </span>
        ) : null}
        {(change?.overwrittenManualCount ?? 0) > 0 ? (
          <span className="block text-xs text-warning">
            {t('pricing.settings.notificationManual', { count: change?.overwrittenManualCount })}
          </span>
        ) : null}
      </span>
    );
  }
  if (item.kind === 'RECEIVING_PRICE') {
    const change = item.receivingPrice;
    const first = change?.changes[0];
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {t('notifications.staffKinds.RECEIVING_PRICE')}
        </span>
        <span className="block truncate text-[0.8125rem] text-muted-foreground">
          {change
            ? t('notifications.receivingPriceLine', {
                supplier: change.supplierName,
                number: change.receiptNumber,
                count: change.changeCount,
              })
            : ''}
        </span>
        {first ? (
          <span className="block truncate text-xs text-muted-foreground">
            {first.productName} · {formatTugrik(first.previousPrice)} →{' '}
            {formatTugrik(first.newPrice)}
          </span>
        ) : null}
      </span>
    );
  }
  if (item.kind === 'PRICE_LABELS') {
    const labels = item.priceLabels;
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {t('notifications.staffKinds.PRICE_LABELS')}
        </span>
        <span className="block text-[0.8125rem] text-muted-foreground">
          {labels
            ? t('notifications.priceLabelsLine', {
                date: labels.date,
                changed: labels.changed,
                pending: labels.pending,
              })
            : ''}
        </span>
      </span>
    );
  }
  if (item.kind === 'PHONE_ORDER') {
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {t('notifications.staffKinds.PHONE_ORDER')}
        </span>
        <span className="block truncate text-[0.8125rem] text-muted-foreground">
          {t('notifications.phoneOrderLine', {
            number: item.orderNumber,
            customer: item.customerName,
          })}
        </span>
      </span>
    );
  }
  if (item.kind === 'PHONE_CALLBACK') {
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {t('notifications.staffKinds.PHONE_CALLBACK')}
        </span>
        <span className="block truncate text-[0.8125rem] text-muted-foreground">
          {item.customerName || item.phone || t('notifications.phoneUnknown')}
        </span>
      </span>
    );
  }
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate font-medium">
        {t('shell.orderSold', { number: item.orderNumber })}
      </span>
      <span className="block truncate text-[0.8125rem] text-muted-foreground">
        {t('shell.orderSoldTo', {
          customer: item.customerName,
          total: item.orderTotal === null ? '' : formatTugrik(item.orderTotal),
        })}
      </span>
    </span>
  );
}

function EntryIcon({ entry }: { entry: Entry }) {
  const Icon =
    entry.kind === 'notice'
      ? Megaphone
      : entry.item.kind === 'PRICE_CHANGED' ||
          entry.item.kind === 'RECEIVING_PRICE' ||
          entry.item.kind === 'PRICE_LABELS'
        ? Tags
        : entry.item.kind === 'ORDER_SOLD'
          ? PackageCheck
          : PhoneCall;
  return (
    <span className="relative grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-link">
      <Icon aria-hidden className="size-4" />
      {entry.read ? null : (
        <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary" />
      )}
    </span>
  );
}

const orderLink = (entry: Entry) => {
  if (entry.kind !== 'own') return null;
  const { item } = entry;
  if (item.kind === 'PRICE_CHANGED') {
    return item.priceChange
      ? `/pricing/settings?receiptId=${item.priceChange.receiptId}`
      : '/pricing/settings';
  }
  if (item.kind === 'RECEIVING_PRICE') {
    return item.receivingPrice
      ? `/pos/receivings?receiving=${item.receivingPrice.receivingId}`
      : '/pos/receivings';
  }
  if (item.kind === 'PRICE_LABELS') {
    return item.priceLabels
      ? `/pricing/changes?from=${item.priceLabels.date}&to=${item.priceLabels.date}&view=pending`
      : '/pricing/changes';
  }
  if (item.kind === 'PHONE_CALLBACK') {
    return item.callId !== null ? `/sales/phone-calls/${item.callId}` : null;
  }
  return item.orderId !== null ? `/sales/orders/${item.orderId}` : null;
};

/**
 * The top bar's 🔔 (ADR-0114): the unread count of the user's inbox (the notices an admin sends and
 * the user's own notifications, ADR-0062 #3), and on opening the newest lines, which are then
 * marked read. A sold order opens its order.
 */
export function InboxBell() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const inbox = useInbox(true);
  const markRead = useMarkInboxRead();

  const onOpenChange = (open: boolean) => {
    if (!open) return;
    const noticeIds = inbox.entries.flatMap((entry) =>
      entry.kind === 'notice' && !entry.read ? [entry.notice.id] : [],
    );
    const notificationIds = inbox.entries.flatMap((entry) =>
      entry.kind === 'own' && !entry.read ? [entry.item.id] : [],
    );
    if (noticeIds.length + notificationIds.length > 0) {
      markRead.mutate({ noticeIds, notificationIds });
    }
  };

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={
            inbox.unread > 0
              ? t('shell.notificationsUnread', { count: inbox.unread })
              : t('shell.notifications')
          }
          title={t('shell.notifications')}
        >
          <Bell />
          {inbox.unread > 0 ? (
            <span
              aria-hidden
              className="absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-destructive px-1 text-[0.625rem] leading-none font-semibold text-primary-foreground"
            >
              {inbox.unread > 99 ? '99+' : formatCount(inbox.unread)}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[min(22rem,calc(100vw-2rem))]">
        <DropdownMenuLabel>{t('shell.notifications')}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {inbox.entries.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">
            {t('shell.noNotifications')}
          </p>
        ) : (
          inbox.entries.map((entry) => {
            const to = orderLink(entry);
            return (
              <DropdownMenuItem
                key={`${entry.kind}-${entry.kind === 'notice' ? entry.notice.id : entry.item.id}`}
                className="items-start gap-2.5 py-2"
                onSelect={to ? () => void navigate(to) : undefined}
              >
                <EntryIcon entry={entry} />
                <EntryText entry={entry} />
              </DropdownMenuItem>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** «09:07» for one that came today, else its month and day, «12-21». */
function formatWhen(iso: string): string {
  const [date = '', time = ''] = formatUbMinute(iso).split(' ');
  return date === ubTodayDate() ? time : date.slice(5);
}

/**
 * The home page's «Мэдэгдэл» card body (ADR-0114): the same newest lines with when each came,
 * read-only.
 */
export function InboxList() {
  const { t } = useTranslation();
  const inbox = useInbox(true);
  if (inbox.entries.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-sm text-muted-foreground">
        {t('shell.noNotifications')}
      </p>
    );
  }
  return (
    // The bell cuts its lines with «…»; here a price must read whole, so they wrap.
    <ul className="[&_.truncate]:whitespace-normal">
      {inbox.entries.slice(0, 6).map((entry) => {
        const to = orderLink(entry);
        const body = (
          <>
            <EntryIcon entry={entry} />
            <EntryText entry={entry} />
            <time
              dateTime={entry.at}
              className="shrink-0 self-start text-xs text-muted-foreground tabular-nums"
            >
              {formatWhen(entry.at)}
            </time>
          </>
        );
        const row = 'flex items-center gap-3 px-4 py-2.5 text-sm';
        return (
          <li
            key={`${entry.kind}-${entry.kind === 'notice' ? entry.notice.id : entry.item.id}`}
            className="border-b border-border/80 last:border-0"
          >
            {to ? (
              <Link to={to} className={cn(row, 'transition-colors hover:bg-accent/70')}>
                {body}
              </Link>
            ) : (
              <div className={row}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
