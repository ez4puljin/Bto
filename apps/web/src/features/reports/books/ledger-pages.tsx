import { Decimal } from '@tugeel/shared/money';
import { Landmark, Wallet } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Input } from '@/components/ui/input';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { FormField } from '@/components/form';
import { CustomerPicker, type PickedCustomer } from '@/features/partners/customer-picker';
import { SupplierPicker, type PickedSupplier } from '@/features/partners/supplier-picker';
import { saveBlob } from '@/lib/download';
import { toast } from '@/lib/toast';
import { problemFromError } from '@/lib/problem';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/native-select';
import {
  type BookOption,
  type LedgerCreatorLine,
  type LedgerKind,
  type LedgerLine,
  type LedgerQuery,
  type LedgerRow,
  useBookOptions,
  useLedgerAccounts,
  useLedgerCreators,
  useLedgerLines,
  useLedgerReceiptDiscounts,
  useLedgerReport,
  usePrefetchLedgerLines,
} from './book-api';
import {
  addMoney,
  amount,
  type BookColumn,
  categoryOptions,
  COL,
  detailParts,
  detailText,
  GROUP_END,
  isZero,
  NUM,
  type Precision,
  sidesOf,
  textColumn,
  withoutNumber,
} from './book-format';
import { type BookExcelResult, bookExcel, bookLoading } from './book-excel';
import {
  BookActions,
  BookBlank,
  BookPage,
  BookSheet,
  BookTable,
  CheckField,
  DetailLabel,
  DetailRow,
  DetailCapRow,
  DetailSkeleton,
  DrillCell,
  DrillMark,
  DrillRow,
  EmptyRow,
  GroupRow,
  MultiPick,
  NoteRow,
  PickedField,
  PrecisionField,
  PromptDialog,
  SelectField,
  SkeletonBody,
  TextCell,
  TotalRow,
} from './book-kit';
import { ledgerLineHref, ledgerLinePeek } from './book-links';
import {
  detailParam,
  idParamOf,
  idsParam,
  useBookParams,
  useDrill,
  usePromptDates,
} from './book-state';

type Grouping = 'ACCOUNT_PARTY' | 'PARTY_ACCOUNT';
const GROUPINGS: readonly Grouping[] = ['ACCOUNT_PARTY', 'PARTY_ACCOUNT'];
const PARTY_CONTROLS = ['RECEIVABLE', 'PAYABLE', 'ADVANCE_RECEIVED', 'ADVANCE_PAID'];

/** The query of a ledger report from the address, or null until the prompt was answered. */
function useLedgerQuery(kind: LedgerKind) {
  const params = useBookParams();
  const { search } = params;
  const query = useMemo<LedgerQuery | null>(() => {
    if (!params.ready) return null;
    const accountIds = idsParam(search, 'a');
    const groupCodes = search.getAll('g');
    const customerId = idParamOf(search, 'c');
    const supplierId = idParamOf(search, 's');
    const customerCategoryIds = [...new Set(idsParam(search, 'cc'))];
    return {
      kind,
      from: params.from,
      to: params.to,
      ...(accountIds.length ? { accountIds } : {}),
      ...(groupCodes.length ? { groupCodes } : {}),
      ...(customerId ? { customerIds: [customerId] } : {}),
      ...(supplierId ? { supplierIds: [supplierId] } : {}),
      // Several customer groups, each with the groups below it (ADR-0379).
      ...(customerCategoryIds.length ? { customerCategoryIds } : {}),
      ...(search.get('d') ? { description: search.get('d') ?? '' } : {}),
      ...(search.get('x') ? { counterAccount: search.get('x') ?? '' } : {}),
      ...(search.get('e') === '1' ? { withEmpty: true } : {}),
    };
  }, [kind, params.ready, params.from, params.to, search]);
  const grouping: Grouping =
    search.get('by') === 'PARTY_ACCOUNT' ? 'PARTY_ACCOUNT' : 'ACCOUNT_PARTY';
  // «Үүсгэсэн хэрэглэгч» (owner 2026-12-17): who made each line, and the lines of one of them.
  const showCreators = kind === 'PARTY' && search.get('u') === '1';
  const creator = showCreators ? search.get('cr') || null : null;
  const creatorName = creator ? (search.get('crn') ?? creator) : null;
  return { ...params, query, grouping, showCreators, creator, creatorName };
}

/** «Тайлан → Авлага өглөгийн тайлан» (ADR-0133). */
export function PartyLedgerPage() {
  return <LedgerPage kind="PARTY" />;
}

/** «Тайлан → Мөнгөн хөрөнгийн тайлан» (ADR-0133). */
export function MoneyLedgerPage() {
  return <LedgerPage kind="MONEY" />;
}

