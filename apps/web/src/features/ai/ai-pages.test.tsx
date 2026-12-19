import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it, vi } from 'vitest';
import {
  ADMIN_ME,
  findSidebar,
  json,
  problem,
  renderApp,
  signedIn,
  WORKER_ME,
} from '@/test/render-app';

type Schemas = components['schemas'];
const STAMP = '2026-10-13T05:00:00.000Z';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SQL = 'SELECT name AS "Бараа", sum(stock_value) AS "Үнэлгээ" FROM stock GROUP BY 1';
const list = <T,>(data: T[], nextCursor: string | null = null) => json({ data, nextCursor });

const READY: Schemas['AiStatus'] = {
  configured: true,
  budget: 'NONE',
  datasets: ['products', 'stock'],
  database: true,
  provider: 'openai',
  model: 'test-model',
};

const question = (overrides: Partial<Schemas['AiQuestion']> = {}): Schemas['AiQuestion'] => ({
  id: 41,
  conversationId: 9,
  question: 'Аль бараа хамгийн их үнэлгээтэй вэ?',
  status: 'ANSWERED',
  kind: 'QUERY',
  sql: SQL,
  explanation: 'Үлдэгдлийн үнэлгээгээр эрэмбэлэв.',
  summary: 'Кока кола хамгийн их үнэлгээтэй байна.',
  errorCode: null,
  rowCount: 2,
  truncated: false,
  repaired: false,
  createdAt: STAMP,
  ...overrides,
});

const RESULT: Schemas['AiResult'] = {
  columns: [
    { name: 'Бараа', kind: 'text' },
    { name: 'Үнэлгээ', kind: 'number' },
  ],
  rows: [
    ['Кока кола', '1234567.50'],
    ['Ус', '48000.00'],
  ],
  truncated: false,
};

const conversation = (questions: Schemas['AiQuestion'][]) =>
  json({
    conversation: { id: 9, title: 'Үнэлгээ', createdAt: STAMP, updatedAt: STAMP },
    questions,
  });

const REPORT: Schemas['AiReport'] = {
  id: 5,
  name: 'Үнэлгээ',
  sql: SQL,
  sourceQuestionId: 41,
  createdBy: { id: 1, fullName: 'Админ Бат' },
  createdAt: STAMP,
  updatedAt: STAMP,
  canChange: true,
};

const AI_ROUTES = {
  'GET /api/v1/ai/status': () => json(READY),
  'GET /api/v1/ai/conversations': () => list([]),
};

