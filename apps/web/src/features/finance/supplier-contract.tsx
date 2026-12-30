import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LockKeyhole, Plus, Trash2 } from 'lucide-react';
import type { components } from '@tugeel/api-client';
import { businessDate } from '@tugeel/shared/time';
import { Decimal } from '@tugeel/shared/money';
import { useApiClient } from '@/app/api-client-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogTrigger,
} from '@/components/ui/dialog';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { problemFromError, unwrap } from '@/lib/problem';
import { formatTugrik } from '@/lib/money';

type Rules = components['schemas']['SupplierTermsDto'];
type Panel = components['schemas']['ContractPanelDto'];
type Item = Panel['items'][number];
type Selection = Rules['products'][number];
const url = '/api/v1/supplier-balances/{supplierId}/contract';
const valid = (s: string) => /^(?:100(?:\.0{1,2})?|(?:0|[1-9]\d?)(?:\.\d{1,2})?)$/.test(s);
const pct = (s: string) => s.trim().replace(',', '.').replace(/%$/, '');
const initial = (): Rules => ({
  revision: 0,
  enabled: false,
  rate: '0',
  start: businessDate(),
  end: '',
  groups: [],
  products: [],
});
const sorted = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b, 'mn'));
function rateOf(rules: Rules, p?: Selection) {
  return p?.rate || (p?.group ? rules.groups[p.group - 1]?.rate : rules.rate) || '0';
}

export function SupplierContract({ supplierId, name }: { supplierId: number; name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <LockKeyhole />
          {t('finance.contract.title')}
        </Button>
      </DialogTrigger>
      {open && <ContractWindow key={supplierId} supplierId={supplierId} name={name} />}
    </Dialog>
  );
}

function ContractWindow({ supplierId, name }: { supplierId: number; name: string }) {
  const { t } = useTranslation();
  const api = useApiClient();
  const params = { path: { supplierId } };
  const [draft, setDraft] = useState<Rules | null>(null);
  const [tab, setTab] = useState<'setup' | 'report' | 'history' | 'backfill'>('setup');
  const panel = useQuery({
    queryKey: ['supplier-contract', supplierId],
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => unwrap(await api.GET(url, { params, signal })),
  });
  const save = useMutation({
    gcTime: 0,
    mutationFn: async (body: Rules) => unwrap(await api.PUT(url, { params, body })),
    onSuccess: async (updated) => {
      await panel.refetch();
      setDraft(null);
      if (updated.enabled) setTab('backfill');
    },
  });
  const data = panel.data;
  const saved = save.data ?? data?.history[0]?.rules ?? initial();
  const linked = new Set(data?.items.map((p) => p.id));
  const active = saved.products.filter((p) => linked.has(p.productId));
  const removed = saved.products.length - active.length;
  const rules = draft ?? { ...saved, products: active };
  const invalid =
    !rules.start ||
    (rules.end !== '' && rules.end < rules.start) ||
    !valid(rules.rate) ||
    rules.groups.some((g) => !g.name.trim() || !valid(g.rate)) ||
    new Set(rules.groups.map((g) => g.name.trim().toLowerCase())).size !== rules.groups.length ||
    rules.products.some((p) => p.rate !== '' && !valid(p.rate));
  return (
    <DialogContent size="2xl" dirty={!!draft}>
      <DialogHeader>
        <DialogTitle>
          {t('finance.contract.title')} · {name}
        </DialogTitle>
        <DialogDescription>{t('finance.contract.notice')}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-1 border-b pb-2">
        {(['setup', 'backfill', 'report', 'history'] as const).map((k) => (
          <Button
            key={k}
            size="sm"
            variant={k === tab ? 'secondary' : 'ghost'}
            aria-pressed={k === tab}
            disabled={save.isPending || (k === 'backfill' && (!!draft || !saved.enabled))}
            onClick={() => setTab(k)}
          >
            {t(`finance.contract.${k}`)}
          </Button>
        ))}
      </div>
      {panel.isLoading && t('finance.contract.loading')}
      <ProblemAlert problem={problemFromError(panel.error)} onRetry={panel.refetch} />
      {data && tab === 'setup' && (
        <>
          <fieldset className="min-w-0 space-y-4" disabled={save.isPending}>
            {removed > 0 && (
              <p role="status">{t('finance.contract.removed', { count: removed })}</p>
            )}
            <Editor items={data.items} rules={rules} onChange={setDraft} />
          </fieldset>
          <ProblemAlert problem={problemFromError(save.error)} />
          <div className="sticky bottom-0 flex items-center justify-between gap-4 border-t bg-popover pt-3">
            <div role="status" className={invalid ? 'text-destructive' : 'text-muted-foreground'}>
              {invalid
                ? t('finance.contract.invalid')
                : draft
                  ? t('finance.contract.modified')
                  : save.isSuccess
                    ? t('finance.contract.saved')
                    : t('finance.contract.scope')}
            </div>
            <Button
              onClick={() => save.mutate(rules)}
              disabled={!draft || invalid || save.isPending}
            >
              {t('finance.contract.save')}
            </Button>
          </div>
        </>
      )}
      {data && tab === 'backfill' && !draft && saved.enabled && (
        <Backfill supplierId={supplierId} rules={saved} />
      )}
      {data && tab === 'report' && <Report bills={data.bills} />}
      {data && tab === 'history' && <History data={data} />}
    </DialogContent>
  );
}

