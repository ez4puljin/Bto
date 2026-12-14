import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/index.css';
import { i18n } from '@/lib/i18n';
import { tillFromAddress } from './address';
import { KioskApp } from './app';
import { browserVault } from './cart-vault';
import { EdgeClient, KioskCredentials } from './edge-client';
import { KhanTerminal } from './khan-terminal';
import { createKioskQueryClient } from './queries';

const container = document.getElementById('root');
if (!container) throw new Error('#root element missing');
document.title = i18n.t('posKiosk.title');

const addressTill = tillFromAddress(window.location);
const credentials = new KioskCredentials(undefined, addressTill);
const client = new EdgeClient(credentials);
// ADR-0208: the bank card terminal on this till PC, asked by this browser.
const terminal = new KhanTerminal();
// Owner 2026-12-14: the sale on screen outlives a power cut of this PC.
const vault = browserVault();

createRoot(container).render(
  <StrictMode>
    <KioskApp
      services={{ client, credentials, addressTill, terminal, ...(vault ? { vault } : {}) }}
      queryClient={createKioskQueryClient()}
    />
  </StrictMode>,
);
