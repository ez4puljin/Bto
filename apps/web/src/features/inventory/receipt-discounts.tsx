import { Decimal } from '@tugeel/shared/money';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Fact, FoldCard } from '@/components/fold-card';
import { RowAction, RowActions } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatMnt, formatQty, formatTugrik } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { ReceiptLine } from './api';
import { parseMoney } from './helpers';
import { type PanelLine, ReceiptLinePanel } from './receipt-line-panel';
import type { DiscountDraft } from './receipt-prices';

type Adding = 'free' | 'LINES' | 'NOTE' | null;

type DiscountTextKey =
  | 'title'
  | 'add'
  | 'freeList'
  | 'list'
  | 'kind'
  | 'appliesTo'
  | 'value'
  | 'valueKind'
  | 'total'
  | 'wholeNote'
  | 'wholeNoteGross'
  | 'onGross'
  | 'onGrossHint'
  | 'chooseLines'
  | 'discounted'
  | 'freeShort'
  | 'nothing'
  | 'valueInvalid'
  | 'empty'
  | 'tooLarge'
  | 'kinds.FREE'
  | 'kinds.LINES'
  | 'kinds.NOTE';

/** A percentage with up to two decimals in (0, 100], as typed. */
function parsePct(text: string): string | null {
  const value = text.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const pct = new Decimal(value);
  return pct.gt(0) && pct.lte(100) ? pct.toString() : null;
}

/**
 * «Хөнгөлөлт, урамшуулал» under the lines (ADR-0103, owner 2026-10-23), for cost holders: free goods
 * (a product and a quantity, costed at zero) in their own list, discounts on chosen lines (a
 * percentage or an amount spread over them) and at most one on the whole note, taken after the
 * line discounts, or on the lines before them when the supplier reckons it so (ADR-0374). «Нэмэх» opens the form of each; the list is saved as a whole (`onChange`).
 */
