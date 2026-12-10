import { Building2, Hash, Tag, Truck, User } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The square beside a customer's or a supplier's name (owner 2026-12-08): a company, a citizen or a
 * supplier at a glance, tinted green while active and grey once inactive.
 */
export function PartnerAvatar(props: {
  kind: 'COMPANY' | 'INDIVIDUAL' | 'SUPPLIER';
  active: boolean;
}) {
  const Icon = props.kind === 'INDIVIDUAL' ? User : props.kind === 'SUPPLIER' ? Truck : Building2;
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-14 items-center justify-center rounded-2xl ring-1 ring-black/[0.06]',
        props.active ? 'bg-secondary text-primary' : 'bg-fill text-muted-foreground',
      )}
    >
      <Icon className="size-7" />
    </span>
  );
}

/**
 * The line under a partner's name (owner 2026-12-08: the code, the kind and the badges stood as
 * loose chips of different shapes): the facts first as quiet text with small icons — the code, the
 * kind, the category — then the states as badges, each with its own colour.
 */
export function PartnerMeta(props: {
  code: string;
  codeLabel: string;
  kind?: string;
  category?: string | null;
  badges?: ReactNode;
}) {
  return (
    <>
      <span className="inline-flex items-center gap-1" title={props.codeLabel}>
        <Hash aria-hidden className="size-3.5 opacity-70" />
        <span className="sr-only">{props.codeLabel}</span>
        <span className="font-mono text-foreground">{props.code}</span>
      </span>
      {props.kind ? (
        <>
          <Dot />
          <span>{props.kind}</span>
        </>
      ) : null}
      {props.category ? (
        <>
          <Dot />
          <span className="inline-flex min-w-0 items-center gap-1">
            <Tag aria-hidden className="size-3.5 shrink-0 opacity-70" />
            <span className="truncate">{props.category}</span>
          </span>
        </>
      ) : null}
      {props.badges ? (
        <span className="flex flex-wrap items-center gap-1.5 sm:ml-1">{props.badges}</span>
      ) : null}
    </>
  );
}

function Dot() {
  return <span aria-hidden className="size-1 rounded-full bg-muted-foreground/40" />;
}
