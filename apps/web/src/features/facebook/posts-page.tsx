import {
  Copy,
  ExternalLink,
  Eye,
  MessageCircle,
  Newspaper,
  Reply,
  Send,
  Share2,
  ThumbsUp,
  UsersRound,
} from 'lucide-react';
import { type KeyboardEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, LoadMore } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { formatUbMinute } from '@/lib/dayjs';
import { formatCount } from '@/lib/money';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import {
  type FacebookComment,
  type FacebookPagePost,
  useFacebookComment,
  useFacebookComments,
  useFacebookPagePosts,
} from './api';

/** Facebook's own share window: the person picks a group, a chat or their timeline there. */
function shareUrl(link: string): string {
  return `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}`;
}

function Count(props: { icon: typeof Eye; label: string; value: number | null }) {
  const Icon = props.icon;
  return (
    <span
      className="inline-flex items-center gap-1 text-sm text-muted-foreground"
      title={props.label}
    >
      <Icon className="size-4" aria-hidden />
      <span className="sr-only">{props.label}</span>
      <span className="tabular-nums">{props.value === null ? '—' : formatCount(props.value)}</span>
    </span>
  );
}

function PostCard(props: {
  post: FacebookPagePost;
  groupUrl: string | null;
  onComments: () => void;
}) {
  const { t } = useTranslation();
  const { post } = props;
  const link = post.permalinkUrl;
  const copy = () => {
    if (!link) return;
    void navigator.clipboard
      .writeText(link)
      .then(() => toast.success(t('facebook.posts.copied')))
      .catch(() => toast.warning(t('facebook.posts.copyFailed')));
  };
  /** Meta lets no app post into a group: the link is copied and the group opened to paste it. */
  const toGroup = () => {
    if (!link || !props.groupUrl) return;
    window.open(props.groupUrl, '_blank', 'noreferrer');
    void navigator.clipboard
      .writeText(link)
      .then(() => toast.success(t('facebook.posts.groupCopied')))
      .catch(() => toast.warning(t('facebook.posts.copyFailed')));
  };
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
      {post.picture ? (
        <img
          src={post.picture}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="aspect-[4/3] w-full bg-muted object-cover"
        />
      ) : null}
      <div className="flex flex-1 flex-col gap-2 p-3">
        <span className="text-xs text-muted-foreground">{formatUbMinute(post.createdTime)}</span>
        <p className="line-clamp-4 text-sm whitespace-pre-line">
          {post.message ?? t('facebook.posts.noText')}
        </p>
        <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 pt-1">
          <Count icon={Eye} label={t('facebook.posts.viewers')} value={post.viewers} />
          <Count icon={ThumbsUp} label={t('facebook.posts.reactions')} value={post.reactions} />
          <Count icon={MessageCircle} label={t('facebook.posts.comments')} value={post.comments} />
          <Count icon={Share2} label={t('facebook.posts.shares')} value={post.shares} />
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="button" size="sm" onClick={props.onComments}>
            <MessageCircle aria-hidden />
            {t('facebook.posts.openComments')}
          </Button>
          {link ? (
            <>
              <Button asChild size="sm" variant="outline">
                <a href={shareUrl(link)} target="_blank" rel="noreferrer">
                  <Share2 aria-hidden />
                  {t('facebook.posts.share')}
                </a>
              </Button>
              {props.groupUrl ? (
                <Button type="button" size="sm" variant="outline" onClick={toGroup}>
                  <UsersRound aria-hidden />
                  {t('facebook.posts.toGroup')}
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="outline" onClick={copy}>
                <Copy aria-hidden />
                {t('facebook.posts.copyLink')}
              </Button>
              <Button asChild size="sm" variant="ghost">
                <a href={link} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden />
                  {t('facebook.posts.open')}
                </a>
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function CommentItem(props: {
  comment: FacebookComment;
  onReply?: (comment: FacebookComment) => void;
  nested?: boolean;
}) {
  const { t } = useTranslation();
  const { comment } = props;
  return (
    <li className={cn('flex flex-col gap-1', props.nested && 'ml-6 border-l border-border pl-3')}>
      <div
        className={cn(
          'rounded-lg px-3 py-2 text-sm',
          comment.fromPage ? 'bg-primary/10' : 'bg-secondary',
        )}
      >
        <div className="flex items-baseline gap-2">
          <span className="font-medium">
            {comment.fromPage
              ? t('facebook.posts.fromPage')
              : (comment.fromName ?? t('facebook.inbox.unknownName'))}
          </span>
          <span className="text-xs text-muted-foreground">
            {formatUbMinute(comment.createdTime)}
          </span>
        </div>
        <p className="whitespace-pre-line">{comment.message}</p>
      </div>
      {props.onReply ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => props.onReply?.(comment)}
        >
          <Reply aria-hidden />
          {t('facebook.posts.reply')}
        </Button>
      ) : null}
      {comment.replies.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {comment.replies.map((reply) => (
            <CommentItem key={reply.id} comment={reply} nested />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function CommentsDialog(props: { post: FacebookPagePost; onClose: () => void }) {
  const { t } = useTranslation();
  const comments = useFacebookComments(props.post.id);
  const send = useFacebookComment();
  const action = useAction();
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<FacebookComment | null>(null);
  const key = useRef<string | null>(null);
  const submit = () => {
    const message = text.trim();
    if (!message || send.isPending) return;
    key.current ??= randomUuid();
    const sendKey = key.current;
    void action
      .run(() =>
        send.mutateAsync({
          postId: props.post.id,
          parentId: replyTo?.id ?? null,
          message,
          key: sendKey,
        }),
      )
      .then((ok) => {
        if (!ok) return;
        key.current = null;
        setText('');
        setReplyTo(null);
      });
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };
  const rows = comments.data ?? [];
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('facebook.posts.commentsTitle')}</DialogTitle>
          <DialogDescription className="line-clamp-2">
            {props.post.message ?? t('facebook.posts.noText')}
          </DialogDescription>
        </DialogHeader>
        <ProblemAlert problem={problemFromError(comments.error)} onRetry={comments.refetch} />
        <div className="max-h-[50vh] min-h-24 overflow-y-auto">
          {rows.length === 0 && !comments.isPending ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t('facebook.posts.noComments')}
            </p>
          ) : (
            <ul className="flex flex-col gap-3" aria-label={t('facebook.posts.commentsTitle')}>
              {rows.map((comment) => (
                <CommentItem key={comment.id} comment={comment} onReply={setReplyTo} />
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          {replyTo ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Reply className="size-4" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {t('facebook.posts.replyingTo', {
                  name: replyTo.fromName ?? t('facebook.inbox.unknownName'),
                })}
              </span>
              <Button type="button" variant="ghost" size="sm" onClick={() => setReplyTo(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          ) : null}
          <ProblemAlert problem={action.problem} />
          <div className="flex items-end gap-2">
            <Textarea
              rows={2}
              maxLength={8000}
              value={text}
              placeholder={t('facebook.posts.commentPlaceholder')}
              aria-label={t('facebook.posts.commentPlaceholder')}
              onChange={(event) => {
                setText(event.target.value);
                key.current = null;
              }}
              onKeyDown={onKey}
            />
            <Button
              type="button"
              pending={send.isPending}
              disabled={!text.trim()}
              onClick={submit}
              aria-label={t('facebook.posts.sendComment')}
            >
              <Send aria-hidden />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Facebook постууд» (ADR-0276): the Page's latest posts as Meta reports them now, with how many
 * saw, liked, commented and shared each; the comments are read and answered as the Page, and a
 * post is shared through Facebook's own window (Meta lets no app post into a group or a chat).
 */
export function FacebookPostsPage() {
  const { t } = useTranslation();
  const posts = useFacebookPagePosts();
  const [open, setOpen] = useState<FacebookPagePost | null>(null);
  const rows = posts.data?.pages.flatMap((page) => page.data) ?? [];
  const groupUrl = posts.data?.pages[0]?.groupUrl ?? null;
  return (
    <div className="space-y-4">
      <PageHeader
        title={t('facebook.posts.title')}
        description={t('facebook.posts.description')}
        actions={
          groupUrl ? (
            <Button asChild variant="outline">
              <a href={groupUrl} target="_blank" rel="noreferrer">
                <UsersRound aria-hidden />
                {t('facebook.posts.openGroup')}
              </a>
            </Button>
          ) : null
        }
      />
      <ProblemAlert problem={problemFromError(posts.error)} onRetry={posts.refetch} />
      {rows.length === 0 && !posts.isPending ? (
        <EmptyState title={t('facebook.posts.empty')} icon={Newspaper} />
      ) : (
        <ul
          aria-label={t('facebook.posts.title')}
          className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,18rem),1fr))]"
        >
          {rows.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              groupUrl={groupUrl}
              onComments={() => setOpen(post)}
            />
          ))}
        </ul>
      )}
      <LoadMore query={posts} />
      {open ? <CommentsDialog post={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