function LedgerPage({ kind }: { kind: LedgerKind }) {
  const { t } = useTranslation();
  const state = useLedgerQuery(kind);
  const [prompting, setPrompting] = useState(!state.ready);
  const report = useLedgerReport(state.query);
  const [excelPending, setExcelPending] = useState(false);
  const accounts = useLedgerAccounts();
  const options = useBookOptions();
  const title = t(`reports.ledger.titles.${kind}`);
  const conditions = describe(state, accounts.data ?? [], options.data?.customerCategories ?? []);
  // A creator chosen: the paper names whose lines it holds after the conditions, no opening.
  const filters = state.creatorName
    ? [...conditions, t('reports.ledger.creators.title', { name: state.creatorName })]
    : conditions;
  const columns =
    kind !== 'PARTY'
      ? MONEY_COLUMNS
      : state.creator
        ? CREATOR_COLUMNS
        : state.showCreators
          ? PARTY_CREATOR_COLUMNS
          : PARTY_COLUMNS;
  const openPrompt = () => setPrompting(true);
  const rows = report.data?.data ?? null;
  // The Excel is the paper as it stands on screen: its open rows, its order (owner 2026-12-28).
  const excel = async () => {
    const query = state.query;
    const paper = document.querySelector<HTMLElement>('[data-paper="sheet"]');
    if (!query || !paper) return;
    setExcelPending(true);
    if (bookLoading(paper)) toast.info(t('reports.prompt.excelWaiting'));
    let result: BookExcelResult;
    try {
      result = await bookExcel(paper);
    } finally {
      setExcelPending(false);
    }
    if (result.status === 'failed') toast.warning(t('reports.prompt.excelFailed'));
    if (result.status !== 'ok') return;
    saveBlob(
      result.blob,
      `${kind === 'PARTY' ? 'avlaga-oglog' : 'mongon-hurungu'}-${query.from}-${query.to}.xlsx`,
    );
  };
  return (
    <BookPage columns={columns}>
      <div className="print:hidden">
        <PageHeader
          compact
          title={title}
          actions={
            <BookActions
              views={kind === 'PARTY' ? 'party-ledger' : 'money-ledger'}
              // The rows of the conditions before (kept while the new ones load) are not this report.
              ready={state.query !== null && report.data !== undefined && !report.isPlaceholderData}
              period={state.query}
              onPrompt={openPrompt}
              excelPending={excelPending}
              onExcel={() => void excel()}
            />
          }
        />
      </div>
      <LedgerPrompt
        kind={kind}
        open={prompting}
        onOpenChange={setPrompting}
        state={state}
        title={title}
      />
      <ProblemAlert problem={problemFromError(report.error)} />
      {state.showCreators && state.query ? (
        <CreatorPick
          query={state.query}
          value={state.creator}
          onChange={(key, name) => state.update({ cr: key, crn: name })}
        />
      ) : null}
      {state.query && (report.data || report.isPending) ? (
        <BookSheet
          title={title}
          period={state.query}
          filters={filters}
          orientation="portrait"
          loading={!report.data}
        >
          {kind === 'PARTY' && state.creator ? (
            <CreatorTable
              query={state.query}
              creator={state.creator}
              grouping={state.grouping}
              precision={state.precision}
              onPrompt={openPrompt}
            />
          ) : kind === 'PARTY' ? (
            <PartyTable
              rows={rows}
              totals={report.data ?? null}
              grouping={state.grouping}
              query={state.query}
              precision={state.precision}
              creators={state.showCreators}
              onPrompt={openPrompt}
            />
          ) : (
            <MoneyTable
              rows={rows}
              totals={report.data ?? null}
              query={state.query}
              precision={state.precision}
              onPrompt={openPrompt}
            />
          )}
        </BookSheet>
      ) : (
        <BookBlank
          title={title}
          icon={kind === 'PARTY' ? Landmark : Wallet}
          orientation="portrait"
          onPrompt={openPrompt}
        />
      )}
    </BookPage>
  );
}

/**
 * Code, name, then opening, turnover and closing as debit / credit (portrait A4). The name gives
 * way down to 8.75rem, so a till PC shows the closing balance without scrolling sideways: 5.75 +
 * 8.75 + 6 × 6.5 = 53.5rem of the 54.2rem (922px) a 1024px window leaves the table, less a
 * scrollbar (ADR-0201).
 */
const PARTY_COLUMNS: readonly BookColumn[] = [
  COL.code,
  textColumn(16, 8.75),
  ...Array<BookColumn>(6).fill(COL.money),
];
/** The same with «Үүсгэсэн» last (owner 2026-12-17). */
const PARTY_CREATOR_COLUMNS: readonly BookColumn[] = [...PARTY_COLUMNS, COL.person];
/**
 * One creator's lines (owner 2026-12-17): code, name, the other side's accounts, debit, credit and
 * who made it; no opening and no closing, a creator has no balance of their own.
 */
const CREATOR_COLUMNS: readonly BookColumn[] = [
  COL.code,
  textColumn(22, 10),
  textColumn(9, 6),
  COL.money,
  COL.money,
  COL.person,
];
/**
 * Code, name, opening, in, out, closing (portrait A4). The name gives way down to 6.5rem, so a
 * tablet upright shows all four amounts: 5.75 + 6.5 + 4 × 6.5 = 38.25rem of the 39.2rem (666px) a
 * 768px window leaves the table, less a scrollbar; a finger gets the name on as many lines as it
 * needs.
 */
const MONEY_COLUMNS: readonly BookColumn[] = [
  COL.code,
  textColumn(19, 6.5),
  ...Array<BookColumn>(4).fill(COL.money),
];

/** The conditions above the table, as Erkhet prints them. */
function describe(
  state: ReturnType<typeof useLedgerQuery>,
  accounts: readonly { accountId: number; code: string; name: string }[],
  categories: readonly BookOption[],
): string[] {
  const { search } = state;
  const out: string[] = [];
  const accountIds = idsParam(search, 'a');
  if (accountIds.length) {
    out.push(
      accountIds
        .map((id) => accounts.find((a) => a.accountId === id))
        .filter((a) => a !== undefined)
        .map((a) => `${a.code} - ${a.name}`)
        .join(', '),
    );
  }
  const groups = search.getAll('g');
  if (groups.length) out.push(groups.join(', '));
  const customerGroups = categoryOptions(categories);
  const picked = idsParam(search, 'cc')
    .map((id) => customerGroups.find((c) => c.value === String(id))?.label)
    .filter((label) => label !== undefined);
  if (picked.length) out.push(picked.join(', '));
  for (const key of ['cn', 'sn', 'd', 'x']) {
    const value = search.get(key);
    if (value) out.push(value);
  }
  return out;
}

