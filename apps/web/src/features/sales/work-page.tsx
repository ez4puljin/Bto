import { businessDate } from '@tugeel/shared/time';
import { Download, Gauge, Kanban, List, PanelLeftOpen, Plus, Settings2 } from 'lucide-react';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { EmptyState, FilterBar, SegmentedControl } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { saveBlob } from '@/lib/download';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { AuthorFilter, AuthorSelect } from './author-filter';
import { BoardOverview } from './board-overview';
import { BoardView } from './board-view';
import {
  DEFAULT_LIST_FILTERS,
  type ListFilters,
  listFiltersActive,
  listKind,
  readListFilters,
  useListColumns,
  writeListFilters,
} from './list-filters';
import { ListColumnChooser, ListFilterPills, ListView } from './list-view';
import { OrderCreateDialog } from './order-create-dialog';
import { OrderFilterMenu } from './order-filter-menu';
import {
  activeOrderFilters,
  boardFilters,
  orderFilterQuery,
  type OrderFilters,
  readOrderFilters,
  writeOrderFilters,
} from './order-filters';
import { MoveDialogs, MoveFailures } from './move-dialogs';
import { OrderFinder } from './order-finder';
import { OrderPanel } from './order-panel';
import { type PanelTab, parsePanelTab } from './order-panel-tabs';
import {
  type ListQuery,
  useBoardTree,
  useOrderIdByNumber,
  useOrdersExport,
  usePipeline,
  usePipelineCounts,
  usePrefetchPipeline,
  useStageCards,
} from './pipelines-api';
import type { SalesOrder } from './api';
import { SheetFor } from './settings-page';
import { TransferBoard } from './transfer-board';
import { useTransferBoard } from './transfer-board-api';
import { TransferDocuments } from './transfer-documents';
import {
  authorsOf,
  DOCUMENTS_WINDOW,
  inWindow,
  narrowBoard,
  ordersOn,
  type TransferFilters,
  windowOf,
  windowParam,
} from './transfer-rows';
import { TransferWindows } from './transfer-windows';
import { WaitingPapersStrip } from './transfer-papers';
import { useMover } from './use-mover';
import { orderTabOf, WORK_VIEWS, type WorkView, useWorkPrefs } from './work-prefs';
import { pipelinesByKind } from './pipeline-kinds';
import { PipelineTabs } from './pipeline-tabs';
import { WorkPanel } from './work-panel';
import { WorkSearch } from './work-search';

/** The open order's section as the address names it: the first one is not named. */
const tabParam = (section: PanelTab) => (section === 'overview' ? null : section);

/** The address for another board: the employee chosen on this one is not looked for there. */
const withoutAuthor = (params: URLSearchParams) =>
  writeOrderFilters(params, { ...readOrderFilters(params), author: undefined });

/**
 * «Борлуулалт» → «Агуулахын борлуулалт» (ADR-0057 #7, after erxes Deals): the pipelines as tabs
 * with their unfinished orders counted (ADR-0404), or as a list on the left for whoever opens it,
 * the chosen pipeline as a board of stages or as a list, one bar above with
 * the search, the filters (the list's own pills too), the count and the view. The URL keeps the
 * pipeline (`?pipeline=`), the view (`?view=`) and every filter; the last pipeline, view and panel
 * are remembered per user in this browser. An open order (`?order=&tab=`) and the create dialog
 * (`?new=1&stage=`) live in the URL too (ADR-0059); the open order by its number
 * (`?order=20261031_0003`, an old link's id still opens it) with its pipeline beside it. «Excel
 * татах» downloads the lines of the orders the board or the list shows. Whoever holds
 * `sales.boards.overview` lands on «Бэлтгэлийн хяналт» (ADR-0388) when the address names nothing
 * to show; `?view=overview` opens it from a board. A transfer pipeline has no stages to move cards
 * over: its board is the table of the hall movements (ADR-0413), of one hall or of all of them, in
 * two windows (`?window=load|urgent`): the main load and the urgent orders. A third one
 * (`?window=documents`) has the movement documents of the days gone by (ADR-0432).
 */
