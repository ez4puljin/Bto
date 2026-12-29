import { businessDate } from '@tugeel/shared/time';
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { DATE, monthStart } from '../report-helpers';
import type { Precision } from './book-format';

/**
 * A report's prompt kept in the address (`?from&to&…`), so a reload, a link or the back button
 * shows the same report. `ready` once both dates are valid; `apply` replaces every parameter.
 */
/**
 * «Шинэ tab-д» (owner 2026-12-17): the prompt asks that its next `apply` open the report in a new
 * browser tab, the current one staying as it was. One shot: the flag is cleared by that apply.
 */
let nextApplyInNewTab = false;
export function applyNextInNewTab(): void {
  nextApplyInNewTab = true;
}

export function useBookParams() {
  const [search, setSearch] = useSearchParams();
  const from = search.get('from') ?? '';
  const to = search.get('to') ?? '';
  const ready = DATE.test(from) && DATE.test(to) && from <= to;
  const precision: Precision = search.get('p') === '0' ? '0' : '2';
  const apply = useCallback(
    (params: Record<string, string | readonly string[] | number | boolean | null | undefined>) => {
      const next = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value === null || value === undefined || value === '' || value === false) continue;
        if (Array.isArray(value)) for (const item of value) next.append(key, String(item));
        else next.set(key, String(value));
      }
      if (nextApplyInNewTab) {
        nextApplyInNewTab = false;
        window.open(`${window.location.pathname}?${next.toString()}`, '_blank', 'noopener');
        return;
      }
      setSearch(next);
    },
    [setSearch],
  );
  /** Changes some parameters in place (the live conditions; no new history entry). */
  const update = useCallback(
    (params: Record<string, string | readonly string[] | number | null | undefined>) => {
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [key, value] of Object.entries(params)) {
            next.delete(key);
            if (value === null || value === undefined || value === '') continue;
            if (Array.isArray(value)) for (const item of value) next.append(key, String(item));
            else next.set(key, String(value));
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearch],
  );
  return { search, from, to, ready, precision, apply, update };
}

/** Positive whole numbers of a repeated parameter. */
export function idsParam(search: URLSearchParams, key: string): number[] {
  return search
    .getAll(key)
    .filter((value) => /^[1-9]\d{0,14}$/.test(value))
    .map((value) => Number.parseInt(value, 10));
}

export function idParamOf(search: URLSearchParams, key: string): number | undefined {
  return idsParam(search, key)[0];
}

/** A product picked in a prompt: its id and «код - нэр». */
export interface PickedProduct {
  id: number;
  label: string;
}

/** The products of the address: `pr` once per product, its `prn` (the label) in the same place. */
export function pickedProductsOf(search: URLSearchParams): PickedProduct[] {
  const ids = idsParam(search, 'pr');
  const labels = search.getAll('pr').length === ids.length ? search.getAll('prn') : [];
  const seen = new Set<number>();
  return ids.flatMap((id, at) => {
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ id, label: labels[at] || String(id) }];
  });
}

/** The prompt's dates as typed, the current month to today by default. */
export function usePromptDates(from: string, to: string) {
  const [start, setStart] = useState(from || monthStart());
  const [end, setEnd] = useState(to || businessDate());
  const valid = DATE.test(start) && DATE.test(end) && start <= end;
  return { start, setStart, end, setEnd, valid };
}

/** How many rows «Дэлгэрэнгүй харах» opens by itself; the rest open on a click. */
export const DETAIL_ROWS = 100;

/** The prompt's «Дэлгэрэнгүй харах» in the address (`?dt=1`): every row shows its detail. */
export const DETAIL_PARAM = 'dt';

/**
 * The address parameters of «Дэлгэрэнгүй харах» for a prompt's `apply`: `0` keeps an unticked box
 * unticked the next time the prompt opens (it is ticked by default, 2026-12-16).
 */
export function detailParam(detail: boolean): Record<string, string | null> {
  return { [DETAIL_PARAM]: detail ? '1' : '0' };
}

/**
 * Which rows show their detail (a row's key in the set), kept in the address (`?o=`, replaced in
 * place): coming back to the report from a document shows it as it was left. A new prompt drops it.
 *
 * With «Дэлгэрэнгүй харах» (`?dt=1`) the first `DETAIL_ROWS` keys of `order` (the rows that have
 * detail, as the table shows them) are open without a click; `?o=` then lists the rows whose state
 * the person flipped, so a click still closes an open one or opens one past the limit. `hidden` is
 * how many rows with detail were left closed by the limit.
 */
export function useDrill(order: readonly string[] = NONE) {
  const [search, setSearch] = useSearchParams();
  const all = search.get(DETAIL_PARAM) === '1';
  const flipped = useMemo<ReadonlySet<string>>(() => new Set(search.getAll(DRILL)), [search]);
  const open = useMemo<ReadonlySet<string>>(() => {
    if (!all) return flipped;
    const auto = new Set(order.slice(0, DETAIL_ROWS));
    const out = new Set<string>();
    for (const key of auto) if (!flipped.has(key)) out.add(key);
    for (const key of flipped) if (!auto.has(key)) out.add(key);
    return out;
  }, [all, flipped, order]);
  const hidden = all ? Math.max(0, order.length - DETAIL_ROWS) : 0;
  const toggle = useCallback(
    (key: string) => {
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          const keys = next.getAll(DRILL);
          next.delete(DRILL);
          for (const item of keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]) {
            next.append(DRILL, item);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearch],
  );
  const reset = useCallback(
    () =>
      setSearch(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete(DRILL);
          return next;
        },
        { replace: true },
      ),
    [setSearch],
  );
  return { open, toggle, reset, all, hidden };
}

/** How many rows a report draws by itself; a longer group ends with «Бүгдийг харуулах». */
export const SHOWN_ROWS = 5_000;

/**
 * How many rows each group may draw so that together they stay within `budget`: short groups are
 * drawn whole and the long ones share what is left evenly, so every group shows some of its rows.
 */
export function groupCap(sizes: readonly number[], budget: number = SHOWN_ROWS): number {
  let left = budget;
  const sorted = [...sizes].sort((a, b) => a - b);
  for (const [index, size] of sorted.entries()) {
    const share = Math.floor(left / (sorted.length - index));
    if (size > share) return share;
    left -= size;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * The rows a long report draws (over 10,000 product × location rows on the live stock): each
 * group's first `groupCap` rows until its «Бүгдийг харуулах» is pressed. The groups' sums and the
 * total always read every row. Another report (another `rows`) starts closed again.
 */
export function useShownRows<
  T,
  G extends { key: string; rows: readonly T[] } = { key: string; name: string; rows: readonly T[] },
>(groups: readonly G[]) {
  const [full, setFull] = useState<{ of: unknown; keys: ReadonlySet<string> }>({
    of: groups,
    keys: new Set(),
  });
  const keys = full.of === groups ? full.keys : null;
  const cap = useMemo(() => groupCap(groups.map((group) => group.rows.length)), [groups]);
  const shown = useMemo(
    () =>
      groups.map((group) => {
        const rows = keys?.has(group.key) ? group.rows : group.rows.slice(0, cap);
        return { ...group, shown: rows, rest: group.rows.length - rows.length };
      }),
    [groups, keys, cap],
  );
  const showAll = (key: string) => setFull({ of: groups, keys: new Set([...(keys ?? []), key]) });
  return { groups: shown, showAll };
}

const NONE: readonly string[] = [];
const DRILL = 'o';