function LedgerPrompt(props: {
  kind: LedgerKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: ReturnType<typeof useLedgerQuery>;
  title: string;
}) {
  const { t } = useTranslation();
  const { search } = props.state;
  const accounts = useLedgerAccounts();
  const options = useBookOptions();
  const dates = usePromptDates(props.state.from, props.state.to);
  const [groupCodes, setGroupCodes] = useState<string[]>(search.getAll('g'));
  const [accountIds, setAccountIds] = useState<string[]>(search.getAll('a'));
  const [categoryIds, setCategoryIds] = useState<string[]>(search.getAll('cc'));
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [customerLabel, setCustomerLabel] = useState(search.get('cn'));
  const [supplier, setSupplier] = useState<PickedSupplier | null>(null);
  const [supplierLabel, setSupplierLabel] = useState(search.get('sn'));
  const [withEmpty, setWithEmpty] = useState(search.get('e') === '1');
  const [description, setDescription] = useState(search.get('d') ?? '');
  const [counter, setCounter] = useState(search.get('x') ?? '');
  const [grouping, setGrouping] = useState<Grouping>(props.state.grouping);
  const [precision, setPrecision] = useState<Precision>(props.state.precision);
  const [showCreators, setShowCreators] = useState(props.state.showCreators);

  // Opening the prompt again starts from what the report shows.
  useEffect(() => {
    if (!props.open) return;
    setGroupCodes(search.getAll('g'));
    setAccountIds(search.getAll('a'));
    setCategoryIds(search.getAll('cc'));
    setCustomer(null);
    setCustomerLabel(search.get('cn'));
    setSupplier(null);
    setSupplierLabel(search.get('sn'));
    setWithEmpty(search.get('e') === '1');
    setDescription(search.get('d') ?? '');
    setCounter(search.get('x') ?? '');
    setShowCreators(search.get('u') === '1');
  }, [props.open, search]);

  const own = (accounts.data ?? []).filter((account) =>
    props.kind === 'MONEY' ? account.control === 'MONEY' : PARTY_CONTROLS.includes(account.control),
  );
  const groupOptions = [
    ...new Map(
      (accounts.data ?? [])
        .filter((account) => account.groupCode !== null)
        .map((account) => [
          account.groupCode ?? '',
          { value: account.groupCode ?? '', label: `${account.groupCode} - ${account.groupName}` },
        ]),
    ).values(),
  ];
  const customerId = customer?.id ?? (customerLabel ? idParamOf(search, 'c') : undefined);
  const supplierId = supplier?.id ?? (supplierLabel ? idParamOf(search, 's') : undefined);
  const submit = (detail: boolean, newTab: boolean) => {
    props.state.apply({
      ...detailParam(detail),
      from: dates.start,
      to: dates.end,
      p: precision === '2' ? null : precision,
      g: props.kind === 'PARTY' ? groupCodes : null,
      a: accountIds,
      cc: props.kind === 'PARTY' ? categoryIds : null,
      c: customerId,
      cn: customerId ? (customer ? `${customer.name} · ${customer.code}` : customerLabel) : null,
      s: supplierId,
      sn: supplierId ? (supplier ? `${supplier.name} · ${supplier.code}` : supplierLabel) : null,
      e: withEmpty ? '1' : null,
      d: description.trim(),
      x: counter.trim(),
      by: props.kind === 'PARTY' && grouping !== 'ACCOUNT_PARTY' ? grouping : null,
      u: props.kind === 'PARTY' && showCreators ? '1' : null,
      // The chosen creator stays while «Үүсгэсэн хэрэглэгч» stays on.
      cr: props.kind === 'PARTY' && showCreators ? search.get('cr') : null,
      crn: props.kind === 'PARTY' && showCreators ? search.get('crn') : null,
    });
    // Keep the dates and filters ready for the next customer or supplier.
    if (props.kind !== 'PARTY' || !newTab) props.onOpenChange(false);
  };
  const accountsField = (
    <MultiPick
      label={t('reports.ledger.prompt.accounts')}
      options={(props.kind === 'PARTY' && groupCodes.length > 0
        ? (accounts.data ?? []).filter((a) => groupCodes.includes(a.groupCode ?? ''))
        : own
      ).map((account) => ({
        value: String(account.accountId),
        label: `${account.code} - ${account.name}`,
        keys: [account.code],
      }))}
      values={accountIds}
      onChange={setAccountIds}
    />
  );
  const customerField = (
    <PickedField
      label={t('reports.ledger.prompt.customer')}
      htmlFor="book-customer"
      picked={customer ? `${customer.name} · ${customer.code}` : customerLabel}
      onClear={() => {
        setCustomer(null);
        setCustomerLabel(null);
      }}
    >
      <CustomerPicker id="book-customer" value={customer} onChange={setCustomer} searchFirst />
    </PickedField>
  );
  const supplierField = (
    <PickedField
      label={t('reports.ledger.prompt.supplier')}
      htmlFor="book-supplier"
      picked={supplier ? `${supplier.name} · ${supplier.code}` : supplierLabel}
      onClear={() => {
        setSupplier(null);
        setSupplierLabel(null);
      }}
    >
      <SupplierPicker id="book-supplier" value={supplier} onChange={setSupplier} floating />
    </PickedField>
  );
  const descriptionField = (
    <FormField label={t('reports.ledger.prompt.description')} htmlFor="book-description">
      <Input
        id="book-description"
        value={description}
        maxLength={100}
        onChange={(event) => setDescription(event.target.value)}
      />
    </FormField>
  );
  const counterField = (
    <FormField
      label={t('reports.ledger.prompt.counterAccount')}
      htmlFor="book-counter"
      hint={t('reports.ledger.prompt.counterAccountHint')}
    >
      <Input
        id="book-counter"
        value={counter}
        maxLength={32}
        inputMode="numeric"
        onChange={(event) => setCounter(event.target.value.replace(/[^0-9A-Za-z.-]/g, ''))}
      />
    </FormField>
  );
  return (
    <PromptDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.title}
      valid={dates.valid}
      onSubmit={submit}
      newTabByDefault={props.kind === 'PARTY'}
      dates={dates}
      filters={
        props.kind === 'PARTY' ? (
          <>
            {supplierField}
            <MultiPick
              label={t('reports.ledger.prompt.accountGroups')}
              options={groupOptions}
              values={groupCodes}
              onChange={setGroupCodes}
            />
            {accountsField}
            {options.data ? (
              <MultiPick
                label={t('reports.ledger.prompt.customerCategory')}
                options={categoryOptions(options.data.customerCategories)}
                values={categoryIds}
                onChange={setCategoryIds}
              />
            ) : null}
            {customerField}
            {descriptionField}
            {counterField}
          </>
        ) : (
          <>
            {accountsField}
            {descriptionField}
            {customerField}
            {supplierField}
            {counterField}
          </>
        )
      }
      view={
        <>
          <PrecisionField value={precision} onChange={setPrecision} />
          {props.kind === 'PARTY' ? (
            <SelectField
              id="book-grouping"
              label={t('reports.ledger.prompt.grouping')}
              value={grouping}
              emptyLabel=""
              options={GROUPINGS.map((value) => ({
                value,
                label: t(`reports.ledger.prompt.groupings.${value}`),
              }))}
              onChange={(value) => setGrouping(value === 'PARTY_ACCOUNT' ? value : 'ACCOUNT_PARTY')}
            />
          ) : null}
          <CheckField
            id="book-with-empty"
            label={t('reports.ledger.prompt.withEmpty')}
            checked={withEmpty}
            onChange={setWithEmpty}
          />
          {props.kind === 'PARTY' ? (
            <CheckField
              id="book-creators"
              label={t('reports.ledger.creators.show')}
              checked={showCreators}
              onChange={setShowCreators}
            />
          ) : null}
        </>
      }
    />
  );
}

