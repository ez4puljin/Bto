import { ArrowLeft, MessageSquareDashed, MessagesSquare, Send, Settings2 } from 'lucide-react';
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { EmptyState, ListCard, LoadMore, SegmentedControl } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { chatTime } from '@/features/chat/format';
import { problemFromError } from '@/lib/problem';
import { useAction } from '@/lib/use-action';
import { randomUuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import {
  type FacebookConversation,
  type FacebookMessage,
  useFacebookConversation,
  useFacebookConversations,
  useFacebookMessages,
  useFacebookMutations,
} from './api';

const TABS = ['ALL', 'UNREAD'] as const;
type Tab = (typeof TABS)[number];

function Row(props: { conversation: FacebookConversation; active: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const { conversation } = props;
  return (
    <li>
      <button
        type="button"
        aria-current={props.active ? 'true' : undefined}
        onClick={props.onOpen}
        className={cn(
          'flex w-full flex-col gap-1 border-b border-border/80 px-3.5 py-2.5 text-left transition-colors outline-none hover:bg-black/[0.03] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11',
          props.active && 'bg-secondary',
        )}
      >
        <span className="flex items-baseline gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-sm',
              conversation.unread > 0 ? 'font-semibold' : 'font-medium',
            )}
          >
            {conversation.name ?? t('facebook.inbox.unknownName')}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {chatTime(conversation.lastMessageAt)}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-muted-foreground">
            {conversation.lastMessageText ?? ''}
          </span>
          {conversation.unread > 0 ? (
            <span
              aria-label={t('facebook.inbox.unreadCount', { count: conversation.unread })}
              className="grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-full bg-primary px-1 text-[0.6875rem] leading-none font-semibold text-primary-foreground"
            >
              {conversation.unread > 99 ? '99+' : conversation.unread}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function Bubble({ message }: { message: FacebookMessage }) {
  const { t } = useTranslation();
  const mine = message.direction === 'OUT';
  return (
    <li className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start')}>
      {message.body ? (
        <div
          className={cn(
            'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap',
            mine
              ? 'rounded-br-md bg-primary text-primary-foreground'
              : 'rounded-bl-md bg-fill text-foreground',
          )}
        >
          {message.body}
        </div>
      ) : null}
      {message.attachments.map((attachment, index) =>
        attachment.type === 'image' && attachment.url ? (
          <a
            key={index}
            href={attachment.url}
            target="_blank"
            rel="noreferrer"
            className="block max-w-[60%] overflow-hidden rounded-xl border border-border"
          >
            <img src={attachment.url} alt={t('facebook.inbox.picture')} className="w-full" />
          </a>
        ) : (
          <a
            key={index}
            href={attachment.url ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="rounded-full border border-border px-2.5 py-0.5 text-xs text-link"
          >
            {t('facebook.inbox.attachment', { type: attachment.type })}
          </a>
        ),
      )}
      <span className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        {mine && message.sentByName ? <span>{message.sentByName}</span> : null}
        {mine && !message.sentInBto ? <span>{t('facebook.inbox.fromFacebook')}</span> : null}
        <span>{chatTime(message.sentAt)}</span>
      </span>
    </li>
  );
}

/** The reply box: Enter sends, Shift+Enter a new line; a failed send keeps the text. */
function Composer({ conversation }: { conversation: FacebookConversation }) {
  const { t } = useTranslation();
  const { reply } = useFacebookMutations();
  const action = useAction();
  const [text, setText] = useState('');
  const key = useRef<string | null>(null);
  const closed = conversation.window === 'CLOSED';
  const canSend = text.trim().length > 0 && !closed && !reply.isPending;
  const send = () => {
    if (!canSend) return;
    key.current ??= randomUuid();
    const sendKey = key.current;
    void action
      .run(() => reply.mutateAsync({ id: conversation.id, text: text.trim(), key: sendKey }))
      .then((ok) => {
        if (!ok) return;
        key.current = null;
        setText('');
      });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  return (
    <div className="flex flex-col gap-2 border-t border-border/80 p-3">
      {conversation.window !== 'OPEN' ? (
        <p className="text-xs text-muted-foreground">
          {t(`facebook.inbox.window.${conversation.window}`)}
        </p>
      ) : null}
      <ProblemAlert problem={action.problem} />
      <div className="flex items-end gap-2">
        <Textarea
          aria-label={t('facebook.inbox.replyLabel')}
          placeholder={t('facebook.inbox.replyPlaceholder')}
          value={text}
          rows={2}
          maxLength={2000}
          disabled={closed}
          className="max-h-40 min-h-12 flex-1 resize-none"
          onChange={(event) => {
            setText(event.target.value);
            key.current = null;
          }}
          onKeyDown={onKeyDown}
        />
        <Button pending={reply.isPending} disabled={!canSend} onClick={send}>
          <Send />
          {t('facebook.inbox.send')}
        </Button>
      </div>
    </div>
  );
}

function Pane(props: { id: number | null; onBack: () => void }) {
  const { t } = useTranslation();
  const conversation = useFacebookConversation(props.id);
  const messages = useFacebookMessages(props.id);
  const box = useRef<HTMLDivElement>(null);
  const list = messages.data?.data ?? [];
  const tail = list.at(-1)?.id ?? null;
  useLayoutEffect(() => {
    const element = box.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [props.id, tail]);

  if (props.id === null) {
    return (
      <ListCard className="hidden min-h-[24rem] lg:block">
        <EmptyState title={t('facebook.inbox.pick')} icon={MessageSquareDashed} />
      </ListCard>
    );
  }
  const data = conversation.data;
  const problem = problemFromError(conversation.error) ?? problemFromError(messages.error);
  return (
    <ListCard scroll beside className="flex min-h-[24rem] flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-border/80 px-3.5 py-2.5">
        <Button
          variant="ghost"
          size="icon-sm"
          className="lg:hidden"
          aria-label={t('facebook.inbox.back')}
          onClick={props.onBack}
        >
          <ArrowLeft />
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {data ? (data.name ?? t('facebook.inbox.unknownName')) : null}
        </h2>
        {data?.window === 'OPEN' ? (
          <Badge variant="secondary">{t('facebook.inbox.open')}</Badge>
        ) : null}
      </div>
      <ProblemAlert problem={problem} />
      <div
        ref={box}
        role="log"
        aria-label={t('facebook.inbox.messagesLabel')}
        className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3"
      >
        {messages.data?.hasOlder ? (
          <p className="mb-3 text-center text-xs text-muted-foreground">
            {t('facebook.inbox.olderHidden')}
          </p>
        ) : null}
        {list.length === 0 && !messages.isPending ? (
          <EmptyState title={t('facebook.inbox.noMessages')} icon={MessageSquareDashed} />
        ) : (
          <ul className="flex flex-col gap-3">
            {list.map((message) => (
              <Bubble key={message.id} message={message} />
            ))}
          </ul>
        )}
      </div>
      {data ? (
        <div className="shrink-0">
          <Composer key={data.id} conversation={data} />
        </div>
      ) : null}
    </ListCard>
  );
}

/**
 * «Facebook мессеж» (ADR-0276): the people who wrote to the company's Facebook Page, latest first,
 * and the open conversation with its reply box. New messages arrive by polling every few seconds.
 */
export function FacebookInboxPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const canSettings = useHasPermission('facebook.settings.manage');
  const tab: Tab = params.get('tab') === 'UNREAD' ? 'UNREAD' : 'ALL';
  const openId = Number.parseInt(params.get('c') ?? '', 10) || null;
  const list = useFacebookConversations(tab === 'UNREAD');
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  const { read } = useFacebookMutations();
  const markRead = read.mutate;
  const unreadOfOpen = rows.find((row) => row.id === openId)?.unread ?? 0;
  useEffect(() => {
    if (openId !== null) markRead(openId);
  }, [openId, unreadOfOpen, markRead]);

  const edit = (patch: Record<string, string | null>) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('facebook.inbox.title')}
        description={t('facebook.inbox.description')}
        actions={
          canSettings ? (
            <Button asChild variant="outline">
              <Link to="/facebook/settings">
                <Settings2 />
                {t('facebook.settings.title')}
              </Link>
            </Button>
          ) : null
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)]">
        <div className={cn('flex min-w-0 flex-col gap-3', openId === null ? '' : 'hidden lg:flex')}>
          <SegmentedControl
            options={TABS}
            value={tab}
            name={t('facebook.inbox.tabLabel')}
            label={(value) => t(`facebook.inbox.tabs.${value}`)}
            onChange={(value) => edit({ tab: value === 'ALL' ? null : value })}
          />
          <ProblemAlert problem={problemFromError(list.error)} onRetry={list.refetch} />
          <ListCard scroll beside>
            {rows.length === 0 && !list.isPending ? (
              <EmptyState title={t('facebook.inbox.empty')} icon={MessagesSquare} />
            ) : (
              <ul aria-label={t('facebook.inbox.listLabel')}>
                {rows.map((conversation) => (
                  <Row
                    key={conversation.id}
                    conversation={conversation}
                    active={conversation.id === openId}
                    onOpen={() => edit({ c: String(conversation.id) })}
                  />
                ))}
              </ul>
            )}
            <LoadMore query={list} />
          </ListCard>
        </div>
        <div className={openId === null ? 'hidden lg:block' : undefined}>
          <Pane id={openId} onBack={() => edit({ c: null })} />
        </div>
      </div>
    </div>
  );
}
