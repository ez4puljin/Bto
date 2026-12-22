import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOrganisation } from '@/features/company/api';
import { CompanyHead } from '@/features/company/company-head';
import { cn } from '@/lib/utils';
import { INK } from './print-classes';

// The payroll's papers on A4 across (owner 2026-12-22): one sheet's frame — the organisation, the
// director's approval, the title — then the facts and the signatures at its foot.

export function PaySheet(props: {
  title: string;
  subtitle: string;
  children: ReactNode;
  /** Who signs at the foot of the page. */
  signatures: readonly { role: string; name?: string }[];
}) {
  const { t } = useTranslation();
  const org = useOrganisation();
  return (
    <section
      aria-label={props.title}
      className="mb-8 flex min-h-[186mm] flex-col border-b border-dashed pb-6 leading-snug last:mb-0 last:border-0 last:pb-0 print:mb-0 print:break-after-page print:border-0 print:pb-0 print:last:break-after-auto"
    >
      <header className="flex items-start justify-between gap-8 border-b-2 border-foreground pb-2">
        <CompanyHead className="max-w-[55%]" />
        <div className="w-[92mm] text-[0.6875rem]">
          <p className="font-semibold tracking-wide uppercase">{t('payroll.web.print.approved')}</p>
          <Signature
            className="mt-1.5"
            role={org.directorTitle || t('payroll.web.print.director')}
            name={org.directorName}
          />
          <p className="mt-1.5 text-right">{t('payroll.web.print.dateLine')}</p>
        </div>
      </header>
      <h1 className="mt-2 text-lg font-semibold tracking-tight">{props.title}</h1>
      <p className="text-muted-foreground print:text-foreground">{props.subtitle}</p>
      {props.children}
      <footer className="mt-auto grid grid-cols-2 gap-10 pt-4">
        {props.signatures.map((row) => (
          <Signature key={row.role} role={row.role} name={row.name} />
        ))}
      </footer>
    </section>
  );
}

function Signature(props: { role: string; name?: string; className?: string }) {
  return (
    <p className={cn('flex items-end gap-1.5', props.className)}>
      <span className="shrink-0">{props.role}</span>
      <span className="h-4 flex-1 border-b border-foreground/60" />
      <span aria-hidden>/</span>
      <span
        className={cn(
          'text-center',
          props.name ? 'shrink-0' : 'h-4 flex-1 border-b border-foreground/60',
        )}
      >
        {props.name}
      </span>
      <span aria-hidden>/</span>
    </p>
  );
}

/** The facts under the title in one row; the last one stands out. */
export function FactBand({ facts }: { facts: readonly { label: string; value: string }[] }) {
  return (
    <dl className="mt-2 flex rounded-md border">
      {facts.map((fact, index) => {
        const last = index === facts.length - 1;
        return (
          <div
            key={fact.label}
            className={cn(
              'flex-1 border-l px-2.5 py-1.5 first:border-l-0',
              last && cn(INK, 'rounded-r-md bg-primary text-primary-foreground'),
            )}
          >
            <dt
              className={cn(
                'text-[0.6875rem]',
                last ? 'opacity-90' : 'text-muted-foreground print:text-foreground',
              )}
            >
              {fact.label}
            </dt>
            <dd className="text-sm font-semibold tabular-nums">{fact.value}</dd>
          </div>
        );
      })}
    </dl>
  );
}