interface Totals {
  opening: string;
  debit: string;
  credit: string;
  closing: string;
}

function sumOf(rows: readonly LedgerRow[]): Totals {
  return rows.reduce<Totals>(
    (sum, row) => ({
      opening: addMoney(sum.opening, row.opening) ?? '0',
      debit: addMoney(sum.debit, row.debit) ?? '0',
      credit: addMoney(sum.credit, row.credit) ?? '0',
      closing: addMoney(sum.closing, row.closing) ?? '0',
    }),
    { opening: '0', debit: '0', credit: '0', closing: '0' },
  );
}

/** A party report row's key in the address (`?o=`). */
const partyRowKey = (row: LedgerRow) => `${row.accountId}:${row.party?.partyId ?? 'none'}`;

/** Whether a row moved in the period (so it has lines to open). */
const moved = (row: Totals) => !isZero(row.debit) || !isZero(row.credit);

/**
 * A balance as debit / credit: the side it falls on, «0» on the debit side when it is zero, so a
 * row is never blank.
 */
function BalanceCells(props: { balance: string; precision: Precision; groupEnd?: boolean }) {
  const sides = sidesOf(props.balance);
  return (
    <>
      <TableCell className={NUM}>
        {amount(sides.debit, props.precision, isZero(props.balance) ? '0' : '')}
      </TableCell>
      <TableCell className={cn(NUM, props.groupEnd && GROUP_END)}>
        {amount(sides.credit, props.precision)}
      </TableCell>
    </>
  );
}

/**
 * Opening D / C, debit, credit, closing D / C: the balances with «0» when zero, the turnover blank
 * when zero in a body row (`sum` writes «0», a group's or the total's).
 */
function SixCells(props: { totals: Totals; precision: Precision; sum?: boolean }) {
  const zero = props.sum ? '0' : '';
  return (
    <>
      <BalanceCells balance={props.totals.opening} precision={props.precision} groupEnd />
      <TableCell className={NUM}>{amount(props.totals.debit, props.precision, zero)}</TableCell>
      <TableCell className={cn(NUM, GROUP_END)}>
        {amount(props.totals.credit, props.precision, zero)}
      </TableCell>
      <BalanceCells balance={props.totals.closing} precision={props.precision} />
    </>
  );
}

function SixHead({ creators = false }: { creators?: boolean }) {
  const { t } = useTranslation();
  return (
    <TableHeader>
      <TableRow>
        <TableHead rowSpan={2}>{t('reports.ledger.table.code')}</TableHead>
        <TableHead rowSpan={2} className={GROUP_END}>
          {t('reports.ledger.table.name')}
        </TableHead>
        {(['opening', 'turnover', 'closing'] as const).map((group) => (
          <TableHead key={group} colSpan={2} className={cn('text-center', GROUP_END)}>
            {t(`reports.ledger.table.${group}`)}
          </TableHead>
        ))}
        {creators ? <TableHead rowSpan={2}>{t('reports.ledger.table.creator')}</TableHead> : null}
      </TableRow>
      <TableRow>
        {['opening', 'turnover', 'closing'].flatMap((group) => [
          <TableHead key={`${group}-d`} className="text-right">
            {t('reports.ledger.table.debit')}
          </TableHead>,
          <TableHead key={`${group}-c`} className={cn('text-right', GROUP_END)}>
            {t('reports.ledger.table.credit')}
          </TableHead>,
        ])}
      </TableRow>
    </TableHeader>
  );
}

/** «Авлага өглөгийн тайлан»: groups of account (or party), their rows, the lines on a click. */
function PartyTable(props: {
  rows: readonly LedgerRow[] | null;
  totals: Totals | null;
  grouping: Grouping;
  query: LedgerQuery;
  precision: Precision;
  creators: boolean;
  onPrompt: () => void;
}) {
  const { t } = useTranslation();
  const prefetch = usePrefetchLedgerLines(props.query);
  const byAccount = props.grouping === 'ACCOUNT_PARTY';
  const columns = props.creators ? PARTY_CREATOR_COLUMNS : PARTY_COLUMNS;
  const span = props.creators ? 9 : 8;
  const creatorCell = props.creators ? <TableCell /> : null;
  const groups = useMemo(() => {
    const map = new Map<string, LedgerRow[]>();
    for (const row of props.rows ?? []) {
      const key = byAccount ? String(row.accountId) : (row.party?.partyId ?? 'none');
      map.set(key, [...(map.get(key) ?? []), row]);
    }
    return [...map.entries()];
  }, [props.rows, byAccount]);
  const order = useMemo(
    () => groups.flatMap(([, rows]) => rows.filter(moved).map(partyRowKey)),
    [groups],
  );
  const drill = useDrill(order);
  if (props.rows === null || props.totals === null) {
    return (
      <BookTable columns={columns}>
        <SixHead creators={props.creators} />
        <SkeletonBody columns={span} />
      </BookTable>
    );
  }
  if (props.rows.length === 0) {
    return (
      <BookTable columns={columns}>
        <SixHead creators={props.creators} />
        <EmptyRow colSpan={span} onPrompt={props.onPrompt} />
      </BookTable>
    );
  }
  return (
    <BookTable columns={columns}>
      <SixHead creators={props.creators} />
      <TableBody>
        <DetailCapRow colSpan={span} hidden={drill.hidden} />
        {groups.map(([key, rows]) => {
          const first = rows[0];
          if (!first) return null;
          const head = byAccount
            ? { code: first.code, name: first.name }
            : {
                code: first.party?.code ?? '',
                name: first.party?.name ?? t('reports.ledger.table.noParty'),
              };
          return (
            <Fragment key={key}>
              <GroupRow>
                <TextCell text={head.code} />
                <TextCell text={head.name} className={GROUP_END} />
                <SixCells totals={sumOf(rows)} precision={props.precision} sum />
                {creatorCell}
              </GroupRow>
              {rows.map((row) => {
                const rowKey = partyRowKey(row);
                const expanded = drill.open.has(rowKey);
                const toggle = () => drill.toggle(rowKey);
                const drillable = moved(row);
                const label = byAccount
                  ? {
                      code: row.party?.code ?? '',
                      name: row.party?.name ?? t('reports.ledger.table.noParty'),
                    }
                  : { code: row.code, name: row.name };
                return (
                  <Fragment key={rowKey}>
                    <DrillRow
                      expanded={expanded}
                      onToggle={toggle}
                      drillable={drillable}
                      onPrefetch={() =>
                        prefetch({
                          accountId: row.accountId,
                          partyId: row.party?.partyId ?? 'none',
                        })
                      }
                    >
                      <DrillCell
                        expanded={expanded}
                        onToggle={toggle}
                        drillable={drillable}
                        text={label.code}
                        name={label.code || label.name}
                      />
                      <TextCell text={label.name} className={GROUP_END} />
                      <SixCells totals={row} precision={props.precision} />
                      {creatorCell}
                    </DrillRow>
                    {expanded && drillable ? (
                      <LedgerDetail
                        kind="PARTY"
                        query={props.query}
                        accountId={row.accountId}
                        partyId={row.party?.partyId ?? 'none'}
                        omit={[head.name, label.name]}
                        precision={props.precision}
                        creators={props.creators}
                      />
                    ) : null}
                  </Fragment>
                );
              })}
            </Fragment>
          );
        })}
        <TotalRow labelSpan={2}>
          <SixCells totals={props.totals} precision={props.precision} sum />
          {creatorCell}
        </TotalRow>
      </TableBody>
    </BookTable>
  );
}