export function SalesWorkPage() {
  const { t } = useTranslation();
  const tree = useBoardTree();
  const { prefs, update } = useWorkPrefs();
  const [params, setParams] = useSearchParams();
  const canCreate = useHasPermission('sales.orders.manage');
  const isManager = useHasPermission('sales.boards.manage');
  const canOverview = useHasPermission('sales.boards.overview');
  const columns = useListColumns();
  const boards = useMemo(
    () =>
      (tree.data ?? [])
        .map((board) => ({
          ...board,
          pipelines: board.pipelines.filter((pipeline) => pipeline.archivedAt === null),
        }))
        .filter((board) => board.pipelines.length > 0),
    [tree.data],
  );
  const pipelines = boards.flatMap((board) => board.pipelines);
  const wanted = Number.parseInt(params.get('pipeline') ?? '', 10) || prefs.pipelineId;
  const current = pipelines.find((pipeline) => pipeline.id === wanted) ?? pipelines[0] ?? null;
  const board = boards.find((entry) => entry.id === current?.boardId) ?? null;
  const pipeline = usePipeline(current?.id ?? null);
  const viewParam = params.get('view');
  const view: WorkView =
    viewParam === 'list' ? 'LIST' : viewParam === 'board' ? 'BOARD' : prefs.view;
  const showsOverview = canOverview && (viewParam === 'overview' || params.size === 0);
  // The transfer boards alone name their orders by who entered them, and are filtered by it.
  const transfers = current?.kind === 'TRANSFER';
  const asked = readOrderFilters(params);
  // Its table is looked through by the number and the employee alone.
  const tabled = transfers && view === 'BOARD' && !showsOverview;
  const filters = tabled
    ? { ...(asked.author === undefined ? {} : { author: asked.author }) }
    : boardFilters(asked, current?.kind ?? 'SALES');
  const listFilters = readListFilters(params);
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim());
  const query = orderFilterQuery(filters, q);
  const cards = useStageCards(
    view === 'BOARD' && !showsOverview && !transfers ? (current?.id ?? null) : null,
    query,
  );
  const table = useTransferBoard(tabled);
  const transferWindow = windowOf(params.get('window')) ?? prefs.transferWindow;
  const past = tabled && params.get('window') === windowParam(DOCUMENTS_WINDOW);
  const windowed = useMemo(
    () => table.data && inWindow(table.data, transferWindow),
    [table.data, transferWindow],
  );
  const tableFilters: TransferFilters = {
    hall: prefs.allHalls ? null : (current?.id ?? null),
    author: filters.author,
    q,
  };
  const allHalls = tabled && prefs.allHalls && (table.data?.halls.length ?? 0) > 1;
  const counts = usePipelineCounts();
  const prefetch = usePrefetchPipeline();
  /** Another board, as it will open: without this one's employee (`choose`). */
  const readAhead = (id: number) => {
    const kind = pipelines.find((entry) => entry.id === id)?.kind ?? 'SALES';
    if (kind === 'TRANSFER' && view === 'BOARD') return;
    prefetch(id, orderFilterQuery(boardFilters({ ...asked, author: undefined }, kind), q));
  };
  const [listCount, setListCount] = useState<number | null>(null);
  const orderParam = params.get('order') ?? '';
  // Digits: an id (an old link); anything else: the order's number.
  const orderNumber = orderParam === '' || /^\d+$/.test(orderParam) ? null : orderParam;
  // The number the open panel reported: no lookup when the URL is rewritten to it.
  const [known, setKnown] = useState<{ number: string; id: number } | null>(null);
  const byNumber = useOrderIdByNumber(
    orderNumber !== null && known?.number !== orderNumber ? orderNumber : null,
  );
  const openId =
    orderNumber === null
      ? Number.parseInt(orderParam, 10) || null
      : known?.number === orderNumber
        ? known.id
        : (byNumber.data ?? null);
  const exporting = useAction();
  const exportOrders = useOrdersExport();
  const tab = parsePanelTab(params.get('tab'));
  const creating = canCreate && params.get('new') === '1';
  const newStage = Number.parseInt(params.get('stage') ?? '', 10) || null;
  const [configuring, setConfiguring] = useState(false);
  // The orders the open one stood among when it was opened: a moved card keeps its place there.
  const [around, setAround] = useState<readonly number[]>([]);
  // One for the board and the open order, whichever pipeline is shown (ADR-0404).
  const mover = useMover();

  /** Rewrites the URL in place (filters, the open order, the dialog): no new history entry. */
  const edit = (change: (next: URLSearchParams) => URLSearchParams | void) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        return change(next) ?? next;
      },
      { replace: true },
    );
  const setMany = (patch: Record<string, string | null>) =>
    edit((next) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
    });
  const openOrder = (id: number, section: PanelTab = prefs.orderTab) =>
    setMany({ order: String(id), tab: tabParam(section), new: null, stage: null });
  const openAmong = (id: number, orders: readonly number[]) => {
    setAround(orders);
    openOrder(id);
  };
  const openAlone = (id: number, section?: PanelTab) => {
    setAround([]);
    openOrder(id, section);
  };
  const choose = (id: number) => {
    edit((next) => {
      // The stage and the employee are this pipeline's own.
      const narrowed = withoutAuthor(
        writeListFilters(next, { ...readListFilters(next), stageId: undefined }),
      );
      narrowed.set('pipeline', String(id));
      if (narrowed.get('view') === 'overview') narrowed.delete('view');
      return narrowed;
    });
    // A hall's tab shows that hall.
    const hall = pipelines.find((entry) => entry.id === id)?.kind === 'TRANSFER';
    update({ pipelineId: id, ...(hall ? { allHalls: false } : {}) });
  };
  /** The overview, and from it a board: steps the browser's «back» walks back. */
  const openOverview = () => setParams({ view: 'overview' });
  const openBoard = (id: number, warehouse?: number) => {
    setSearch('');
    setParams(
      writeOrderFilters(
        new URLSearchParams({ view: 'board', pipeline: String(id) }),
        warehouse ? { warehouse } : {},
      ),
    );
    update({ pipelineId: id });
  };
  const showView = (next: WorkView) => {
    setMany({ view: next === 'LIST' ? 'list' : 'board' });
    update({ view: next });
  };
  const setFilters = (next: OrderFilters) => edit((previous) => writeOrderFilters(previous, next));
  const setListFilters = (next: ListFilters) =>
    edit((previous) => writeListFilters(previous, next));
  /** «Дахин N карт жагсаалтад»: the stage's orders as a list. */
  const showStage = (stageId: number) => {
    edit((next) => {
      const narrowed = writeListFilters(next, {
        ...readListFilters(next),
        scope: 'PIPELINE',
        stageId,
      });
      narrowed.set('view', 'list');
      return narrowed;
    });
    update({ view: 'LIST' });
  };
  const narrowed =
    q !== '' ||
    filters.author !== undefined ||
    activeOrderFilters(filters).length > 0 ||
    listFiltersActive(listFilters);
  const clearFilters = () => {
    setSearch('');
    edit((next) => {
      const cleared = writeListFilters(writeOrderFilters(next, {}), DEFAULT_LIST_FILTERS);
      cleared.delete('q');
      return cleared;
    });
  };
  const currentId = current?.id ?? null;
  /** The URL names the open order by its number and shows its pipeline. */
  const shown = useCallback(
    (order: SalesOrder) => {
      if (order.number) setKnown({ number: order.number, id: order.id });
      setParams(
        (previous) => {
          let next = new URLSearchParams(previous);
          if (next.get('order') === null) return previous;
          if (order.number) next.set('order', order.number);
          if (order.pipelineId !== null) {
            next.set('pipeline', String(order.pipelineId));
            if (order.pipelineId !== currentId) next = withoutAuthor(next);
          }
          return next.toString() === previous.toString() ? previous : next;
        },
        { replace: true },
      );
    },
    [currentId, setParams],
  );
  /** What the board or the list shows, as the API takes it. */
  const exportQuery = (): ListQuery => {
    const pipelineId = current ? String(current.id) : undefined;
    if (view === 'BOARD') return { ...query, ...(pipelineId ? { pipeline: pipelineId } : {}) };
    return {
      ...query,
      ...(listFilters.scope === 'PIPELINE' && pipelineId ? { pipeline: pipelineId } : {}),
      ...(listFilters.scope === 'NONE' ? { pipeline: 'none' } : {}),
      ...(listFilters.scope === 'PIPELINE' && listFilters.stageId
        ? { stageId: listFilters.stageId }
        : {}),
      ...(listFilters.status ? { status: listFilters.status } : {}),
      archived: listFilters.archived,
    };
  };
  const downloadExcel = () =>
    void exporting.run(async () => {
      const blob = await exportOrders.mutateAsync(exportQuery());
      saveBlob(blob, `${current?.name ?? t('sales.export.title')} ${businessDate()}.xlsx`);
      toast.success(t('sales.work.exportDone'));
    });
  const count = tabled
    ? windowed
      ? ordersOn(narrowBoard(windowed, tableFilters))
      : null
    : view === 'BOARD'
      ? (cards.data ?? []).reduce((sum, stage) => sum + stage.count, 0)
      : listCount;
  const searchLabel = tabled
    ? 'sales.transferBoard.search'
    : transfers
      ? 'sales.work.searchNumber'
      : 'sales.work.search';
  // One pill more than a sales board has: a till PC's bar stays on its row without the count, which
  // the pill and the pipeline's name say, and with the file's mark alone.
  const crowded = transfers && view === 'BOARD';
  // The list on the left is folded: the pipelines are tabs in its place (ADR-0404), and a select
  // on a window without room for them.
  const tabbed = pipelines.length > 0 && (!prefs.panelOpen || showsOverview);
  // A laptop's width goes to the tabs: the settings keep their mark, and their name for a reader.
  const settingsLabel = tabbed ? 'xl:max-[112rem]:sr-only' : undefined;
  const pipelineSelect = (
    <NativeSelect
      variant="filter"
      active={false}
      aria-label={t('sales.work.choosePipeline')}
      value={showsOverview ? 'overview' : (current?.id ?? '')}
      onChange={(event) => {
        if (event.target.value === 'overview') openOverview();
        else choose(Number.parseInt(event.target.value, 10));
      }}
    >
      {canOverview ? <option value="overview">{t('sales.overview.title')}</option> : null}
      {boards.flatMap((entry) =>
        pipelinesByKind(entry.pipelines).map((group) => (
          <optgroup
            key={`${entry.id}-${group.kind}`}
            label={t('sales.work.kindGroup', {
              board: entry.name,
              kind: t(`sales.work.kinds.${group.kind}`),
            })}
          >
            {group.pipelines.map((option) => {
              const open = counts.get(option.id);
              return (
                <option key={option.id} value={option.id}>
                  {open
                    ? t('sales.work.pipelineOption', { name: option.name, count: open })
                    : option.name}
                </option>
              );
            })}
          </optgroup>
        )),
      )}
    </NativeSelect>
  );

  const searchFor = (text: string) => {
    setSearch(text);
    setMany({ q: text.trim() || null });
  };
  const chooseAuthor = (author: number | undefined) => setFilters({ ...asked, author });
  const hallControl =
    tabled && table.data && table.data.halls.length > 1 ? (
      <SegmentedControl
        name={t('sales.transferBoard.halls')}
        options={['', ...table.data.halls.map((hall) => String(hall.pipelineId))]}
        value={allHalls ? '' : String(current.id)}
        label={(value) =>
          table.data?.halls.find((hall) => String(hall.pipelineId) === value)?.name ??
          t('sales.transferBoard.allHalls')
        }
        onChange={(value) =>
          value === '' ? update({ allHalls: true }) : choose(Number.parseInt(value, 10))
        }
      />
    ) : null;

  return (
    <div className="space-y-2">
      <PageHeader
        dense
        title={
          showsOverview
            ? t('sales.overview.title')
            : allHalls
              ? t('sales.transferBoard.title')
              : (current?.name ?? t('sales.work.title'))
        }
        switcher={
          tabbed ? (
            <>
              <PipelineTabs
                className="hidden xl:flex"
                boards={boards}
                current={showsOverview ? 'overview' : (current?.id ?? null)}
                counts={counts}
                onChoose={choose}
                onOverview={canOverview ? openOverview : undefined}
                onNear={readAhead}
              />
              <div className="xl:hidden">{pipelineSelect}</div>
            </>
          ) : undefined
        }
        meta={
          pipelines.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* The group, unless it reads as the pipeline already. */}
              {board && board.name !== current?.name ? <span>{board.name}</span> : null}
              <div className="lg:hidden">{pipelineSelect}</div>
            </div>
          ) : null
        }
        actions={
          <>
            {canOverview && !showsOverview ? (
              <Button
                variant="outline"
                size="sm"
                // Among the tabs already.
                className={tabbed ? 'xl:hidden' : undefined}
                onClick={openOverview}
              >
                <Gauge />
                {t('sales.overview.title')}
              </Button>
            ) : null}
            {isManager ? (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={board ? `/sales/boards/settings?board=${board.id}` : '/sales/boards/settings'}
                  title={t('sales.work.settings')}
                >
                  <Settings2 />
                  <span className={settingsLabel}>{t('sales.work.settings')}</span>
                </Link>
              </Button>
            ) : pipeline.data?.canManage ? (
              <Button
                variant="outline"
                size="sm"
                title={t('sales.work.settings')}
                onClick={() => setConfiguring(true)}
              >
                <Settings2 />
                <span className={settingsLabel}>{t('sales.work.settings')}</span>
              </Button>
            ) : null}
            {canCreate && current ? (
              <Button size="sm" onClick={() => setMany({ new: '1', stage: null })}>
                <Plus />
                {t('sales.orders.new')}
              </Button>
            ) : null}
          </>
        }
      />
      <ProblemAlert
        problem={
          problemFromError(tree.error) ??
          problemFromError(pipeline.error) ??
          problemFromError(table.error) ??
          exporting.problem
        }
      />
      {!tree.isPending && current === null ? (
        <EmptyState
          title={t('sales.work.empty')}
          action={
            isManager ? (
              <Button asChild variant="outline">
                <Link to="/sales/boards/settings">{t('sales.work.settings')}</Link>
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {current ? (
        <div className="flex items-start gap-4">
          {prefs.panelOpen && !showsOverview ? (
            <WorkPanel
              className="hidden lg:block"
              boards={boards}
              pipelineId={current.id}
              counts={counts}
              onNear={readAhead}
              onOverview={canOverview ? openOverview : undefined}
              onChoose={choose}
              onHide={() => update({ panelOpen: false })}
            />
          ) : null}
          {showsOverview ? (
            <div className="min-w-0 flex-1">
              <BoardOverview
                onOpenBoard={openBoard}
                onOpenOrder={(order) => {
                  setAround([]);
                  const section = tabParam(prefs.orderTab);
                  setParams({
                    view: 'board',
                    pipeline: String(order.pipelineId),
                    order: order.number ?? String(order.id),
                    ...(section ? { tab: section } : {}),
                  });
                }}
              />
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              {/* The table has them in its cells and heads. */}
              {tabled ? (
                <TransferWindows
                  board={table.data}
                  filters={tableFilters}
                  current={past ? DOCUMENTS_WINDOW : transferWindow}
                  onChoose={(next) => update({ transferWindow: next })}
                />
              ) : (
                <WaitingPapersStrip />
              )}
              {past ? (
                <TransferDocuments
                  filters={tableFilters}
                  halls={hallControl}
                  search={search}
                  onSearch={searchFor}
                  onAuthor={chooseAuthor}
                  onClear={narrowed ? clearFilters : undefined}
                />
              ) : (
                <FilterBar
                  end={
                    <>
                      {count !== null ? (
                        <span
                          className={cn(
                            'text-[0.8125rem] whitespace-nowrap text-muted-foreground',
                            crowded && 'max-xl:hidden',
                          )}
                        >
                          {t('sales.work.count', { count })}
                        </span>
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={exportOrders.isPending}
                        title={t('sales.work.export')}
                        onClick={downloadExcel}
                      >
                        <Download />
                        <span className={crowded ? 'max-xl:sr-only' : undefined}>
                          {t('sales.work.export')}
                        </span>
                      </Button>
                      {view === 'LIST' ? (
                        <ListColumnChooser
                          columns={columns}
                          kind={listKind(listFilters, pipeline.data ?? null)}
                        />
                      ) : null}
                      <DropdownMenu modal={false}>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm">
                            {view === 'BOARD' ? <Kanban /> : <List />}
                            {t('sales.work.display')}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuLabel>{t('sales.work.display')}</DropdownMenuLabel>
                          <DropdownMenuRadioGroup
                            value={view}
                            onValueChange={(value) => {
                              const next = WORK_VIEWS.find((entry) => entry === value);
                              if (next) showView(next);
                            }}
                          >
                            {WORK_VIEWS.map((entry) => (
                              <DropdownMenuRadioItem key={entry} value={entry}>
                                {t(`sales.work.views.${entry}`)}
                              </DropdownMenuRadioItem>
                            ))}
                          </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  }
                >
                  {!prefs.panelOpen ? (
                    <Button
                      variant="outline"
                      size="icon-sm"
                      className="hidden lg:inline-flex"
                      aria-label={t('sales.work.showPanel')}
                      title={t('sales.work.showPanel')}
                      onClick={() => update({ panelOpen: true })}
                    >
                      <PanelLeftOpen />
                    </Button>
                  ) : null}
                  {hallControl}
                  <WorkSearch
                    key={current.id}
                    // A till PC's window keeps the bar on one row.
                    className={tabled ? 'sm:w-52' : 'sm:w-60 xl:w-72'}
                    label={t(searchLabel)}
                    value={search}
                    onSearch={searchFor}
                  />
                  <OrderFinder onOpen={(id) => openAlone(id)} />
                  {tabled ? (
                    <AuthorSelect
                      authors={windowed ? authorsOf(windowed, tableFilters.hall) : []}
                      value={filters.author}
                      onChange={chooseAuthor}
                    />
                  ) : transfers ? (
                    <AuthorFilter
                      key={current.id}
                      pipelineId={current.id}
                      value={filters.author}
                      everyone={view === 'LIST'}
                      onChange={(next) => setFilters({ ...filters, author: next })}
                    />
                  ) : null}
                  {tabled ? null : (
                    <OrderFilterMenu kind={current.kind} filters={filters} onChange={setFilters} />
                  )}
                  {view === 'LIST' ? (
                    <ListFilterPills
                      pipeline={pipeline.data ?? null}
                      own={listFilters}
                      onChange={setListFilters}
                    />
                  ) : null}
                </FilterBar>
              )}
              {mover.failures.length > 0 ? (
                <div className="mb-3">
                  <MoveFailures mover={mover} />
                </div>
              ) : null}
              {tabled && !past ? (
                windowed ? (
                  <TransferBoard
                    window={transferWindow}
                    board={windowed}
                    filters={tableFilters}
                    onOpenOrder={(id, orders, section) => {
                      setAround(orders);
                      openOrder(id, section);
                    }}
                    onClear={narrowed ? clearFilters : undefined}
                  />
                ) : table.isPending ? (
                  <div aria-hidden className="h-64 animate-pulse rounded-xl bg-fill" />
                ) : null
              ) : null}
              {view === 'BOARD' && !transfers && pipeline.data ? (
                <BoardView
                  pipeline={pipeline.data}
                  filters={query}
                  mover={mover}
                  canCreate={canCreate}
                  onOpen={openAmong}
                  onNew={(stageId) => setMany({ new: '1', stage: String(stageId) })}
                  onShowStage={showStage}
                />
              ) : null}
              {view === 'LIST' ? (
                <ListView
                  pipeline={pipeline.data ?? null}
                  filters={query}
                  own={listFilters}
                  columns={columns}
                  openId={openId}
                  onOpen={openAmong}
                  onCount={setListCount}
                  onClearFilters={narrowed ? clearFilters : undefined}
                />
              ) : null}
            </div>
          )}
        </div>
      ) : null}
      <OrderPanel
        orderId={openId}
        around={around}
        mover={mover}
        tab={tab}
        onTab={(next) => {
          setMany({ tab: tabParam(next) });
          const section = orderTabOf(next);
          if (section) update({ orderTab: section });
        }}
        onStep={(id) => openOrder(id, tab)}
        onClose={() => setMany({ order: null, tab: null })}
        onShown={shown}
      />
      <MoveDialogs mover={mover} />
      <OrderCreateDialog
        open={creating}
        pipelineId={current?.id ?? null}
        stageId={newStage}
        onClose={() => setMany({ new: null, stage: null })}
        onCreated={(id) => openAlone(id, 'products')}
      />
      {configuring && current ? (
        <SheetFor
          pipelineId={current.id}
          boardId={current.boardId}
          boards={tree.data ?? []}
          onClose={() => setConfiguring(false)}
        />
      ) : null}
    </div>
  );
}