export function ReceiptDiscountsCard(props: {
  lines: readonly ReceiptLine[];
  discounts: readonly DiscountDraft[];
  editable: boolean;
  pending?: boolean;
  /** A discount exceeds the lines it applies to. */
  tooLarge?: boolean;
  /** Inside a sheet (ADR-0156): never folded, no card of its own, and room for the sheet's ✕. */
  plain?: boolean;
  onChange?: (discounts: DiscountDraft[]) => void;
  /** Only a missing reference can be filled at first costing; posted references stay frozen. */
  reference?: {
    value: (line: ReceiptLine) => string;
    editable: (line: ReceiptLine) => boolean;
    onChange: (lineId: number, value: string) => void;
  };
  /** Free goods are added and removed on a draft only. */
  free?: {
    supplierId?: number;
    pending: boolean;
    onAdd: (line: PanelLine) => Promise<boolean>;
    removeAction: (line: ReceiptLine, name: string) => ReactNode;
  };
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [adding, setAdding] = useState<Adding>(null);
  const [unfolded, setUnfolded] = useState(false);
  const [kind, setKind] = useState<'pct' | 'amount'>('pct');
  const [value, setValue] = useState('');
  const [chosen, setChosen] = useState<number[]>([]);
  const [onGross, setOnGross] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const text = (key: DiscountTextKey) => t(`inventory.receipt.discounts.${key}`);

  const freeLines = props.lines.filter((line) => line.freeGoods);
  const priced = props.lines.filter((line) => !line.freeGoods);
  const hasNote = props.discounts.some((discount) => discount.kind === 'NOTE');
  const nameOf = (lineId: number) => {
    const line = props.lines.find((candidate) => candidate.id === lineId);
    return line ? `${line.productName} (${line.unitName})` : `#${lineId}`;
  };

  const open = (next: Adding) => {
    setAdding(next);
    setUnfolded(true);
    setKind('pct');
    setValue('');
    setChosen([]);
    setOnGross(false);
    setProblem(null);
  };

  const save = () => {
    const pct = kind === 'pct' ? parsePct(value) : null;
    const amount = kind === 'amount' ? parseMoney(value) : null;
    if (pct === null && (amount === null || !new Decimal(amount).gt(0))) {
      setProblem(text('valueInvalid'));
      return;
    }
    if (adding === 'LINES' && chosen.length === 0) {
      setProblem(text('chooseLines'));
      return;
    }
    if (adding !== 'LINES' && adding !== 'NOTE') return;
    props.onChange?.([
      ...props.discounts,
      { kind: adding, pct, amount, lineIds: chosen, onGross: adding === 'NOTE' && onGross },
    ]);
    setAdding(null);
  };

  const remove = (index: number) =>
    props.onChange?.(props.discounts.filter((_, at) => at !== index));

  /** The note discount on the lines before the chosen products' discounts, or after (ADR-0374). */
  const setGross = (index: number, value: boolean) =>
    props.onChange?.(
      props.discounts.map((discount, at) =>
        at === index ? { ...discount, onGross: value } : discount,
      ),
    );

  const valueOf = (discount: DiscountDraft) =>
    discount.pct
      ? `${new Decimal(discount.pct).toString()}%`
      : formatTugrik(discount.amount ?? '0');

  /**
   * What a line already gets from the chosen products' discounts, or null without one. An amount
   * spread over several lines is not this line's own figure, so it is left out.
   */
  const discountedLabel = (lineId: number): string | null => {
    const own = props.discounts.filter(
      (discount) => discount.kind === 'LINES' && discount.lineIds?.includes(lineId),
    );
    if (own.length === 0) return null;
    const values = own
      .filter((discount) => discount.pct || discount.lineIds?.length === 1)
      .map(valueOf);
    return [text('discounted'), values.join(' + ')].filter(Boolean).join(' · ');
  };

  const menu = props.editable ? (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={props.pending}>
          <Plus />
          {text('add')}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.free ? (
          <DropdownMenuItem onSelect={() => open('free')}>{text('kinds.FREE')}</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={priced.length === 0} onSelect={() => open('LINES')}>
          {text('kinds.LINES')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={hasNote} onSelect={() => open('NOTE')}>
          {text('kinds.NOTE')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
  const tooLarge = props.tooLarge ? (
    <p className="text-sm text-destructive">{text('tooLarge')}</p>
  ) : null;
  const body = (
    <>
      {adding === 'free' && props.free ? (
        <ReceiptLinePanel
          free
          editing={null}
          pending={props.free.pending}
          supplierId={props.free.supplierId}
          onSubmit={props.free.onAdd}
          onCancelEdit={() => setAdding(null)}
          onClose={() => setAdding(null)}
        />
      ) : null}
      {adding === 'LINES' || adding === 'NOTE' ? (
        <div className="flex flex-col gap-3 rounded-lg border border-border p-3">
          <p className="text-sm font-medium">{text(`kinds.${adding}`)}</p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-value`}>{text('value')}</Label>
              <div className="flex gap-2">
                <Input
                  id={`${ids}-value`}
                  autoFocus
                  inputMode="decimal"
                  autoComplete="off"
                  className="w-36 text-right font-mono"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      save();
                    }
                  }}
                />
                <NativeSelect
                  aria-label={text('valueKind')}
                  className="w-20"
                  value={kind}
                  onChange={(event) => setKind(event.target.value === 'amount' ? 'amount' : 'pct')}
                >
                  <option value="pct">%</option>
                  <option value="amount">₮</option>
                </NativeSelect>
              </div>
            </div>
            <div className="ml-auto flex gap-2">
              <Button variant="ghost" onClick={() => setAdding(null)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={save}>{t('common.save')}</Button>
            </div>
          </div>
          {adding === 'NOTE' ? (
            <div className="flex items-start gap-2 text-sm">
              <Checkbox
                id={`${ids}-gross`}
                checked={onGross}
                onCheckedChange={(checked) => setOnGross(checked === true)}
              />
              <Label htmlFor={`${ids}-gross`} className="flex-col items-start gap-0.5 font-normal">
                <span>{text('onGross')}</span>
                <span className="text-xs text-muted-foreground">{text('onGrossHint')}</span>
              </Label>
            </div>
          ) : null}
          {adding === 'LINES' ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-[0.8125rem] text-muted-foreground">
                {text('chooseLines')}
              </legend>
              {priced.map((line) => {
                const id = `${ids}-line-${line.id}`;
                const discounted = discountedLabel(line.id);
                return (
                  <div
                    key={line.id}
                    className={cn(
                      '-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-0.5 text-sm',
                      discounted && 'bg-success-soft',
                    )}
                  >
                    <Checkbox
                      id={id}
                      checked={chosen.includes(line.id)}
                      onCheckedChange={(checked) =>
                        setChosen((before) =>
                          checked === true
                            ? [...before, line.id]
                            : before.filter((candidate) => candidate !== line.id),
                        )
                      }
                    />
                    <Label htmlFor={id} className="font-normal">
                      {nameOf(line.id)}
                      {line.docAmount ? (
                        <span className="ml-2 font-mono text-muted-foreground">
                          {formatMnt(line.docAmount)}
                        </span>
                      ) : null}
                      {discounted ? (
                        <Badge variant="success" className="bg-card">
                          {discounted}
                        </Badge>
                      ) : null}
                    </Label>
                  </div>
                );
              })}
            </fieldset>
          ) : null}
          {problem ? <p className="text-sm text-destructive">{problem}</p> : null}
        </div>
      ) : null}

      {freeLines.length > 0 ? (
        <section aria-labelledby={`${ids}-free`} className="flex flex-col gap-1">
          <h3 id={`${ids}-free`} className="text-sm font-medium">
            {text('freeList')}
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('inventory.sku')}</TableHead>
                <TableHead>{t('inventory.product')}</TableHead>
                <TableHead>{t('inventory.warehouse')}</TableHead>
                <TableHead>{t('inventory.unit')}</TableHead>
                <TableHead className="text-right">{t('inventory.qty')}</TableHead>
                <TableHead className="text-right whitespace-normal">
                  {t('pricing.settings.printedUnitPrice')}
                </TableHead>
                {props.free ? (
                  <TableHead>
                    <span className="sr-only">{t('common.actions')}</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {freeLines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell className="font-mono text-[0.8125rem]">{line.productSku}</TableCell>
                  <TableCell className="whitespace-normal">{line.productName}</TableCell>
                  <TableCell>{line.warehouseName}</TableCell>
                  <TableCell>{line.unitName}</TableCell>
                  <TableCell className="text-right font-mono">
                    {formatQty(line.enteredQty)}
                  </TableCell>
                  <TableCell className="min-w-40 text-right">
                    {props.reference?.editable(line) ? (
                      <Input
                        aria-label={`${t('pricing.settings.printedUnitPrice')}: ${nameOf(line.id)}`}
                        inputMode="decimal"
                        className="ml-auto w-36 text-right font-mono"
                        value={props.reference.value(line)}
                        disabled={props.pending}
                        onChange={(event) => props.reference?.onChange(line.id, event.target.value)}
                      />
                    ) : (
                      <span className="font-mono">
                        {line.printedUnitPrice == null
                          ? t('pricing.settings.unknown')
                          : formatMnt(line.printedUnitPrice)}
                      </span>
                    )}
                    {line.printedPriceFactor != null &&
                    !new Decimal(line.printedPriceFactor).eq(line.factorSnapshot) ? (
                      <p className="mt-1 max-w-48 text-xs whitespace-normal text-muted-foreground">
                        {t('pricing.settings.printedPriceFactorHint', {
                          qty: formatQty(line.printedPriceFactor),
                        })}
                      </p>
                    ) : null}
                  </TableCell>
                  {props.free ? (
                    <RowActions>{props.free.removeAction(line, nameOf(line.id))}</RowActions>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {props.discounts.length > 0 ? (
        <section aria-labelledby={`${ids}-list`} className="flex flex-col gap-1">
          <h3 id={`${ids}-list`} className="text-sm font-medium">
            {text('list')}
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{text('kind')}</TableHead>
                <TableHead>{text('appliesTo')}</TableHead>
                <TableHead className="text-right">{text('value')}</TableHead>
                <TableHead className="text-right">{text('total')}</TableHead>
                {props.editable ? (
                  <TableHead>
                    <span className="sr-only">{t('common.actions')}</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {props.discounts.map((discount, index) => (
                <TableRow key={discount.id ?? `new-${index}`}>
                  <TableCell>{text(`kinds.${discount.kind}`)}</TableCell>
                  <TableCell className="whitespace-normal">
                    {discount.kind === 'NOTE' ? (
                      <>
                        {discount.onGross ? text('wholeNoteGross') : text('wholeNote')}
                        {props.editable ? (
                          <span className="mt-1 flex items-center gap-2">
                            <Checkbox
                              id={`${ids}-gross-${index}`}
                              checked={discount.onGross === true}
                              disabled={props.pending}
                              onCheckedChange={(checked) => setGross(index, checked === true)}
                            />
                            <Label
                              htmlFor={`${ids}-gross-${index}`}
                              className="text-xs font-normal text-muted-foreground"
                            >
                              {text('onGross')}
                            </Label>
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <DiscountedLines
                        lines={(discount.lineIds ?? []).map((lineId) => ({
                          id: lineId,
                          name: nameOf(lineId),
                          amount: props.lines.find((line) => line.id === lineId)?.docAmount ?? null,
                        }))}
                      />
                    )}
                  </TableCell>
                  <TableCell className="text-right font-mono">{valueOf(discount)}</TableCell>
                  <TableCell className="text-right font-mono">
                    {discount.total ? `-${formatTugrik(discount.total)}` : t('common.none')}
                  </TableCell>
                  {props.editable ? (
                    <RowActions>
                      <RowAction
                        label={`${t('inventory.remove')}: ${text(`kinds.${discount.kind}`)}`}
                        icon={Trash2}
                        destructive
                        onClick={() => remove(index)}
                      />
                    </RowActions>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {freeLines.length === 0 && props.discounts.length === 0 && adding === null ? (
        <p className="text-sm text-muted-foreground">{text('empty')}</p>
      ) : null}
    </>
  );

  if (!props.plain) {
    const nothing = freeLines.length === 0 && props.discounts.length === 0;
    const totals = props.discounts.map((discount) => discount.total);
    const total = totals.reduce<Decimal | null>(
      (sum, value) => (sum && value ? sum.plus(value) : null),
      new Decimal(0),
    );
    return (
      <FoldCard
        title={text('title')}
        actions={menu}
        notice={tooLarge}
        empty={nothing && adding === null}
        open={unfolded}
        onOpenChange={setUnfolded}
        summary={
          nothing ? (
            <dt className="text-muted-foreground">{text('nothing')}</dt>
          ) : (
            <>
              {props.discounts.length > 0 ? (
                <>
                  <Fact label={text('list')}>
                    {t('inventory.receipt.discounts.count', { count: props.discounts.length })}
                  </Fact>
                  {total ? (
                    <Fact label={text('total')} className="font-mono">
                      {`-${formatTugrik(total.toString())}`}
                    </Fact>
                  ) : null}
                </>
              ) : null}
              {freeLines.length > 0 ? (
                <Fact label={text('freeShort')}>
                  {t('inventory.receipt.discounts.freeCount', { count: freeLines.length })}
                </Fact>
              ) : null}
            </>
          )
        }
      >
        {body}
      </FoldCard>
    );
  }
  return (
    <Card
      role="region"
      aria-labelledby={`${ids}-title`}
      className="-mt-2 overflow-visible bg-transparent py-0 shadow-none ring-0"
    >
      <CardHeader className="flex flex-row items-center justify-between gap-2 pr-10 pl-0">
        <CardTitle id={`${ids}-title`}>{text('title')}</CardTitle>
        {menu}
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-0">
        {body}
        {tooLarge}
      </CardContent>
    </Card>
  );
}

/**
 * The products a discount is on: the first one's name and how many more, the whole list with its
 * amounts on a press (owner 2026-12-28).
 */
function DiscountedLines(props: {
  lines: readonly { id: number; name: string; amount: string | null }[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [first, ...rest] = props.lines;
  if (!first || rest.length === 0) return first?.name;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-sm text-left touch:min-h-11"
        onClick={() => setOpen((value) => !value)}
      >
        {first.name}
        <Badge variant="secondary">
          {t('inventory.receipt.discounts.moreLines', { count: rest.length })}
          <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
        </Badge>
      </button>
      {open ? (
        <ul className="mt-1.5 flex flex-col gap-1 border-l-2 border-border pl-3 text-[0.8125rem]">
          {props.lines.map((line) => (
            <li key={line.id} className="flex flex-wrap gap-x-3">
              {line.name}
              {line.amount ? (
                <span className="font-mono text-muted-foreground">{formatMnt(line.amount)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