function MoneyHead() {
  const { t } = useTranslation();
  return (
    <TableHeader>
      <TableRow>
        <TableHead>{t('reports.ledger.table.code')}</TableHead>
        <TableHead className={GROUP_END}>{t('reports.ledger.table.name')}</TableHead>
        <TableHead className={cn('text-right', GROUP_END)}>
          {t('reports.ledger.table.opening')}
        </TableHead>
        <TableHead className="text-right">{t('reports.ledger.table.in')}</TableHead>
        <TableHead className={cn('text-right', GROUP_END)}>
          {t('reports.ledger.table.out')}
        </TableHead>
        <TableHead className="text-right">{t('reports.ledger.table.closing')}</TableHead>
      </TableRow>
    </TableHeader>
  );
}

/** «Мөнгөн хөрөнгийн тайлан»: one row per cash or bank account, its lines on a click. */
function MoneyTable(props: {
  rows: readonly LedgerRow[] | null;
  totals: Totals | null;
  query: LedgerQuery;
  precision: Precision;
  onPrompt: () => void;
}) {
  const order = useMemo(
    () => (props.rows ?? []).filter(moved).map((row) => String(row.accountId)),
    [props.rows],
  );
  const drill = useDrill(order);
  const prefetch = usePrefetchLedgerLines(props.query);
  if (props.rows === null || props.totals === null) {
    return (
      <BookTable columns={MONEY_COLUMNS}>
        <MoneyHead />
        <SkeletonBody columns={6} />
      </BookTable>
    );
  }
  if (props.rows.length === 0) {
    return (
      <BookTable columns={MONEY_COLUMNS}>
        <MoneyHead />
        <EmptyRow colSpan={6} onPrompt={props.onPrompt} />
      </BookTable>
    );
  }
  // The balances keep their «0»; the movement is blank when there was none (but «0» in the total).
  const cells = (totals: Totals, sum = false) => (
    <>
      <TableCell className={cn(NUM, GROUP_END)}>
        {amount(totals.opening, props.precision, '0')}
      </TableCell>
      <TableCell className={NUM}>{amount(totals.debit, props.precision, sum ? '0' : '')}</TableCell>
      <TableCell className={cn(NUM, GROUP_END)}>
        {amount(totals.credit, props.precision, sum ? '0' : '')}
      </TableCell>
      <TableCell className={NUM}>{amount(totals.closing, props.precision, '0')}</TableCell>
    </>
  );
  return (
    <BookTable columns={MONEY_COLUMNS}>
      <MoneyHead />
      <TableBody>
        <DetailCapRow colSpan={6} hidden={drill.hidden} />
        {props.rows.map((row) => {
          const key = String(row.accountId);
          const expanded = drill.open.has(key);
          const toggle = () => drill.toggle(key);
          const drillable = moved(row);
          return (
            <Fragment key={key}>
              <DrillRow
                expanded={expanded}
                onToggle={toggle}
                drillable={drillable}
                onPrefetch={() => prefetch({ accountId: row.accountId })}
              >
                <DrillCell
                  expanded={expanded}
                  onToggle={toggle}
                  drillable={drillable}
                  text={row.code}
                />
                <TextCell text={row.name} className={GROUP_END} />
                {cells(row)}
              </DrillRow>
              {expanded && drillable ? (
                <LedgerDetail
                  kind="MONEY"
                  query={props.query}
                  accountId={row.accountId}
                  omit={[row.name]}
                  precision={props.precision}
                />
              ) : null}
            </Fragment>
          );
        })}
        <TotalRow labelSpan={2}>{cells(props.totals, true)}</TotalRow>
      </TableBody>
    </BookTable>
  );
}

/**
 * The journal lines behind a row, named by their date, party and description. A
 * click opens its record in the side panel over the report.
 */
