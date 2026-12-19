import { useMutation } from '@tanstack/react-query';
import { idempotencyKey } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { ArrowRight, BookOpen, Loader2, Search, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAiStatus } from '@/features/ai/api';
import { useApiClient } from '@/app/api-client-context';
import { useAuthState, useHasPermission, useIsAdmin } from '@/app/auth-context';
import { navTrail, visibleNav } from '@/app/nav-items';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { unwrap } from '@/lib/problem';
import { randomUuid } from '@/lib/uuid';
import { articlePath } from './content';
import { type HelpHit, searchGuide } from './help-search';
import { parseMarkdown } from './markdown';
import { MarkdownView } from './markdown-view';

export default function GuideHelp({
  initial = '',
  close,
  askData,
}: {
  initial?: string;
  close: () => void;
  askData?: () => void;
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const current = navTrail(pathname)?.item;
  const [value, setValue] = useState(initial);
  const [selected, setSelected] = useState(0);
  const query = value.trim();
  const hits = useMemo(() => searchGuide(query, current?.to), [query, current?.to]);
  const active = hits[selected] ?? hits[0];
  const change = (text: string) => {
    setSelected(0);
    setValue(text);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        size="lg"
        guard={false}
        className="flex max-h-[85dvh] flex-col gap-4 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen className="size-5 text-primary" />
            {t('guideHelp.title')}
          </DialogTitle>
          <DialogDescription>{t('guideHelp.free')}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            className="pl-9"
            aria-label={t('guideHelp.hint')}
            placeholder={t('guideHelp.placeholder')}
            value={value}
            maxLength={600}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setSelected(0);
              }
            }}
          />
        </div>
        <div key={query + selected} className="min-h-0 space-y-4 overflow-y-auto pr-2">
          {active ? (
            <>
              {!query && current ? (
                <p className="text-xs font-medium text-muted-foreground">
                  {t('guideHelp.here')} · {t(current.label)}
                </p>
              ) : null}
              <Answer hit={active} question={query || active.article.title} close={close} />
              {hits.length > 1 ? (
                <section className="border-t pt-3">
                  <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                    {t('guideHelp.related')}
                  </h3>
                  {hits.map((hit, i) =>
                    hit === active ? null : (
                      <button
                        key={articlePath(hit.article)}
                        type="button"
                        className="block w-full rounded-lg p-2 text-left text-sm hover:bg-fill"
                        onClick={() => setSelected(i)}
                      >
                        {hit.article.title}
                      </button>
                    ),
                  )}
                </section>
              ) : null}
            </>
          ) : query ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('guideHelp.empty')}
            </p>
          ) : null}
          {!active || !query ? (
            <section>
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                {t('guideHelp.start')}
              </h3>
              {mn.guideHelp.examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => change(example)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left text-sm hover:bg-fill"
                >
                  {example}
                  <ArrowRight className="size-4 text-muted-foreground" />
                </button>
              ))}
            </section>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <Button variant="outline" size="sm" asChild>
            <Link to="/guide" onClick={close}>
              <BookOpen />
              {t('guideHelp.all')}
            </Link>
          </Button>
          {askData && value === initial ? (
            <Button size="sm" variant="ghost" onClick={askData}>
              {t('guideHelp.askData')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Answer({ hit, question, close }: { hit: HelpHit; question: string; close: () => void }) {
  const { t } = useTranslation();
  const auth = useAuthState();
  const admin = useIsAdmin();
  const canAsk = useHasPermission('ai.ask');
  const nav = visibleNav(auth.status === 'authenticated' ? auth.me.permissions : [], admin);
  const destination = nav
    .flatMap((group) => group.items)
    .find((item) => item.to === hit.to && !item.locked);
  const { pathname } = useLocation();
  const target =
    hit.article.slug === 'movement-history'
      ? '#movements-product'
      : hit.article.slug === 'receipt-create'
        ? 'a[href="/inventory/receipts/new"]'
        : null;
  const highlight =
    target && pathname === destination?.to ? document.querySelector<HTMLElement>(target) : null;
  const status = useAiStatus(canAsk);
  const api = useApiClient();
  const explain = useMutation({
    retry: false,
    mutationFn: async () =>
      unwrap(
        await api.POST('/api/v1/ai/guide', {
          params: { header: idempotencyKey(randomUuid()) },
          body: { question, excerpt: hit.passage.slice(0, 1800) },
        }),
      ),
  });
  const blocks = parseMarkdown(hit.passage).filter((b) => b.kind !== 'title');
  return (
    <article className="space-y-3">
      <h3 className="text-lg font-semibold">{hit.article.title}</h3>
      <div className="flex flex-wrap gap-2">
        {destination && pathname !== destination.to ? (
          <Button asChild size="sm">
            <Link to={destination.to} onClick={close}>
              {t('guideHelp.go', { page: t(destination.label) })}
              <ArrowRight />
            </Link>
          </Button>
        ) : null}
        {highlight ? (
          <Button
            size="sm"
            onClick={() => {
              close();
              requestAnimationFrame(() => {
                highlight.scrollIntoView?.({ block: 'center' });
                highlight.focus();
                highlight.animate?.(
                  [
                    { outline: '3px solid var(--primary)', outlineOffset: '4px' },
                    { outline: '3px solid transparent', outlineOffset: '4px' },
                  ],
                  { duration: 3200 },
                );
              });
            }}
          >
            {t('guideHelp.show')}
          </Button>
        ) : null}
        <Button asChild variant="outline" size="sm">
          <Link to={articlePath(hit.article)} onClick={close}>
            {t('guideHelp.full')}
          </Link>
        </Button>
      </div>
      {(hit.to && !destination) ||
      (hit.article.slug === 'receipt-create' &&
        auth.status === 'authenticated' &&
        !auth.me.permissions.includes('inventory.receipts.manage')) ? (
        <p className="text-xs text-muted-foreground">{t('guideHelp.restricted')}</p>
      ) : null}
      {canAsk && status.data ? (
        <div className="rounded-xl bg-fill p-3">
          {status.data?.provider !== 'anthropic' ? (
            <p className="text-xs text-muted-foreground">{t('guideHelp.off')}</p>
          ) : explain.data?.answer ? (
            <div role="status" className="space-y-2">
              <p className="flex items-center gap-2 text-xs font-semibold">
                <Sparkles className="size-4" />
                {t('guideHelp.output')}
              </p>
              <p className="whitespace-pre-wrap">{explain.data.answer}</p>
            </div>
          ) : explain.isError || explain.isSuccess ? (
            <p role="status" className="text-sm">
              {t('guideHelp.unavailable')}
            </p>
          ) : question.length > 300 ? (
            <p className="text-xs">{t('guideHelp.tooLong')}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => explain.mutate()}
                disabled={explain.isPending}
              >
                {explain.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />}
                {t('guideHelp.extra')}
              </Button>
              <p className="min-w-48 flex-1 text-xs text-muted-foreground">
                {t('guideHelp.safety')}
              </p>
            </div>
          )}
        </div>
      ) : null}
      <div
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a')) close();
        }}
      >
        <MarkdownView blocks={blocks} />
      </div>
    </article>
  );
}
