import { useEffect, useRef, useState } from 'react';
import { idempotencyKey } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { Loader2, SendHorizontal, RotateCcw } from 'lucide-react';
import { useApiClient } from '@/app/api-client-context';
import { useHasPermission } from '@/app/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAiStatus } from '@/features/ai/api';
import { unwrap } from '@/lib/problem';
import { randomUuid } from '@/lib/uuid';
import { ARTICLES } from './content';
import { Answer } from './guide-answer';
import { guideError } from './guide-error';
import { guideFor, manualTurn, type Turn } from './guide-conversation';

const t = mn.guideHelp;
const catalog = ARTICLES.slice(0, 160);
const titles = catalog.map((a) => a.title.slice(0, 140));

export function GuideChat({
  initial,
  close,
  current,
  page,
}: {
  initial: string;
  close: () => void;
  current?: string;
  page?: string;
}) {
  const api = useApiClient();
  const canAsk = useHasPermission('ai.ask');
  const status = useAiStatus(canAsk);
  const available = canAsk && status.data?.provider === 'anthropic';
  const [useModel, setUseModel] = useState(false);
  const [turns, setTurns] = useState<Turn[]>(() =>
    initial ? [manualTurn(initial, undefined, current)] : [],
  );
  const [draft, setDraft] = useState('');
  const [waiting, setWaiting] = useState('');
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const last = turns.at(-1);
  useEffect(() => {
    anchor.current?.scrollIntoView?.({ block: 'start' });
    if (!waiting) input.current?.focus({ preventScroll: true });
  }, [turns, waiting]);

  async function send(value: string, retryLast = false) {
    const question = value.trim();
    if (!question || waiting || question.length > 300) return;
    setDraft('');
    const context = retryLast ? turns.slice(0, -1) : turns;
    const local = manualTurn(question, context.at(-1), current);
    // Explicit choices and high-impact decisions always follow the verified local instructions.
    if (
      !useModel ||
      !available ||
      local.pending ||
      last?.choices?.includes(question) ||
      local.hit?.article.slug === 'stock-loss' ||
      (last?.pending && local.hit)
    ) {
      setTurns([...turns, local]);
      return;
    }
    setWaiting(question);
    try {
      const history = context
        .slice(-4)
        .flatMap((turn) => [
          turn.question.slice(0, 300),
          (turn.reply || turn.hit?.article.title || t.clarify).slice(0, 300),
        ]);
      const response = unwrap(
        await api.POST('/api/v1/ai/guide/search', {
          params: { header: idempotencyKey(randomUuid()) },
          body: {
            question,
            titles,
            page: page?.slice(0, 100),
            history,
            excerpt: local.hit?.passage.slice(0, 1800),
          },
        }),
      );
      const article = catalog[response.index];
      const hit = article ? guideFor(article, response.keywords || question) : undefined;
      setTurns([...context, { question, reply: response.reply, hit }]);
    } catch (error) {
      setTurns([...context, { ...local, error: guideError(error) }]);
    } finally {
      setWaiting('');
    }
  }
  return (
    <>
      <div
        className="min-h-0 flex-1 space-y-5 overflow-y-auto py-2 pr-2"
        role="log"
        aria-live="polite"
      >
        {turns.length === 0 && !waiting ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed">{t.hello}</p>
            <div className="flex flex-wrap gap-2">
              {[t.guideQuestion, ...t.examples].map((example) => (
                <button
                  key={example}
                  type="button"
                  className="rounded-xl border px-3 py-2 text-left text-sm hover:bg-fill"
                  onClick={() => void send(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {turns.map((turn, i) => (
          <div key={i} ref={turn === last && !waiting ? anchor : null} className="space-y-3">
            <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-primary px-4 py-2 text-sm break-words text-primary-foreground">
              {turn.question}
            </p>
            {turn.error ? (
              <p role="status" className="rounded-xl bg-fill p-3 text-sm text-muted-foreground">
                {turn.error}
              </p>
            ) : null}
            {turn.reply ? (
              <p className="text-sm leading-relaxed whitespace-pre-wrap">{turn.reply}</p>
            ) : null}
            {turn === last && !waiting && turn.choices ? (
              <div className="flex flex-wrap gap-2">
                {turn.choices.map((choice) => (
                  <Button
                    type="button"
                    key={choice}
                    variant="outline"
                    size="sm"
                    onClick={() => void send(choice)}
                  >
                    {choice}
                  </Button>
                ))}
              </div>
            ) : null}
            {turn.hit ? (
              <Answer
                hit={turn.hit}
                question={turn.question}
                close={close}
                compact={!!turn.reply}
              />
            ) : null}
          </div>
        ))}
        {waiting ? (
          <div ref={anchor} className="space-y-2">
            <p className="text-right text-sm break-words">{waiting}</p>
            <p className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" />
              {t.wait}
            </p>
          </div>
        ) : null}
      </div>
      <div className="space-y-2 border-t pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {available ? (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={useModel}
                disabled={!!waiting}
                onChange={(e) => setUseModel(e.target.checked)}
              />
              {t.useAI}
            </label>
          ) : (
            <span className="text-muted-foreground">{t.aiOff}</span>
          )}
          {last ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={!!waiting}
              onClick={() => {
                setTurns([]);
                setDraft('');
              }}
            >
              <RotateCcw />
              {t.reset}
            </Button>
          ) : null}
        </div>
        {available && useModel ? <p className="text-xs text-muted-foreground">{t.aiNote}</p> : null}
        {available &&
        useModel &&
        last?.reply === t.clarify &&
        !waiting &&
        !draft &&
        last.question.length <= 300 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void send(last.question, true)}
          >
            {t.retryAI}
          </Button>
        ) : null}
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <Input
            ref={input}
            aria-label={t.follow}
            placeholder={last ? t.follow : t.placeholder}
            value={draft}
            maxLength={300}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing && e.key === 'Enter') e.preventDefault();
            }}
          />
          <Button
            size="icon"
            type="submit"
            disabled={!!waiting || !draft.trim()}
            aria-label={available && useModel ? t.aiSend : t.ask}
          >
            <SendHorizontal />
          </Button>
        </form>
      </div>
    </>
  );
}
