import { useCallback, useMemo, useState } from 'react';
import { useAuthState } from '@/app/auth-context';
import type { PanelTab } from './order-panel-tabs';
import { type TransferWindow, windowOf } from './transfer-rows';

export const WORK_VIEWS = ['BOARD', 'LIST'] as const;
export type WorkView = (typeof WORK_VIEWS)[number];

/** The warehouse sales page as this user left it in this browser (ADR-0057 #7, ADR-0050 style). */
export interface WorkPrefs {
  pipelineId: number | null;
  view: WorkView;
  /**
   * The list of boards on the left. Folded until the user opens it (ADR-0404): the pipelines are
   * tabs on top then, and its width is one more column of cards.
   */
  panelOpen: boolean;
  /** The transfer table shows every hall (ADR-0413); false: the hall chosen last. */
  allHalls: boolean;
  /** The transfer table's window looked at last: the main load, or the urgent orders. */
  transferWindow: TransferWindow;
  /** The section an order opens on: the one of these the user looked at last (ADR-0404). */
  orderTab: OrderTab;
}

/** The sections an order is worked on in; «Түүх» is looked up once and never opened by itself. */
const ORDER_TABS = ['overview', 'products'] as const satisfies readonly PanelTab[];
export type OrderTab = (typeof ORDER_TABS)[number];
export const orderTabOf = (value: unknown): OrderTab | undefined =>
  ORDER_TABS.find((tab) => tab === value);

const DEFAULTS: WorkPrefs = {
  pipelineId: null,
  view: 'BOARD',
  panelOpen: false,
  allHalls: true,
  transferWindow: 'LOAD',
  orderTab: 'overview',
};

function read(key: string): WorkPrefs {
  try {
    const text = window.localStorage.getItem(key);
    if (text === null) return DEFAULTS;
    const value = JSON.parse(text) as Partial<Record<keyof WorkPrefs, unknown>>;
    return {
      pipelineId: typeof value.pipelineId === 'number' ? value.pipelineId : null,
      view: WORK_VIEWS.find((view) => view === value.view) ?? 'BOARD',
      panelOpen: value.panelOpen === true,
      allHalls: value.allHalls !== false,
      transferWindow: windowOf(value.transferWindow) ?? 'LOAD',
      orderTab: orderTabOf(value.orderTab) ?? 'overview',
    };
  } catch {
    // Storage blocked or not JSON: the defaults.
    return DEFAULTS;
  }
}

function write(key: string, prefs: WorkPrefs): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(prefs));
  } catch {
    // Storage blocked or full: the choice lasts until the page is closed.
  }
}

/** The signed-in user's last pipeline, view, panel and order section (`tugeel.salesWork.v1:<userId>`). */
export function useWorkPrefs() {
  const auth = useAuthState();
  const userId = auth.status === 'authenticated' ? auth.me.id : 0;
  const key = `tugeel.salesWork.v1:${userId}`;
  const stored = useMemo(() => read(key), [key]);
  const [chosen, setChosen] = useState<{ key: string; prefs: WorkPrefs } | null>(null);
  const prefs = chosen?.key === key ? chosen.prefs : stored;
  const update = useCallback(
    (patch: Partial<WorkPrefs>) => {
      setChosen((previous) => {
        const base = previous?.key === key ? previous.prefs : read(key);
        const next = { ...base, ...patch };
        write(key, next);
        return { key, prefs: next };
      });
    },
    [key],
  );
  return { prefs, update };
}
