import mn from '@tugeel/shared/i18n/mn.json';
import { ArrowRight, BookOpen, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { navTrail } from '@/app/nav-items';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { articlePath } from './content';
import { searchGuide } from './help-search';

import { Answer } from './guide-answer';
import { GuideChat } from './guide-chat';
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
  const [talk, setTalk] = useState(true);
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
        className="flex h-[min(46rem,88dvh)] max-h-[90dvh] flex-col gap-4 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen className="size-5 text-primary" />
            {t('guideHelp.title')}
          </DialogTitle>
          <DialogDescription>
            {talk ? t('guideHelp.chatHelp') : t('guideHelp.free')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button
            size="sm"
            aria-pressed={talk}
            variant={talk ? 'default' : 'outline'}
            onClick={() => setTalk(true)}
          >
            {t('guideHelp.chat')}
          </Button>
          <Button
            size="sm"
            aria-pressed={!talk}
            variant={!talk ? 'default' : 'outline'}
            onClick={() => setTalk(false)}
          >
            {t('guideHelp.library')}
          </Button>
        </div>
        <div className={talk ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <GuideChat
            initial={initial}
            close={close}
            current={current?.to}
            page={current ? t(current.label) : undefined}
          />
        </div>
        {!talk ? (
          <>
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
          </>
        ) : null}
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
