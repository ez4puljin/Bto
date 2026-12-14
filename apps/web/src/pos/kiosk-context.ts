import { createContext, useContext, useSyncExternalStore } from 'react';
import type { CartVault } from './cart-vault';
import type { EdgeClient, KioskCredentials, KioskCredentialsState } from './edge-client';
import type { CardTerminalClient } from './khan-terminal';

export interface KioskServices {
  client: EdgeClient;
  credentials: KioskCredentials;
  /** ADR-0138: the POS the page was opened for (`…:7400/K1`); null: the start page. */
  addressTill?: string | null;
  /** Goes to another address (a POS's own page); the browser's by default. */
  navigate?: (url: string) => void;
  /** ADR-0208: the bank card terminal on this till PC; absent: card types are keyed by hand. */
  terminal?: CardTerminalClient;
  /** Owner 2026-12-14: the sale on screen kept on this PC's disk; absent: kept in the page only. */
  vault?: CartVault;
}

export const KioskContext = createContext<KioskServices | null>(null);

export function useKiosk(): KioskServices {
  const services = useContext(KioskContext);
  if (!services) throw new Error('useKiosk outside <KioskApp>');
  return services;
}

/** The device and session tokens as they change (pairing, PIN, sign-out, expiry). */
export function useCredentials(): KioskCredentialsState {
  const { credentials } = useKiosk();
  return useSyncExternalStore(
    credentials.subscribe,
    credentials.getSnapshot,
    credentials.getSnapshot,
  );
}