describe('AI assistant pages (ADR-0045)', () => {
  it('shows the AI menu to holders of ai.ask only', async () => {
    renderApp('/', signedIn(ADMIN_ME, AI_ROUTES));
    const menu = await findSidebar();
    expect(within(menu).getByRole('link', { name: mn.nav.aiAssistant })).toHaveAttribute(
      'href',
      '/ai',
    );
    expect(within(menu).getByRole('link', { name: mn.nav.aiReports })).toHaveAttribute(
      'href',
      '/ai/reports',
    );
    // The top bar's «AI» menu, after «Апп» (owner 2026-12-02).
    expect(
      await within(screen.getByRole('banner')).findByRole('button', { name: mn.nav.modules.ai }),
    ).toBeInTheDocument();
  });

  it('hides the assistant from people without ai.ask', async () => {
    renderApp('/', signedIn(WORKER_ME, AI_ROUTES));
    const menu = await findSidebar();
    expect(within(menu).queryByRole('link', { name: mn.nav.aiAssistant })).toBeNull();
    expect(screen.queryByRole('button', { name: mn.nav.modules.ai })).toBeNull();
  });

  it('explains what to set while the assistant is not configured', async () => {
    renderApp(
      '/ai',
      signedIn(ADMIN_ME, {
        ...AI_ROUTES,
        'GET /api/v1/ai/status': () =>
          json({
            budget: 'NONE',
            datasets: [],
            configured: false,
            database: false,
            provider: null,
            model: null,
          }),
      }),
    );
    expect(await screen.findByText(mn.ai.notConfigured.title)).toBeInTheDocument();
    const box = screen.getByRole('textbox', { name: mn.ai.placeholder });
    expect(box).toBeDisabled();
    // A disabled box stays in the page's flow, under the examples.
    expect(box.closest('form')).not.toHaveAttribute('data-floating');
  });

  it('asks a question and shows the summary, the table and the folded SQL', async () => {
    let body: unknown = null;
    let key: string | null = null;
    const fetchMock = signedIn(ADMIN_ME, {
      ...AI_ROUTES,
      'POST /api/v1/ai/questions': async (request) => {
        body = await request.json();
        key = request.headers.get('Idempotency-Key');
        return json({ conversationId: 9, question: question(), result: RESULT }, 201);
      },
      'GET /api/v1/ai/conversations/9': () => conversation([question()]),
    });
    renderApp('/ai', fetchMock);
    const user = userEvent.setup();

    // An example fills the box; Enter sends it.
    await user.click(await screen.findByRole('button', { name: mn.ai.examples.topStockValue }));
    const box = screen.getByRole('textbox', { name: mn.ai.placeholder });
    expect(box).toHaveValue(mn.ai.examples.topStockValue);
    expect(box.closest('form')).not.toHaveAttribute('data-floating');
    await user.clear(box);
    await user.type(box, 'Аль бараа хамгийн их үнэлгээтэй вэ?{Enter}');

    expect(await screen.findByText('Кока кола хамгийн их үнэлгээтэй байна.')).toBeInTheDocument();
    expect(body).toEqual({ question: 'Аль бараа хамгийн их үнэлгээтэй вэ?' });
    expect(key).toMatch(UUID);
    const table = screen.getByRole('table', { name: 'Аль бараа хамгийн их үнэлгээтэй вэ?' });
    expect(within(table).getByRole('cell', { name: '1,234,567.50' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '48,000' })).toBeInTheDocument();
    expect(screen.getByText(mn.ai.answer.howComputed)).toBeInTheDocument();
    expect(screen.getByText(SQL)).toBeInTheDocument();
    // The new conversation shows its step at once: the empty page never comes back, and the
    // question box now floats at the foot of the window over the answers.
    expect(screen.queryByText(mn.ai.examplesTitle)).toBeNull();
    expect(box).toHaveValue('');
    expect(box.closest('form')).toHaveAttribute('data-floating', 'true');
  });

  it('says the first request is still running instead of showing an error', async () => {
    renderApp(
      '/ai',
      signedIn(ADMIN_ME, {
        ...AI_ROUTES,
        'POST /api/v1/ai/questions': () => problem('IDEMPOTENCY_KEY_IN_PROGRESS', 409),
      }),
    );
    const user = userEvent.setup();
    const box = await screen.findByRole('textbox', { name: mn.ai.placeholder });
    await waitFor(() => expect(box).toBeEnabled());
    await user.type(box, 'Үлдэгдэл?{Enter}');
    expect(await screen.findByText(mn.ai.stillWorking)).toBeInTheDocument();
    expect(screen.queryByText(mn.errors.IDEMPOTENCY_KEY_IN_PROGRESS)).toBeNull();
  });

  it('shows an opened conversation loading, never the examples of an empty page', async () => {
    renderApp(
      '/ai?c=9',
      signedIn(ADMIN_ME, {
        ...AI_ROUTES,
        'GET /api/v1/ai/conversations/9': () => new Promise<Response>(() => undefined),
      }),
    );
    await screen.findByRole('heading', { level: 1, name: mn.ai.title });
    expect(screen.getByRole('status')).toHaveTextContent(mn.common.loading);
    expect(screen.queryByText(mn.ai.examplesTitle)).toBeNull();
  });

  it('runs an older answer again for its rows and explains a failed one', async () => {
    let ran = 0;
    renderApp(
      '/ai?c=9',
      signedIn(ADMIN_ME, {
        ...AI_ROUTES,
        'GET /api/v1/ai/conversations/9': () =>
          conversation([
            question(),
            question({
              id: 42,
              question: 'Бүх хөдөлгөөн?',
              status: 'FAILED',
              summary: null,
              errorCode: '57014',
              rowCount: null,
            }),
          ]),
        'POST /api/v1/ai/questions/41/run': () => {
          ran += 1;
          return json(RESULT);
        },
      }),
    );
    const user = userEvent.setup();
    expect(await screen.findByText(mn.ai.reasons.TIMEOUT)).toBeInTheDocument();
    expect(screen.getByText(mn.ai.statuses.FAILED)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: mn.ai.answer.showTable }));
    expect(await screen.findByRole('cell', { name: '1,234,567.50' })).toBeInTheDocument();
    expect(ran).toBe(1);
  });

  it('saves an answer as a report under the name typed', async () => {
    let saved: unknown = null;
    renderApp(
      '/ai?c=9',
      signedIn(ADMIN_ME, {
        ...AI_ROUTES,
        'GET /api/v1/ai/conversations/9': () => conversation([question()]),
        'POST /api/v1/ai/reports': async (request) => {
          saved = await request.json();
          return json(REPORT, 201);
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.ai.answer.saveAsReport }));
    const dialog = within(await screen.findByRole('dialog'));
    const name = dialog.getByLabelText(mn.ai.report.nameLabel);
    expect(name).toHaveValue('Аль бараа хамгийн их үнэлгээтэй вэ?');
    await user.clear(name);
    await user.type(name, 'Үнэлгээ');
    await user.click(dialog.getByRole('button', { name: mn.ai.report.save }));
    expect(await screen.findByRole('status')).toHaveTextContent(mn.ai.report.saved);
    expect(saved).toEqual({ questionId: 41, name: 'Үнэлгээ' });
  });
});

