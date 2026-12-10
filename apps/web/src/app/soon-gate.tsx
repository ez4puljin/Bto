import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { useIsAdmin } from '@/app/auth-context';
import { isLocked, navTrail } from '@/app/nav-items';
import { ComingSoonPage } from '@/components/coming-soon';

/**
 * The pages on hold («Тун удахгүй», the shelves — owner 2026-12-10) open to the admin only: anyone
 * else who reaches one by its address, a recent page or a link sees the «Тун удахгүй» notice.
 */
export function SoonGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const admin = useIsAdmin();
  const trail = navTrail(pathname);
  if (trail && isLocked(trail.item, admin)) {
    return <ComingSoonPage title={t(trail.item.label)} hint={t('common.binsSoonPage')} />;
  }
  return children;
}