function LedgerDetail(props: {
  kind: LedgerKind;
  query: LedgerQuery;
  accountId: number;
  partyId?: string;
  /** Names already on screen (the group's, the row's), left out of the lines. */
  omit: readonly string[];
  precision: Precision;
  /** «Үүсгэсэн» last on each line (owner 2026-12-17). */
  creators?: boolean;
}) {
  const { t } = useTranslation();
  const lines = useLedgerLines(props.query, {
    accountId: props.accountId,
    ...(props.partyId ? { partyId: props.partyId } : {}),
    ...(props.creators ? { withCreators: true } : {}),
  });
  const span = (props.kind === 'PARTY' ? 8 : 6) + (props.creators ? 1 : 0);
  if (lines.isPending) return <DetailSkeleton colSpan={span} />;
  if (lines.error) {
    return (
      <NoteRow colSpan={span}>
        <ProblemAlert problem={problemFromError(lines.error)} />
      </NoteRow>
    );
  }
  if (lines.data.data.length === 0) {
    return <NoteRow colSpan={span}>{t('reports.prompt.noLines')}</NoteRow>;
  }
  const counters = (line: LedgerLine) =>
    line.counters
      .map((counter) =>
        counter.startsWith('D:')
          ? t('reports.ledger.table.counterDebit', { code: counter.slice(2) })
          : t('reports.ledger.table.counterCredit', { code: counter.slice(2) }),
      )
      .join(', ');
  const money = (value: string) => amount(value, props.precision);
  const renderLine = (line: LedgerLine, itemLabel?: string) => {
    const parts = itemLabel ? [itemLabel] : lineParts(line, props.kind, props.omit);
    return (
      <DetailRow
        key={line.lineId}
        href={ledgerLineHref(line)}
        peek={ledgerLinePeek(line)}
        label={detailText(null, parts)}
      >
        {itemLabel ? (
          <TableCell colSpan={2} data-indent={4} className="pl-14!">
            {itemLabel}
          </TableCell>
        ) : (
          <DetailLabel number={null} parts={parts} colSpan={2} />
        )}
        <TextCell
          text={counters(line)}
          colSpan={props.kind === 'PARTY' ? 2 : 1}
          className={cn('text-right', GROUP_END)}
        />
        <TableCell className={NUM}>{money(line.debit)}</TableCell>
        <TableCell className={cn(NUM, GROUP_END)}>{money(line.credit)}</TableCell>
        {props.kind === 'PARTY' ? (
          <BalanceCells balance={line.balanceAfter} precision={props.precision} />
        ) : (
          <TableCell className={NUM}>{amount(line.balanceAfter, props.precision, '0')}</TableCell>
        )}
        {props.creators ? <TextCell text={line.creator?.label ?? ''} /> : null}
      </DetailRow>
    );
  };
  const rows = lines.data.data;
  const discountLabel = t('finance.stockBooks.purchaseDiscount');
  return (
    <>
      {rows.map((line, index) => {
        if (props.kind !== 'PARTY') return renderLine(line);
        if (isReceiptPair(rows[index - 1], line, discountLabel)) return null;
        const discount = rows[index + 1];
        if (!discount || !isReceiptPair(line, discount, discountLabel)) return renderLine(line);
        return (
          <ReceiptGroup
            key={line.lineId}
            receipt={line}
            discount={discount}
            precision={props.precision}
            creator={props.creators ? (line.creator?.label ?? '') : null}
          >
            {renderLine(line, t('reports.ledger.table.receiptGross'))}
            <DiscountRow
              line={discount}
              label={
                discount.sourceDocType === 'RECEIPT_RECOST' && discount.sourceDocNo
                  ? detailText(null, [discountLabel, discount.sourceDocNo])
                  : discountLabel
              }
              counters={counters(discount)}
              precision={props.precision}
              creator={props.creators ? (discount.creator?.label ?? '') : null}
            />
          </ReceiptGroup>
        );
      })}
      {lines.data.truncated ? (
        <NoteRow colSpan={span}>{t('reports.prompt.truncated')}</NoteRow>
      ) : null}
    </>
  );
}

/**
 * What a detail line says (date · number · party · text): a voucher by its own text, a receipt by
 * its number and note, a sale by its board order and customer (owner 2026-12-12).
 */
function lineParts(line: LedgerLine, kind: LedgerKind, omit: readonly string[]): string[] {
  const party = line.party?.name ?? null;
  // A voucher's own text (гүйлгээний утга) first: its entry is named only by the party.
  const description =
    line.memo ??
    withoutNumber(line.lineDescription ?? line.entryDescription, [
      line.sourceDocNo,
      line.documentNumber,
      line.entryNumber,
    ]);
  // A supplier's receipt keeps its number even when the memo is shared by many receipts.
  const receipt = kind === 'PARTY' && isSupplierReceipt(line);
  const docNo = receipt
    ? (line.sourceDocNo ?? line.documentNumber)
    : line.system === 'FIN' || line.memo
      ? null
      : line.sourceDocNo;
  // A sale names its board order and its customer by name and code, even when the row
  // above already does (owner 2026-12-12).
  return line.orderNumber
    ? detailParts(null, [
        line.entryDate,
        line.orderNumber,
        line.party
          ? line.party.code
            ? `${line.party.name} (${line.party.code})`
            : line.party.name
          : null,
      ])
    : detailParts(
        null,
        [line.entryDate, docNo, party, description === party ? null : description],
        omit,
      );
}

function isSupplierReceipt(line: LedgerLine) {
  return (
    line.system === 'BTO' &&
    (line.sourceDocType === 'GOODS_RECEIPT' || line.sourceDocType === 'RECEIPT_RECOST') &&
    line.party?.kind === 'SUPPLIER'
  );
}

/** Only collapse adjacent postings of the same receipt. Never move an intervening balance. */
function isReceiptPair(gross: LedgerLine | undefined, discount: LedgerLine, label: string) {
  if (!gross || gross.sourceDocType !== 'GOODS_RECEIPT' || !gross.sourceDocId) return false;
  // A discount added at recosting is a separate posting keyed by <receiptId>:<version>.
  const sameReceipt =
    discount.sourceDocType === 'RECEIPT_RECOST'
      ? /^(\d+):e?\d+$/.exec(discount.sourceDocId ?? '')?.[1] === gross.sourceDocId
      : gross.entryId === discount.entryId && gross.sourceDocId === discount.sourceDocId;
  return (
    sameReceipt &&
    isSupplierReceipt(gross) &&
    isSupplierReceipt(discount) &&
    gross.entryDate === discount.entryDate &&
    gross.party?.partyId === discount.party?.partyId &&
    gross.lineDescription !== label &&
    discount.lineDescription === label &&
    isZero(gross.debit) &&
    isZero(discount.credit) &&
    new Decimal(gross.credit).gt(0) &&
    new Decimal(discount.debit).gt(0)
  );
}

/**
 * A receipt's «Падааны хөнгөлөлт» row, which opens to its discounts by kind (owner 2026-12-17):
 * «Нийт дүнгийн хөнгөлөлт (10%)» and «Сонгосон барааны нийт хөнгөлөлт», each with its total.
 */
