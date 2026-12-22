import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useOrganisation } from './api';

/**
 * The organisation at the top of a printed report (ADR-0383): its name, then one small line of the
 * register number, the address and the contacts, whatever «Байгууллагын мэдээлэл» holds. The page
 * waits for `useOrganisation().ready` before it opens the print dialog.
 */
export function CompanyHead({ className }: { className?: string }) {
  const { name } = useOrganisation();
  return (
    <div className={className}>
      <p className="text-[0.8125rem] font-semibold">{name}</p>
      <CompanyContacts className="text-[0.6875rem]" />
    </div>
  );
}

export function CompanyContacts({ className }: { className?: string }) {
  const { t } = useTranslation();
  const org = useOrganisation();
  const line = [
    org.registerNo && t('company.head.registerNo', { value: org.registerNo }),
    org.address,
    org.phone && t('company.head.phone', { value: org.phone }),
    org.email && t('company.head.email', { value: org.email }),
  ]
    .filter(Boolean)
    .join(' · ');
  return line ? (
    <p className={cn('text-muted-foreground print:text-foreground', className)}>{line}</p>
  ) : null;
}