describe('saved AI reports', () => {
  it('runs a report, and lets only its author rename or delete it', async () => {
    let deleted = false;
    renderApp(
      '/ai/reports',
      signedIn(ADMIN_ME, {
        ...AI_ROUTES,
        'GET /api/v1/ai/reports': () =>
          list(
            deleted
              ? [{ ...REPORT, id: 6, name: 'Бусдынх', canChange: false }]
              : [REPORT, { ...REPORT, id: 6, name: 'Бусдынх', canChange: false }],
          ),
        'POST /api/v1/ai/reports/5/run': () => json(RESULT),
        'DELETE /api/v1/ai/reports/5': () => {
          deleted = true;
          return new Response(null, { status: 204 });
        },
      }),
    );
    const user = userEvent.setup();
    expect(
      await screen.findByRole('button', { name: `${mn.ai.report.rename}: Үнэлгээ` }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${mn.ai.report.rename}: Бусдынх` })).toBeNull();
    expect(
      screen.getByRole('button', { name: `${mn.ai.report.run}: Бусдынх` }),
    ).toBeInTheDocument();

    // A run opens its rows in a panel named after the report, with the Excel button in its header.
    await user.click(screen.getByRole('button', { name: `${mn.ai.report.run}: Үнэлгээ` }));
    const panel = within(await screen.findByRole('dialog', { name: 'Үнэлгээ' }));
    expect(await panel.findByRole('cell', { name: '1,234,567.50' })).toBeInTheDocument();
    expect(panel.getByText(/Админ Бат ·/)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: mn.ai.answer.download })).toBeInTheDocument();
    await user.click(panel.getByRole('button', { name: mn.common.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: `${mn.ai.report.delete}: Үнэлгээ` }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: mn.ai.report.delete }));
    expect(await screen.findByRole('status')).toHaveTextContent(mn.ai.report.deleted);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: `${mn.ai.report.run}: Үнэлгээ` })).toBeNull(),
    );
  });

  it('points to the assistant while there is no report', async () => {
    renderApp(
      '/ai/reports',
      signedIn(ADMIN_ME, { ...AI_ROUTES, 'GET /api/v1/ai/reports': () => list([]) }),
    );
    const empty = (await screen.findByText(mn.ai.report.empty)).parentElement;
    if (!empty) throw new Error('no empty state');
    expect(within(empty).getByRole('link', { name: mn.nav.aiAssistant })).toHaveAttribute(
      'href',
      '/ai',
    );
  });
});

it('answers a how-to locally before offering a single paid explanation, never a SQL question', async () => {
  let payload: unknown;
  const ask = vi.fn(() => json({}, 500));
  renderApp(
    '/ai',
    signedIn(ADMIN_ME, {
      ...AI_ROUTES,
      'GET /api/v1/ai/status': () => json({ ...READY, provider: 'anthropic' }),
      'POST /api/v1/ai/questions': ask,
      'POST /api/v1/ai/guide': async (request) => {
        payload = await request.json();
        return json({ answer: 'Simple steps' }, 201);
      },
    }),
  );
  const user = userEvent.setup();
  const box = await screen.findByRole('textbox', { name: mn.ai.placeholder });
  await waitFor(() => expect(box).toBeEnabled());
  await user.type(box, 'orlogo yaj avah ve{Enter}');
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByRole('link', { name: mn.guideHelp.full })).toHaveAttribute(
    'href',
    '/guide/inventory/receipt-create',
  );
  expect(payload).toBeUndefined();
  await user.click(await dialog.findByRole('button', { name: mn.guideHelp.extra }));
  expect(await dialog.findByText('Simple steps')).toBeInTheDocument();
  expect(payload).toEqual({
    question: 'orlogo yaj avah ve',
    excerpt: expect.stringContaining(mn.inventory.receipts.create),
  });
  expect(ask).not.toHaveBeenCalled();
});
it('offers free instructions without ai.ask, with no paid button', async () => {
  renderApp('/guide', signedIn(WORKER_ME));
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: mn.guideHelp.open }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.click(dialog.getByText(mn.guideHelp.examples[2]!));
  expect(dialog.getByRole('link', { name: mn.guideHelp.full })).toHaveAttribute(
    'href',
    '/guide/inventory/movement-history',
  );
  expect(dialog.queryByRole('button', { name: mn.guideHelp.extra })).toBeNull();
});

it('asks before charging the driver and keeps the question across manual lookups', async () => {
  renderApp('/guide', signedIn(WORKER_ME));
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: mn.guideHelp.open }));
  const d = within(await screen.findByRole('dialog'));
  const t = mn.guideHelp;
  await user.type(
    d.getByRole('textbox', { name: t.follow }),
    'жолоочийн хорогдолыг яаж гаргах вж{Enter}',
  );
  expect(d.getByText(t.questionLoss)).toBeVisible();
  expect(d.queryByRole('link', { name: t.full })).toBeNull();
  await user.click(d.getByRole('button', { name: t.library }));
  await user.click(d.getByRole('button', { name: t.chat }));
  await user.type(d.getByRole('textbox', { name: t.follow }), 'жолоочоор{Enter}');
  expect(d.getByText(t.charge, { exact: false })).toBeVisible();
  expect(d.getByRole('link', { name: t.full })).toHaveAttribute(
    'href',
    '/guide/inventory/stock-loss',
  );
  await user.click(d.getByRole('button', { name: t.reset }));
  expect(d.queryByText(t.questionLoss)).toBeNull();
});
it('uses a short conversation only on request, and can recover from provider errors', async () => {
  const bodies: { history: string[]; question: string }[] = [];
  const prompt = 'Ямар цэснээс эхлэх вэ?';
  renderApp(
    '/ai',
    signedIn(ADMIN_ME, {
      ...AI_ROUTES,
      'GET /api/v1/ai/status': () => json({ ...READY, provider: 'anthropic' }),
      'POST /api/v1/ai/guide/search': async (request) => {
        bodies.push(await request.json());
        return bodies.length === 1
          ? json({ index: -1, keywords: '', reply: prompt }, 201)
          : json({ code: 'AI_PROVIDER_FAILED', params: { status: 404 } }, 502);
      },
    }),
  );
  const user = userEvent.setup();
  const t = mn.guideHelp;
  await user.click(await screen.findByRole('button', { name: t.startChat }));
  const d = within(await screen.findByRole('dialog'));
  expect(bodies).toHaveLength(0);
  await user.click(await d.findByRole('checkbox', { name: t.useAI }));
  const input = d.getByRole('textbox', { name: t.follow });
  await user.type(input, 'юм асууя{Enter}');
  expect(await d.findByText(prompt)).toBeVisible();
  await user.type(input, 'орлого яаж авах вэ{Enter}');
  expect(await d.findByText(t.modelError)).toBeVisible();
  expect(bodies[1]?.history).toEqual(['юм асууя', prompt]);
  expect(d.getByRole('link', { name: t.full })).toHaveAttribute(
    'href',
    '/guide/inventory/receipt-create',
  );
});