function DiscountRow(props: {
  line: LedgerLine;
  label: string;
  counters: string;
  precision: Precision;
  /** «Үүсгэсэн» when the report shows it, null otherwise. */
  creator: string | null;
}) {
  const { t } = useTranslation();
  const { line, precision } = props;
  const [expanded, setExpanded] = useState(false);
  const toggle = () => setExpanded((value) => !value);
  const match = /^(\d+)/.exec(line.sourceDocId ?? '');
  const receiptId = match?.[1] ? Number.parseInt(match[1], 10) : null;
  const parts = useLedgerReceiptDiscounts(expanded ? receiptId : null);
  const span = 8 + (props.creator === null ? 0 : 1);
  const sum = (parts.data?.data ?? []).reduce(
    (total, part) => total.plus(part.amount),
    new Decimal(0),
  );
  return (
    <>
      <DrillRow
        expanded={expanded}
        onToggle={toggle}
        drillable={receiptId !== null}
        className="text-xs"
      >
        <TableCell colSpan={2} data-indent={3} className="pl-10! whitespace-normal">
          <span className="flex min-w-0 items-center">
            {receiptId === null ? null : (
              <DrillMark expanded={expanded} onToggle={toggle} name={props.label} />
            )}
            <span className="wrap-anywhere">{props.label}</span>
          </span>
        </TableCell>
        <TextCell text={props.counters} colSpan={2} className={cn('text-right', GROUP_END)} />
        <TableCell className={NUM}>{amount(line.debit, precision)}</TableCell>
        <TableCell className={cn(NUM, GROUP_END)}>{amount(line.credit, precision)}</TableCell>
        <BalanceCells balance={line.balanceAfter} precision={precision} />
        {props.creator === null ? null : <TextCell text={props.creator} />}
      </DrillRow>
      {!expanded ? null : parts.isPending ? (
        <DetailSkeleton colSpan={span} />
      ) : parts.error ? (
        <NoteRow colSpan={span}>
          <ProblemAlert problem={problemFromError(parts.error)} />
        </NoteRow>
      ) : parts.data.data.length === 0 ? (
        <NoteRow colSpan={span}>{t('reports.ledger.table.discountNone')}</NoteRow>
      ) : (
        <>
          {parts.data.data.map((part) => (
            <TableRow key={part.kind} className="bg-card text-xs">
              <TableCell
                colSpan={4}
                data-indent={5}
                className={cn('pl-20! whitespace-normal', GROUP_END)}
              >
                {part.kind === 'NOTE'
                  ? part.pct
                    ? t(
                        part.onGross
                          ? 'reports.ledger.table.discountNoteGrossPct'
                          : 'reports.ledger.table.discountNotePct',
                        { pct: part.pct },
                      )
                    : t('reports.ledger.table.discountNote')
                  : t('reports.ledger.table.discountLines')}
              </TableCell>
              <TableCell className={NUM}>{amount(part.amount, precision)}</TableCell>
              <TableCell className={GROUP_END} />
              <TableCell colSpan={2 + (props.creator === null ? 0 : 1)} />
            </TableRow>
          ))}
          {sum.equals(new Decimal(line.debit)) ? null : (
            <NoteRow colSpan={span}>{t('reports.ledger.table.discountChanged')}</NoteRow>
          )}
        </>
      )}
    </>
  );
}

