import { Decimal } from '@tugeel/shared/money';
import {
  ReceiptDiscountError,
  allocateReceiptDiscounts,
  noteAmountMatches,
} from '@tugeel/shared/inventory';
import { businessDate } from '@tugeel/shared/time';
import { type RefObject, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import {
  type ReceiptDetail,
  type ReceiptDiscountRequest,
  type ReceiptLine,
  useInventoryMutations,
  usePendingReceipts,
} from './api';
import { type CostEntry, entryAmount, parseMoney } from './helpers';

/*
 * A receipt's delivery-note prices (ADR-0033, ADR-0078, ADR-0099): typed on the receipt itself by
 * holders of inventory.costs.manage, VAT included as on the note, with the receipt's discounts
 * (ADR-0103); the server spreads them and takes the VAT out. On a draft each line is saved from the line
 * panel; on a posted receipt the whole costing is saved at once.
 */

/** The two price fields of a line. */
export type PriceColumn = 'unitPrice' | 'amount';

export const EMPTY_ENTRY: CostEntry = { source: 'amount', value: '', free: false };

const plain = (value: string) => new Decimal(value).toString();

/**
 * A line's price as the server keeps it: bonus, the unit price typed on a draft (it makes the
 * amount), else the amount. A costed receipt's lines carry the costing's amounts.
 */
export function entryOfLine(line: ReceiptLine, costed: boolean): CostEntry {
  if (line.freeGoods)
    return {
      source: 'amount',
      value: '',
      free: true,
      printedUnitPrice: line.printedUnitPrice ?? '',
    };
  if (!costed && line.docUnitPrice != null) {
    return { source: 'unitPrice', value: plain(line.docUnitPrice), free: false };
  }
  return {
    source: 'amount',
    value: line.docAmount == null ? '' : plain(line.docAmount),
    free: false,
  };
}

export const sameEntry = (a: CostEntry, b: CostEntry) =>
  a.free === b.free &&
  a.source === b.source &&
  a.value.trim() === b.value.trim() &&
  (a.printedUnitPrice ?? '').trim() === (b.printedUnitPrice ?? '').trim();

/** Moves the cursor to the same price field of the next line that takes one. */
export function focusNextPrice(
  table: RefObject<HTMLTableElement | null>,
  column: PriceColumn,
  from: HTMLInputElement,
) {
  const fields = Array.from(
    table.current?.querySelectorAll<HTMLInputElement>(`input[data-cost="${column}"]`) ?? [],
  );
  const next = fields.slice(fields.indexOf(from) + 1).find((field) => !field.disabled);
  if (next) next.focus();
  else from.blur();
}

/** A discount as the card holds it: a saved one keeps its id and tugriks (ADR-0103). */
export interface DiscountDraft extends ReceiptDiscountRequest {
  id?: number;
  total?: string | null;
}

/** A discount as the API takes it. */
export const toDiscountRequest = (discount: DiscountDraft): ReceiptDiscountRequest => ({
  kind: discount.kind,
  pct: discount.pct ?? null,
  amount: discount.amount ?? null,
  lineIds: discount.kind === 'LINES' ? (discount.lineIds ?? []) : [],
});

/** A receipt's discounts as the card holds them (ADR-0103). */
export function discountsOf(detail: Pick<ReceiptDetail, 'discounts'> | null): DiscountDraft[] {
  return (detail?.discounts ?? []).map((discount) => ({ ...discount }));
}

/**
 * The discounts in tugriks on these line amounts, as the server will take them (ADR-0103): null
 * throughout while a discount exceeds its lines. Unpriced lines take no share.
 */
export function discountTotalsOn(
  lines: readonly { id: number; amount: Decimal | null }[],
  discounts: readonly DiscountDraft[],
): Decimal[] | null {
  try {
    return allocateReceiptDiscounts(
      lines,
      discounts.map((discount) => {
        const request = toDiscountRequest(discount);
        return {
          kind: request.kind,
          pct: request.pct ?? null,
          amount: request.amount ?? null,
          lineIds: request.lineIds ?? [],
        };
      }),
    ).totals;
  } catch (error) {
    if (error instanceof ReceiptDiscountError || error instanceof RangeError) return null;
    throw error;
  }
}

const discountsKey = (discounts: readonly DiscountDraft[]) =>
  JSON.stringify(discounts.map(toDiscountRequest));

/** The lines that arrived (ADR-0115): a line marked «ирээгүй» takes no price. */
export const arrivedLines = (detail: Pick<ReceiptDetail, 'lines'>) =>
  detail.lines.filter((line) => !new Decimal(line.qtyBase).isZero());

/** Whether a posted receipt's costs may still be changed (PENDING, or until `recostUntil`). */
export function costsChangeable(detail: ReceiptDetail): boolean {
  return (
    detail.status === 'POSTED' &&
    (detail.costingStatus === 'PENDING' ||
      detail.recostUntil === null ||
      businessDate() <= detail.recostUntil)
  );
}

/**
 * The accountant's price check of a posted receipt (ADR-0033, ADR-0047 #1, ADR-0115): the prices of
 * the arrived lines, sent at once through PUT /costs with the delivery note's total when it was
 * corrected; «Батлаад дараагийнх» then opens the next receipt waiting for its check. A new costing
 * version (a save, someone else's) starts the fields afresh.
 */
export function usePostedCosts(detail: ReceiptDetail, enabled: boolean) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const mutations = useInventoryMutations();
  const action = useAction();
  const pendingReceipts = usePendingReceipts(enabled);
  const costed = detail.costingStatus === 'COSTED';
  const stamp = `${detail.status}:${detail.costingVersion}`;
  const lines = useMemo(() => arrivedLines(detail), [detail]);
  const initial = useMemo(
    () => Object.fromEntries(lines.map((line) => [line.id, entryOfLine(line, costed)])),
    [lines, costed],
  );
  const savedNote = detail.noteTotalAmount ?? '';
  const [noteAmount, setNoteAmount] = useState(savedNote);
  const [shownStamp, setShownStamp] = useState(stamp);
  const [entries, setEntries] = useState<Record<number, CostEntry>>({});
  const [saved, setSaved] = useState(false);
  const [key, setKey] = useState(randomUuid);
  const [goTo, setGoTo] = useState<number | null>(null);
  const savedDiscounts = discountsOf(detail);
  const [discounts, setDiscounts] = useState<DiscountDraft[]>(savedDiscounts);
  if (shownStamp !== stamp) {
    setShownStamp(stamp);
    setEntries({});
    setDiscounts(savedDiscounts);
    setNoteAmount(savedNote);
    setSaved(false);
  }

  const entry = (lineId: number) => entries[lineId] ?? initial[lineId] ?? EMPTY_ENTRY;
  const amounts = lines.map((line) => entryAmount(entry(line.id), line.enteredQty));
  const complete =
    lines.length > 0 &&
    amounts.every((amount) => amount !== null) &&
    lines.every((line) => {
      const value = entry(line.id);
      return (
        !value.free ||
        !value.printedUnitPrice?.trim() ||
        parseMoney(value.printedUnitPrice) !== null
      );
    });
  const typedNote = parseMoney(noteAmount);
  const noteChanged = typedNote !== null && typedNote !== savedNote;
  const total = amounts.reduce<Decimal>((sum, amount) => sum.plus(amount ?? 0), new Decimal(0));
  const discountChanged = discountsKey(discounts) !== discountsKey(savedDiscounts);
  // The discounts and the payable as typed now, before the save (owner 2026-12-12: a percentage
  // showed «—» and the check compared the note with the payable before the new discount).
  const priced = (lineList: readonly DiscountDraft[]) => {
    const totals = discountTotalsOn(
      lines.map((line, at) => ({
        id: line.id,
        amount: entry(line.id).free ? null : (amounts[at] ?? null),
      })),
      lineList,
    );
    const off = (totals ?? []).reduce<Decimal>((sum, value) => sum.plus(value), new Decimal(0));
    return { totals, payable: total.minus(off) };
  };
  const now = priced(discounts);
  const shownDiscounts: DiscountDraft[] = discounts.map((discount, index) => ({
    ...discount,
    total: now.totals?.[index]?.toFixed(2) ?? null,
  }));
  /**
   * A new discount list; a note total that matched the payable follows it, so the note's total
   * and the payable stay one figure (owner 2026-12-12 «Падаан дүн, өглөгийн дүн зөрөх ёсгүй»).
   */
  const changeDiscounts = (next: DiscountDraft[]) => {
    const after = priced(next);
    if (
      typedNote !== null &&
      after.totals !== null &&
      noteAmountMatches(now.payable, typedNote) &&
      !noteAmountMatches(after.payable, typedNote)
    ) {
      setNoteAmount(after.payable.toFixed(2).replace(/\.00$/, ''));
    }
    setDiscounts(next);
  };
  const dirty =
    discountChanged ||
    noteChanged ||
    lines.some((line) => !sameEntry(entry(line.id), initial[line.id] ?? EMPTY_ENTRY));

  // Navigate once the save has rendered, so the leave question no longer applies.
  useEffect(() => {
    if (goTo !== null) void navigate(`/inventory/receipts/${goTo}`);
  }, [goTo, navigate]);

  const change = (lineId: number, patch: Partial<CostEntry>) =>
    setEntries((previous) => ({ ...previous, [lineId]: { ...entry(lineId), ...patch } }));

  /** The next receipt waiting for its costs, down the list and back to its top. */
  const nextPending = () => {
    const rows = (pendingReceipts.data ?? []).filter((row) => row.id !== detail.id);
    return (rows.find((row) => row.id < detail.id) ?? rows[0])?.id ?? null;
  };

  const save = (andNext: boolean) =>
    void action.run(async () => {
      await mutations.costReceipt.mutateAsync({
        id: detail.id,
        key,
        body: {
          costingVersion: detail.costingVersion,
          ...(discountChanged ? { discounts: discounts.map(toDiscountRequest) } : {}),
          ...(noteChanged ? { noteTotalAmount: typedNote } : {}),
          lines: lines.map((line) => {
            const value = entry(line.id);
            if (value.free)
              return {
                lineId: line.id,
                freeGoods: true,
                ...(!costed && line.printedUnitPrice == null && value.printedUnitPrice?.trim()
                  ? {
                      printedUnitPrice:
                        parseMoney(value.printedUnitPrice) ?? value.printedUnitPrice.trim(),
                    }
                  : {}),
              };
            const typed = parseMoney(value.value) ?? value.value.trim();
            return value.source === 'amount'
              ? { lineId: line.id, amount: typed }
              : { lineId: line.id, unitPrice: typed };
          }),
        },
      });
      setKey(randomUuid());
      setSaved(true);
      toast.success(t('inventory.costing.saved'));
      if (!andNext) return;
      const target = nextPending();
      if (target === null) toast.info(t('inventory.costing.noneLeft'));
      else setGoTo(target);
    });

  return {
    entry,
    change,
    discounts: shownDiscounts,
    changeDiscounts,
    /** Σ amounts less the discounts as typed now. */
    payable: now.payable,
    /** A discount exceeds the lines it applies to. */
    discountTooLarge: now.totals === null,
    complete,
    noteAmount,
    changeNoteAmount: setNoteAmount,
    dirty,
    saved,
    total,
    save,
    pending: mutations.costReceipt.isPending,
    problem: action.problem,
  };
}

export type PostedCosts = ReturnType<typeof usePostedCosts>;