function Rate({
  value,
  label,
  onChange,
  inherit = false,
}: {
  value: string;
  label: string;
  onChange: (next: string) => void;
  inherit?: boolean;
}) {
  return (
    <div className="relative w-24">
      <Input
        className="h-9 pr-6 text-right tabular-nums"
        aria-label={label}
        inputMode="decimal"
        autoComplete="off"
        placeholder={inherit ? '—' : '0'}
        value={value}
        aria-invalid={!(inherit && value === '') && !valid(value)}
        onChange={(e) => onChange(pct(e.target.value))}
      />
      <span className="pointer-events-none absolute right-2 top-2 text-muted-foreground">%</span>
    </div>
  );
}

function Editor({
  items,
  rules,
  onChange,
}: {
  items: Item[];
  rules: Rules;
  onChange: (next: Rules) => void;
}) {
  const { t } = useTranslation();
  const patch = (part: Partial<Rules>) => onChange({ ...rules, ...part });
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('');
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(60);
  const [selected, setSelected] = useState(new Set<number>());
  const [batch, setBatch] = useState('');
  const [group, setGroup] = useState(0);
  const [paste, setPaste] = useState('');
  const [bad, setBad] = useState(0);
  const byId = new Map(rules.products.map((p) => [p.productId, p]));
  const rows = items.filter(
    (item) =>
      (!cat || item.category === cat) &&
      (filter === '' ||
        (filter === 'unset' ? !byId.has(item.id) : byId.get(item.id)?.group === Number(filter))) &&
      (item.sku + ' ' + item.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  function assign(ids: Iterable<number>, change: Partial<Selection>) {
    const next = new Map(byId);
    for (const productId of ids) {
      const updated = { productId, group: 0, rate: '', ...next.get(productId), ...change };
      if (updated.group || updated.rate !== '') next.set(productId, updated);
      else next.delete(productId);
    }
    patch({ products: [...next.values()] });
  }
  function importRates() {
    const bySku = new Map(items.map((item) => [item.sku, item.id]));
    const next = new Map(byId);
    const seen = new Set<number>();
    for (const [i, line] of paste.trim().split(/\r?\n/).entries()) {
      const parts = line.split('\t');
      const id = bySku.get(parts[0]?.trim() ?? '');
      const rate = pct(parts[1] ?? '');
      if (parts.length !== 2 || !id || seen.has(id) || !valid(rate)) {
        setBad(i + 1);
        return;
      }
      seen.add(id);
      next.set(id, { productId: id, group: next.get(id)?.group ?? 0, rate });
    }
    patch({ products: [...next.values()] });
    setPaste('');
    setBad(0);
  }
  function changeGroup(index: number, change: Partial<Rules['groups'][number]>) {
    patch({ groups: rules.groups.map((g, i) => (i === index ? { ...g, ...change } : g)) });
  }
  function removeGroup(index: number) {
    patch({
      groups: rules.groups.filter((_, i) => i !== index),
      products: rules.products
        .map((p) => ({
          ...p,
          group: p.group === index + 1 ? 0 : p.group > index + 1 ? p.group - 1 : p.group,
        }))
        .filter((p) => p.group || p.rate !== ''),
    });
    setGroup(0);
    setFilter('');
    setSelected(new Set());
  }
  function toggle(ids: number[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    setSelected(next);
  }
  const options = rules.groups.map((g, i) => (
    <option key={i} value={i + 1}>
      {g.name} · {g.rate}%
    </option>
  ));
  const noGroup = <option value={0}>{t('finance.contract.none')}</option>;
  const checkLabel = t('finance.contract.selected');
  return (
    <>
      <div className="rounded-xl bg-muted/50 p-3">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 font-semibold">
            <input
              className="size-4"
              type="checkbox"
              checked={rules.enabled}
              onChange={(e) => patch({ enabled: e.target.checked })}
            />
            {t('finance.contract.enabled')}
          </label>
          <label className="flex items-center gap-2">
            {t('finance.contract.base')}
            <Rate
              label={t('finance.contract.base')}
              value={rules.rate}
              onChange={(rate) => patch({ rate })}
            />
          </label>
          <label className="flex items-center gap-2">
            {t('finance.contract.start')}
            <Input
              type="date"
              className="h-9 w-40"
              value={rules.start}
              onChange={(e) => patch({ start: e.target.value })}
            />
          </label>
          <label className="flex items-center gap-2">
            {t('finance.contract.end')}
            <Input
              type="date"
              className="h-9 w-40"
              value={rules.end}
              onChange={(e) => patch({ end: e.target.value })}
            />
          </label>
        </div>
        <p className="mt-2 text-muted-foreground">{t('finance.contract.policy')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <strong>{t('finance.contract.groups')}</strong>
        {rules.groups.map((g, i) => (
          <div key={i} className="flex items-center gap-1">
            <Input
              className="h-9 w-40"
              maxLength={70}
              placeholder={t('finance.contract.name')}
              aria-label={t('finance.contract.name')}
              value={g.name}
              onChange={(e) => changeGroup(i, { name: e.target.value })}
            />
            <Rate
              label={t('finance.contract.rate') + ' ' + g.name}
              value={g.rate}
              onChange={(rate) => changeGroup(i, { rate })}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('finance.contract.remove') + ' ' + g.name}
              onClick={() => removeGroup(i)}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={rules.groups.length >= 200}
          onClick={() => patch({ groups: [...rules.groups, { name: '', rate: '0' }] })}
        >
          <Plus />
          {t('finance.contract.newGroup')}
        </Button>
      </div>
      <div className="space-y-2 border-t pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <strong>
            {t('finance.contract.products')} · {rows.length}
          </strong>
          <Input
            type="search"
            className="h-9 w-52"
            placeholder={t('finance.contract.search')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(new Set());
            }}
          />
          <NativeSelect
            className="h-9 w-48"
            aria-label={t('finance.contract.category')}
            value={cat}
            onChange={(e) => {
              setCat(e.target.value);
              setSelected(new Set());
            }}
          >
            <option value="">{t('finance.contract.category')}</option>
            {sorted(items.map((p) => p.category))
              .filter(Boolean)
              .map((c) => (
                <option key={c}>{c}</option>
              ))}
          </NativeSelect>
          <NativeSelect
            className="h-9 w-52"
            aria-label={t('finance.contract.groups')}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSelected(new Set());
            }}
          >
            <option value="">{t('finance.contract.all')}</option>
            <option value="unset">{t('finance.contract.unset')}</option>
            {options}
          </NativeSelect>
        </div>
        <p className="text-muted-foreground">{t('finance.contract.hint')}</p>
        <details>
          <summary className="cursor-pointer text-link">{t('finance.contract.import')}</summary>
          <textarea
            className="my-2 block w-full rounded-lg border p-2"
            placeholder={t('finance.contract.paste')}
            value={paste}
            onChange={(e) => {
              setPaste(e.target.value);
              setBad(0);
            }}
          />
          <Button size="sm" variant="outline" disabled={!paste.trim()} onClick={importRates}>
            {t('finance.contract.apply')}
          </Button>
          {bad > 0 && (
            <span role="alert" className="ml-3 text-destructive">
              {t('finance.contract.badPaste')} {bad}
            </span>
          )}
        </details>
        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-secondary p-2">
            <strong>
              {checkLabel} · {selected.size}
            </strong>
            <NativeSelect
              className="h-9 w-40"
              aria-label={t('finance.contract.setGroup')}
              value={group}
              onChange={(e) => setGroup(Number(e.target.value))}
            >
              {noGroup}
              {options}
            </NativeSelect>
            <Button
              size="sm"
              onClick={() => {
                assign(selected, { group });
                setSelected(new Set());
              }}
            >
              {t('finance.contract.setGroup')}
            </Button>
            <Rate value={batch} label={t('finance.contract.rate')} onChange={setBatch} />
            <Button
              size="sm"
              disabled={!valid(batch)}
              onClick={() => {
                assign(selected, { rate: batch });
                setSelected(new Set());
              }}
            >
              {t('finance.contract.setRate')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                assign(selected, { rate: '' });
                setSelected(new Set());
              }}
            >
              {t('finance.contract.clearRate')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t('finance.contract.reset')}
            </Button>
          </div>
        )}
        <div className="max-h-[41svh] overflow-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                <th className="p-3">
                  <input
                    type="checkbox"
                    aria-label={t('finance.contract.all')}
                    checked={rows.length > 0 && rows.every((p) => selected.has(p.id))}
                    onChange={(e) =>
                      toggle(
                        rows.map((p) => p.id),
                        e.target.checked,
                      )
                    }
                  />
                </th>
                <th>{t('finance.contract.products')}</th>
                <th>{t('finance.contract.groups')}</th>
                <th>{t('finance.contract.specific')}</th>
                <th className="pr-3 text-right">{t('finance.contract.effective')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((item) => {
                const p = byId.get(item.id);
                return (
                  <tr key={item.id} className="border-t hover:bg-muted/40">
                    <td className="w-10 p-3">
                      <input
                        type="checkbox"
                        checked={selected.has(item.id)}
                        aria-label={item.sku}
                        onChange={(e) => toggle([item.id], e.target.checked)}
                      />
                    </td>
                    <td className="min-w-48 pr-3">
                      <span className="mr-2 text-muted-foreground">{item.sku}</span>
                      {item.name}
                    </td>
                    <td className="w-60 py-1 pr-3">
                      <NativeSelect
                        className="h-9 min-w-36"
                        aria-label={t('finance.contract.groups') + ' ' + item.sku}
                        value={p?.group ?? 0}
                        onChange={(e) => assign([item.id], { group: Number(e.target.value) })}
                      >
                        {noGroup}
                        {options}
                      </NativeSelect>
                    </td>
                    <td className="w-36">
                      <Rate
                        label={t('finance.contract.specific') + ' ' + item.sku}
                        value={p?.rate ?? ''}
                        inherit
                        onChange={(rate) => assign([item.id], { rate })}
                      />
                    </td>
                    <td className="w-36 pr-3 text-right font-semibold tabular-nums">
                      {rateOf(rules, p)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && <p className="p-5 text-center">{t('finance.contract.empty')}</p>}
          {rows.length > limit && (
            <Button variant="ghost" className="w-full" onClick={() => setLimit(limit + 60)}>
              {t('finance.contract.more')}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
function Report({ bills }: { bills: Panel['bills'] }) {
  const { t } = useTranslation();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const rows = bills.filter((b) => (!from || b.date >= from) && (!to || b.date <= to));
  const fields = ['gross', 'discount', 'net'] as const;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <label>
          {t('finance.contract.start')}
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          {t('finance.contract.end')}
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {rows.length === 0 ? (
        <p className="py-12 text-center text-muted-foreground">{t('finance.contract.noBills')}</p>
      ) : (
        <div className="max-h-[55svh] overflow-auto rounded-xl border">
          <table className="w-full whitespace-nowrap text-left tabular-nums">
            <thead className="sticky top-0 bg-muted">
              <tr>
                {(['date', 'number', 'revision'] as const).map((k) => (
                  <th key={k} className="p-3">
                    {t(`finance.contract.${k}`)}
                  </th>
                ))}
                {fields.map((k) => (
                  <th key={k} className="p-3 text-right">
                    {t(`finance.contract.${k}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.number} className="border-t">
                  <td className="p-3">{b.date}</td>
                  <td className="p-3">{b.number}</td>
                  <td className="p-3">#{b.revision}</td>
                  {fields.map((k) => (
                    <td key={k} className="p-3 text-right">
                      {k === 'discount' && b.manual
                        ? t('finance.contract.manual')
                        : formatTugrik(b[k])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 border-t bg-muted font-semibold">
              <tr>
                <td className="p-3" colSpan={3}>
                  {t('finance.contract.total')} · {rows.length}
                </td>
                {fields.map((k) => (
                  <td className="p-3 text-right" key={k}>
                    {formatTugrik(
                      rows.reduce((total, row) => total.plus(row[k]), new Decimal(0)).toFixed(2),
                    )}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

function History({ data }: { data: Panel }) {
  const { t } = useTranslation();
  const items = new Map(data.items.map((p) => [p.id, p]));
  if (!data.history.length)
    return (
      <p className="py-12 text-center text-muted-foreground">{t('finance.contract.noHistory')}</p>
    );
  return (
    <div className="max-h-[56svh] divide-y overflow-auto">
      {data.history.map(({ savedAt, savedBy, rules }) => (
        <details key={rules.revision} className="py-3">
          <summary className="cursor-pointer">
            #{rules.revision} · {new Date(savedAt).toLocaleString('mn-MN')} ·{' '}
            {t('finance.contract.user')} #{savedBy} ·{' '}
            <strong>{rules.enabled ? rules.rate + '%' : t('finance.contract.inactive')}</strong> ·{' '}
            {t('finance.contract.products')} {rules.products.length}
          </summary>
          <div className="mt-3 space-y-2 pl-5">
            <p>
              {t('finance.contract.valid')} · {rules.start} – {rules.end || '…'}
            </p>
            <p className="font-medium">
              {rules.groups.map((g) => g.name + ' ' + g.rate + '%').join(' · ')}
            </p>
            {rules.products.map((p) => {
              const item = items.get(p.productId);
              return (
                <div key={p.productId} className="grid grid-cols-[1fr_10rem_6rem] border-t py-1">
                  <span>{item ? item.sku + ' · ' + item.name : '#' + p.productId}</span>
                  <span>{rules.groups[p.group - 1]?.name ?? '—'}</span>
                  <strong className="text-right">{rateOf(rules, p)}%</strong>
                </div>
              );
            })}
          </div>
        </details>
      ))}
    </div>
  );
}

function Backfill({ supplierId, rules }: { supplierId: number; rules: Rules }) {
  const api = useApiClient();
  const cache = useQueryClient();
  const { t } = useTranslation();
  const path = '/api/v1/supplier-balances/{supplierId}/contract/backfill';
  const params = { path: { supplierId } };
  const preview = useQuery({
    queryKey: ['supplier-backfill', supplierId, rules.revision],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => unwrap(await api.GET(path, { params, signal })),
  });
  const confirm = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (body: components['schemas']['ContractConfirmationDto']) =>
      unwrap(await api.PUT(path, { params, body })),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['supplier-contract', supplierId] }),
        cache.invalidateQueries({ queryKey: ['finance'] }),
        cache.invalidateQueries({ queryKey: ['books'] }),
        cache.invalidateQueries({ queryKey: ['reports'] }),
      ]);
    },
  });
  if (confirm.data)
    return (
      <p role="status" className="rounded-lg bg-success-soft p-4">
        {t('finance.contract.applied', {
          n: confirm.data.bills.length,
          amount: formatTugrik(confirm.data.total),
        })}
      </p>
    );
  const data = preview.data;
  if (preview.isError)
    return <ProblemAlert problem={problemFromError(preview.error)} onRetry={preview.refetch} />;
  if (!data) return <p>{t('finance.contract.loading')}</p>;
  if (confirm.isError || data.revision !== rules.revision)
    return (
      <div role="alert" className="space-y-3">
        <ProblemAlert problem={problemFromError(confirm.error)} />
        <p>{t('finance.contract.recheck')}</p>
      </div>
    );
  return (
    <div className="space-y-3">
      <div className="rounded-lg bg-muted p-3 text-sm">
        <p className="font-semibold">
          {t('finance.contract.revision')} #{rules.revision} · {rules.start}{' '}
          {rules.end && ' – ' + rules.end}
        </p>
        <p>{t('finance.contract.priorScope')}</p>
      </div>
      {data.bills.length === 0 ? (
        <p role="status">{t('finance.contract.noneDue')}</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm tabular-nums">
              <thead className="bg-muted">
                <tr>
                  {(['date', 'number', 'gross', 'discount', 'net'] as const).map((k, i) => (
                    <th key={k} className={i > 1 ? 'p-2 text-right' : 'p-2'}>
                      {t(`finance.contract.${k}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.bills.map((b) => (
                  <tr key={b.number} className="border-t">
                    <td className="p-2">{b.date}</td>
                    <td className="p-2">{b.number}</td>
                    {(['gross', 'discount', 'net'] as const).map((k) => (
                      <td className="p-2 text-right" key={k}>
                        {formatTugrik(b[k])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-muted-foreground">{t('finance.contract.effect')}</p>
          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-popover py-3">
            <strong>
              {t('finance.contract.previewTotal', {
                n: data.bills.length,
                amount: formatTugrik(data.total),
              })}
            </strong>
            <Button
              type="button"
              disabled={confirm.isPending || preview.isFetching}
              onClick={() => confirm.mutate({ revision: data.revision, token: data.token })}
            >
              {t('finance.contract.confirmPrior')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