function ReceiptGroup(props: {
  receipt: LedgerLine;
  discount: LedgerLine;
  precision: Precision;
  /** «Үүсгэсэн» when the report shows it, null otherwise. */
  creator: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { receipt, discount, precision } = props;
  const [expanded, setExpanded] = useState(false);
  const toggle = () => setExpanded((value) => !value);
  const number = receipt.sourceDocNo ?? receipt.documentNumber ?? receipt.entryNumber;
  const name = detailText(null, detailParts(null, [receipt.entryDate, number, receipt.memo]));
  const net = new Decimal(receipt.credit).minus(discount.debit).toFixed(2);
  return (
    <>
      <DrillRow expanded={expanded} onToggle={toggle} className="text-xs">
        <TableCell colSpan={4} data-indent={2} className={cn('pl-4! whitespace-normal', GROUP_END)}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 items-center">
              <DrillMark expanded={expanded} onToggle={toggle} name={number} />
              <span className="font-medium wrap-anywhere">{name}</span>
            </span>
            <span data-excel-end={2} className="ml-auto text-muted-foreground">
              {t('reports.ledger.table.receiptNet')}{' '}
              <strong className="text-foreground tabular-nums whitespace-nowrap">
                {amount(net, precision, '0')} ₮
              </strong>
            </span>
          </div>
        </TableCell>
        {expanded ? (
          <TableCell colSpan={props.creator === null ? 4 : 5} />
        ) : (
          <>
            <TableCell className={NUM}>{amount(discount.debit, precision)}</TableCell>
            <TableCell className={cn(NUM, GROUP_END)}>
              {amount(receipt.credit, precision)}
            </TableCell>
            <BalanceCells balance={discount.balanceAfter} precision={precision} />
            {props.creator === null ? null : <TextCell text={props.creator} />}
          </>
        )}
      </DrillRow>
      {expanded ? props.children : null}
    </>
  );
}

/**
 * «Үүсгэсэн хэрэглэгч» over the report (owner 2026-12-17): everyone who made a line of it with
 * their counts; picking one shows only their lines.
 */
function CreatorPick(props: {
  query: LedgerQuery;
  value: string | null;
  onChange: (key: string | null, name: string | null) => void;
}) {
  const { t } = useTranslation();
  const found = useLedgerCreators(props.query, null);
  const options = found.data?.creators ?? [];
  const known = props.value === null || options.some((option) => option.key === props.value);
  return (
    <div className="mb-3 flex flex-wrap items-center justify-end gap-2 print:hidden">
      <Label htmlFor="ledger-creator">{t('reports.ledger.creators.filter')}</Label>
      <NativeSelect
        id="ledger-creator"
        variant="filter"
        className="max-w-96"
        value={props.value ?? ''}
        disabled={found.isPending && props.value === null}
        onChange={(event) => {
          const key = event.target.value || null;
          props.onChange(key, options.find((option) => option.key === key)?.label ?? null);
        }}
      >
        <option value="">
          {found.isPending
            ? t('reports.ledger.creators.loading')
            : t('reports.ledger.creators.all')}
        </option>
        {options.map((option) => (
          <option key={option.key} value={option.key}>
            {`${option.label} · ${t('reports.ledger.creators.count', { count: option.lines })}`}
          </option>
        ))}
        {known || props.value === null ? null : <option value={props.value}>{props.value}</option>}
      </NativeSelect>
      {found.error ? <ProblemAlert problem={problemFromError(found.error)} /> : null}
    </div>
  );
}

function CreatorHead() {
  const { t } = useTranslation();
  return (
    <TableHeader>
      <TableRow>
        <TableHead>{t('reports.ledger.table.code')}</TableHead>
        <TableHead colSpan={2} className={GROUP_END}>
          {t('reports.ledger.table.name')}
        </TableHead>
        <TableHead className="text-right">{t('reports.ledger.table.debit')}</TableHead>
        <TableHead className={cn('text-right', GROUP_END)}>
          {t('reports.ledger.table.credit')}
        </TableHead>
        <TableHead>{t('reports.ledger.table.creator')}</TableHead>
      </TableRow>
    </TableHeader>
  );
}

/** The lines of a row (an account × party) and their sums. */
interface CreatorRow {
  key: string;
  code: string;
  name: string;
  debit: string;
  credit: string;
  lines: LedgerCreatorLine[];
}

/**
 * One creator's lines (owner 2026-12-17, e.g. «Милко ХТ үүсгэсэн гүйлгээнүүд»): grouped as the
 * report is, every row open under its sums, the total of what was found last; no opening and no
 * closing balance.
 */
function CreatorTable(props: {
  query: LedgerQuery;
  creator: string;
  grouping: Grouping;
  precision: Precision;
  onPrompt: () => void;
}) {
  const { t } = useTranslation();
  const found = useLedgerCreators(props.query, props.creator);
  const byAccount = props.grouping === 'ACCOUNT_PARTY';
  const groups = useMemo(() => {
    const data = found.data;
    if (!data) return [];
    const accountOf = new Map(data.accounts.map((account) => [account.accountId, account]));
    const noParty = t('reports.ledger.table.noParty');
    const groupMap = new Map<
      string,
      { code: string; name: string; rows: Map<string, CreatorRow> }
    >();
    for (const line of data.data) {
      const account = accountOf.get(line.accountId);
      const accountHead = {
        key: `a${line.accountId}`,
        code: account?.code ?? '',
        name: account?.name ?? '',
      };
      const partyHead = {
        key: `p${line.party?.partyId ?? 'none'}`,
        code: line.party?.code ?? '',
        name: line.party?.name ?? noParty,
      };
      const [outer, inner] = byAccount ? [accountHead, partyHead] : [partyHead, accountHead];
      let group = groupMap.get(outer.key);
      if (!group) {
        group = { code: outer.code, name: outer.name, rows: new Map() };
        groupMap.set(outer.key, group);
      }
      let row = group.rows.get(inner.key);
      if (!row) {
        row = { ...inner, debit: '0', credit: '0', lines: [] };
        group.rows.set(inner.key, row);
      }
      row.debit = addMoney(row.debit, line.debit) ?? '0';
      row.credit = addMoney(row.credit, line.credit) ?? '0';
      row.lines.push(line);
    }
    return [...groupMap.entries()].map(([key, group]) => {
      const rows = [...group.rows.values()];
      return {
        key,
        code: group.code,
        name: group.name,
        rows,
        debit: rows.reduce((sum, row) => addMoney(sum, row.debit) ?? '0', '0'),
        credit: rows.reduce((sum, row) => addMoney(sum, row.credit) ?? '0', '0'),
      };
    });
  }, [found.data, byAccount, t]);
  const money = (value: string, zero = '') => amount(value, props.precision, zero);
  if (found.isPending) {
    return (
      <BookTable columns={CREATOR_COLUMNS}>
        <CreatorHead />
        <SkeletonBody columns={6} />
      </BookTable>
    );
  }
  if (found.error) {
    return <ProblemAlert problem={problemFromError(found.error)} />;
  }
  if (found.data.data.length === 0) {
    return (
      <BookTable columns={CREATOR_COLUMNS}>
        <CreatorHead />
        <EmptyRow colSpan={6} onPrompt={props.onPrompt} />
      </BookTable>
    );
  }
  const counters = (line: LedgerLine) =>
    line.counters
      .map((counter) =>
        counter.startsWith('D:')
          ? t('reports.ledger.table.counterDebit', { code: counter.slice(2) })
          : t('reports.ledger.table.counterCredit', { code: counter.slice(2) }),
      )
      .join(', ');
  return (
    <BookTable columns={CREATOR_COLUMNS}>
      <CreatorHead />
      <TableBody>
        {found.data.truncated ? (
          <NoteRow colSpan={6}>{t('reports.ledger.creators.truncated')}</NoteRow>
        ) : null}
        {groups.map((group) => (
          <Fragment key={group.key}>
            <GroupRow>
              <TextCell text={group.code} />
              <TextCell text={group.name} colSpan={2} className={GROUP_END} />
              <TableCell className={NUM}>{money(group.debit, '0')}</TableCell>
              <TableCell className={cn(NUM, GROUP_END)}>{money(group.credit, '0')}</TableCell>
              <TableCell />
            </GroupRow>
            {group.rows.map((row) => (
              <Fragment key={row.key}>
                <tr data-slot="table-row" className="bg-card">
                  <TextCell text={row.code} />
                  <TextCell text={row.name} colSpan={2} className={GROUP_END} />
                  <TableCell className={NUM}>{money(row.debit)}</TableCell>
                  <TableCell className={cn(NUM, GROUP_END)}>{money(row.credit)}</TableCell>
                  <TableCell />
                </tr>
                {row.lines.map((line) => {
                  const parts = lineParts(line, 'PARTY', [group.name, row.name]);
                  return (
                    <DetailRow
                      key={`${line.accountId}:${line.lineId}`}
                      href={ledgerLineHref(line)}
                      peek={ledgerLinePeek(line)}
                      label={detailText(null, parts)}
                    >
                      <DetailLabel number={null} parts={parts} colSpan={2} />
                      <TextCell text={counters(line)} className={cn('text-right', GROUP_END)} />
                      <TableCell className={NUM}>{money(line.debit)}</TableCell>
                      <TableCell className={cn(NUM, GROUP_END)}>{money(line.credit)}</TableCell>
                      <TextCell text={line.creator?.label ?? ''} />
                    </DetailRow>
                  );
                })}
              </Fragment>
            ))}
          </Fragment>
        ))}
        <TotalRow labelSpan={3}>
          <TableCell className={NUM}>{money(found.data.debit, '0')}</TableCell>
          <TableCell className={cn(NUM, GROUP_END)}>{money(found.data.credit, '0')}</TableCell>
          <TableCell />
        </TotalRow>
      </TableBody>
    </BookTable>
  );
}
