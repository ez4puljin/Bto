import { ExternalLink, Send, Sparkles } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasPermission } from '@/app/auth-context';
import { FormRow } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute } from '@/lib/dayjs';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { useFacebookCaption, useFacebookPosts, usePublishToFacebook } from './api';

/**
 * «Facebook-т нийтлэх» (ADR-0276 #5): a kept marketing picture published on the company's Page with
 * a text. Shown only to whoever may publish; the dialog lists the times it was published before.
 */
export function FacebookPublishButton(props: { imageId: number; size?: 'sm' | 'default' }) {
  const { t } = useTranslation();
  const allowed = useHasPermission('facebook.posts.publish');
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const key = useRef<string | null>(null);
  const publish = usePublishToFacebook();
  const posts = useFacebookPosts(props.imageId, open);
  const action = useAction();
  const draft = useFacebookCaption();
  const [note, setNote] = useState('');
  if (!allowed) return null;
  const write = () => {
    void action.run(async () => {
      const result = await draft.mutateAsync({ imageId: props.imageId, note });
      setCaption(result.caption);
      key.current = null;
    });
  };
  const submit = () => {
    key.current ??= randomUuid();
    const sendKey = key.current;
    void action
      .run(() => publish.mutateAsync({ imageId: props.imageId, caption, key: sendKey }))
      .then((ok) => {
        if (!ok) return;
        key.current = null;
        setCaption('');
        setOpen(false);
        toast.success(t('facebook.publish.done'));
      });
  };
  const published = (posts.data ?? []).filter((post) => post.status === 'PUBLISHED');
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size={props.size ?? 'sm'}
        onClick={() => setOpen(true)}
      >
        <Send aria-hidden />
        {t('facebook.publish.button')}
      </Button>
      {open ? (
        <Dialog open onOpenChange={(next) => (next ? undefined : setOpen(false))}>
          <DialogContent size="md">
            <DialogHeader>
              <DialogTitle>{t('facebook.publish.title')}</DialogTitle>
              <DialogDescription>{t('facebook.publish.description')}</DialogDescription>
            </DialogHeader>
            <FormRow label={t('facebook.publish.note')} htmlFor="fb-note">
              <div className="flex gap-2">
                <Input
                  id="fb-note"
                  maxLength={1000}
                  value={note}
                  placeholder={t('facebook.publish.notePlaceholder')}
                  onChange={(event) => setNote(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  pending={draft.isPending}
                  onClick={write}
                  className="shrink-0"
                >
                  <Sparkles aria-hidden />
                  {caption.trim() ? t('facebook.publish.rewrite') : t('facebook.publish.write')}
                </Button>
              </div>
            </FormRow>
            <FormRow label={t('facebook.publish.caption')} htmlFor="fb-caption">
              <Textarea
                id="fb-caption"
                rows={8}
                maxLength={5000}
                value={caption}
                onChange={(event) => {
                  setCaption(event.target.value);
                  key.current = null;
                }}
              />
            </FormRow>
            {published.length > 0 ? (
              <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
                {published.map((post) => (
                  <li key={post.id} className="flex items-center gap-2">
                    {t('facebook.publish.before', { at: formatUbMinute(post.createdAt) })}
                    {post.url ? (
                      <a href={post.url} target="_blank" rel="noreferrer" className="text-link">
                        <ExternalLink className="inline size-3.5" aria-hidden />
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            <ProblemAlert problem={action.problem} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="button" pending={publish.isPending} onClick={submit}>
                <Send aria-hidden />
                {t('facebook.publish.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
