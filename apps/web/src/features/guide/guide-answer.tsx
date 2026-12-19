import { useMutation } from '@tanstack/react-query';
import { idempotencyKey } from '@tugeel/api-client';
import { ArrowRight, Loader2, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAiStatus } from '@/features/ai/api';
import { useApiClient } from '@/app/api-client-context';
import { useAuthState, useHasPermission, useIsAdmin } from '@/app/auth-context';
import { visibleNav } from '@/app/nav-items';
import { Button } from '@/components/ui/button';

import { unwrap } from '@/lib/problem';
import { randomUuid } from '@/lib/uuid';
import { articlePath } from './content';
import { type HelpHit } from './help-search';
import { parseMarkdown } from './markdown';
import { MarkdownView } from './markdown-view';

import { guideError } from './guide-error';

export function Answer({
  hit,
  question,
  close,
  compact = false,
}: {
  compact?: boolean;
  hit: HelpHit;
  question: string;
  close: () => void;
}) {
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
    hit.article.slug === 'stock-loss'
      ? 'a[href="/inventory/issues/new"]'
      : hit.article.slug === 'movement-history'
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
      (auth.status === 'authenticated' &&
        ((hit.article.slug === 'receipt-create' &&
          !auth.me.permissions.includes('inventory.receipts.manage')) ||
          (hit.article.slug === 'stock-loss' &&
            !auth.me.permissions.includes('inventory.issues.manage')))) ? (
        <p className="text-xs text-muted-foreground">{t('guideHelp.restricted')}</p>
      ) : null}
      {!compact && canAsk && status.data ? (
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
              {guideError(explain.error)}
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
        {compact ? (
          <details>
            <summary className="cursor-pointer text-sm text-primary">
              {t('guideHelp.steps')}
            </summary>
            <MarkdownView blocks={blocks} />
          </details>
        ) : (
          <MarkdownView blocks={blocks} />
        )}
      </div>
    </article>
  );
}
