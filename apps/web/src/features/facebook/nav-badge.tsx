import { useTranslation } from 'react-i18next';
import { formatCount } from '@/lib/money';
import { useFacebookUnread } from './api';

/** The menu entry's badge: how many Facebook conversations hold unread messages (ADR-0276). */
export function FacebookNavBadge() {
  const { t } = useTranslation();
  const unread = useFacebookUnread();
  const count = unread.data?.conversations ?? 0;
  if (count <= 0) return null;
  return (
    <span
      role="status"
      aria-label={t('facebook.inbox.badge', { count })}
      className="ml-auto grid h-4.5 min-w-4.5 place-items-center rounded-full bg-destructive px-1 text-[0.6875rem] leading-none font-semibold text-primary-foreground"
    >
      {count > 99 ? '99+' : formatCount(count)}
    </span>
  );
}
