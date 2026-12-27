import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import type { PrinterHealth } from './printing-api';

const TONES: Record<PrinterHealth, 'success' | 'warning' | 'destructive' | 'secondary'> = {
  ok: 'success',
  no_paper: 'warning',
  printer_error: 'warning',
  printer_off: 'destructive',
  offline: 'destructive',
  disabled: 'secondary',
  none: 'secondary',
};

/** How a printer stands (ADR-0410 #4), or the given words in its colour; what to do on hover. */
export function PrinterHealthBadge({
  health,
  children,
}: {
  health: PrinterHealth;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Badge
      variant={TONES[health]}
      title={health === 'ok' || health === 'none' ? undefined : t(`printing.healthHints.${health}`)}
    >
      {children ?? t(`printing.health.${health}`)}
    </Badge>
  );
}
