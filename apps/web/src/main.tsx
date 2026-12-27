import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import './index.css';
import { AppProviders } from '@/app/providers';
import { createAppRouter, preloadPageAt } from '@/app/router';
import { createBrowserSession } from '@/lib/api';
import { createQueryClient } from '@/lib/query-client';
import { reportWork } from '@/lib/unfinished-work';

const container = document.getElementById('root');
if (!container) throw new Error('#root element missing');

preloadPageAt(window.location.pathname);

const queryClient = createQueryClient();
reportWork(() => queryClient.isMutating() > 0);

createRoot(container).render(
  <StrictMode>
    <AppProviders session={createBrowserSession()} queryClient={queryClient}>
      <RouterProvider router={createAppRouter()} />
    </AppProviders>
  </StrictMode>,
);
