import dayjs from 'dayjs';
import {
  ArrowLeft,
  Bot,
  FileText,
  MessageSquareDashed,
  MessagesSquare,
  Paperclip,
  Send,
  Settings2,
  Sparkles,
} from 'lucide-react';
import {
  type ChangeEvent,
  Fragment,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { EmptyState, ListCard, LoadMore, SearchField, SegmentedControl } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { chatTime } from '@/features/chat/format';
import { BUSINESS_TZ, formatUbTime } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { cn } from '@/lib/utils';
import { randomUuid } from '@/lib/uuid';
import {
  type FacebookConversation,
  type FacebookMessage,
  useFacebookConversation,
  useFacebookConversations,
  useFacebookMessages,
  useFacebookMutations,
  useFacebookPicture,
  useFacebookSettings,
} from './api';

const TABS = ['ALL', 'UNREAD'] as const;
type Tab = (typeof TABS)[number];

/** Messenger takes files up to 25 MB; the same types the server accepts (facebook.attachment). */
const FILE_MAX_BYTES = 25 * 1024 * 1024;
const FILE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/gif,application/pdf,' +
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const AVATAR_TONES = [
  'bg-chart-1/15 text-chart-1',
  'bg-chart-2/15 text-chart-2',
  'bg-chart-3/15 text-chart-3',
  'bg-chart-4/15 text-chart-4',
  'bg-chart-5/15 text-chart-5',
] as const;

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts.at(-1)] : [parts[0]];
  return letters
    .map((part) => part?.[0] ?? '')
    .join('')
    .toUpperCase();
}

/**
 * A person's round mark: their Facebook picture when Meta shows it, otherwise their initials on a
 * tone that stays the same for the same conversation.
 */
function Avatar(props: { seed: number; name: string | null; size?: 'sm' | 'md' }) {
  const tone = AVATAR_TONES[props.seed % AVATAR_TONES.length];
  const picture = useFacebookPicture(props.seed).data;
  if (picture) {
    return (
      <img
        src={picture}
        alt=""
        aria-hidden
        className={cn(
          'shrink-0 rounded-full object-cover',
          props.size === 'sm' ? 'size-7' : 'size-10',
        )}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-full font-semibold',
        props.size === 'sm' ? 'size-7 text-[0.6875rem]' : 'size-10 text-sm',
        tone,
      )}
    >
      {props.name ? initialsOf(props.name) : <MessagesSquare className="size-4" />}
    </span>
  );
}

function Row(props: { conversation: FacebookConversation; active: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const { conversation } = props;
  const unread = conversation.unread > 0;
  return (
    <li>
      <button
        type="button"
        aria-current={props.active ? 'true' : undefined}
        onClick={props.onOpen}
        className={cn(
          'flex w-full items-center gap-3 border-b border-border/60 px-3.5 py-3 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11',
          props.active && 'bg-secondary hover:bg-secondary',
        )}
      >
        <Avatar seed={conversation.id} name={conversation.name} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-sm',
                unread ? 'font-semibold' : 'font-medium',
              )}
            >
              {conversation.name ?? t('facebook.inbox.unknownName')}
            </span>
            <span
              className={cn(
                'shrink-0 text-xs',
                unread ? 'font-semibold text-primary' : 'text-muted-foreground',
              )}
            >
              {chatTime(conversation.lastMessageAt)}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-[0.8125rem]',
                unread ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {conversation.lastMessageText ?? ''}
            </span>
            {unread ? (
              <span
                aria-label={t('facebook.inbox.unreadCount', { count: conversation.unread })}
                className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-[0.6875rem] leading-none font-semibold text-primary-foreground"
              >
                {conversation.unread > 99 ? '99+' : conversation.unread}
              </span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}

/** «Өнөөдөр», «Өчигдөр» or the date, between the messages of different days. */
function dayLabel(iso: string, today: string, yesterday: string): string {
  const day = dayjs(iso).tz(BUSINESS_TZ);
  const now = dayjs().tz(BUSINESS_TZ);
  if (day.isSame(now, 'day')) return today;
  if (day.isSame(now.subtract(1, 'day'), 'day')) return yesterday;
  return day.format('YYYY-MM-DD');
}

function Attachment(props: { attachment: FacebookMessage['attachments'][number]; mine: boolean }) {
  const { t } = useTranslation();
  const { attachment } = props;
  if (attachment.type === 'image' && attachment.url) {
    return (
      <a
        href={attachment.url}
        target="_blank"
        rel="noreferrer"
        className="block max-w-[min(60%,18rem)] overflow-hidden rounded-2xl border border-border"
      >
        <img src={attachment.url} alt={t('facebook.inbox.picture')} className="w-full" />
      </a>
    );
  }
  const label =
    attachment.name ?? t('facebook.inbox.attachment', { type: t('facebook.inbox.fileType') });
  const chip = (
    <>
      <FileText className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
  const className = cn(
    'flex max-w-[min(70%,20rem)] items-center gap-2 rounded-2xl border px-3 py-2 text-sm',
    props.mine
      ? 'border-primary/30 bg-primary/10 text-foreground'
      : 'border-border bg-background text-foreground',
  );
  return attachment.url ? (
    <a
      href={attachment.url}
      target="_blank"
      rel="noreferrer"
      className={cn(className, 'text-link')}
    >
      {chip}
    </a>
  ) : (
    <span className={className}>{chip}</span>
  );
}

function Bubble(props: {
  message: FacebookMessage;
  first: boolean;
  seed: number;
  name: string | null;
}) {
  const { t } = useTranslation();
  const { message } = props;
  const mine = message.direction === 'OUT';
  return (
    <li className={cn('flex items-end gap-2', mine ? 'justify-end' : 'justify-start')}>
      {!mine ? (
        props.first ? (
          <Avatar seed={props.seed} name={props.name} size="sm" />
        ) : (
          <span className="w-7 shrink-0" aria-hidden />
        )
      ) : null}
      <div className={cn('flex min-w-0 flex-1 flex-col gap-1', mine ? 'items-end' : 'items-start')}>
        {message.body ? (
          <div
            className={cn(
              'max-w-[min(75%,36rem)] rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap shadow-xs',
              mine
                ? message.byAi
                  ? 'rounded-br-md bg-info-soft text-foreground ring-1 ring-primary/20'
                  : 'rounded-br-md bg-primary text-primary-foreground'
                : 'rounded-bl-md bg-fill text-foreground',
            )}
          >
            {message.body}
          </div>
        ) : null}
        {message.attachments.map((attachment, index) => (
          <Attachment key={index} attachment={attachment} mine={mine} />
        ))}
        <span className="flex items-center gap-1.5 px-1 text-[0.6875rem] text-muted-foreground">
          {message.byAi ? (
            <span className="inline-flex items-center gap-1 font-medium text-primary">
              <Bot className="size-3" aria-hidden />
              {t('facebook.inbox.byAi')}
            </span>
          ) : null}
          {mine && message.sentByName ? <span>{message.sentByName}</span> : null}
          {mine && !message.sentInBto ? <span>{t('facebook.inbox.fromFacebook')}</span> : null}
          <span>{formatUbTime(message.sentAt)}</span>
        </span>
      </div>
    </li>
  );
}

/**
 * The reply box: Enter sends, Shift+Enter a new line; a failed send keeps the text. The paperclip
 * sends a file at once; «AI хариу» fills the box with the model's draft for the person to check.
 */
function Composer(props: { conversation: FacebookConversation; autoDraft: boolean }) {
  const { t } = useTranslation();
  const { conversation } = props;
  const { reply, sendFile, draft } = useFacebookMutations();
  const action = useAction();
  const [text, setText] = useState('');
  const key = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const drafted = useRef(false);
  const closed = conversation.window === 'CLOSED';
  const busy = reply.isPending || sendFile.isPending;
  const canSend = text.trim().length > 0 && !closed && !busy;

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
  const askDraft = () => {
    void action.run(async () => {
      const result = await draft.mutateAsync(conversation.id);
      setText(result.text);
      key.current = null;
    });
  };
  // DRAFT mode: a conversation that waits for an answer opens with the model's draft in the box.
  const waiting = props.autoDraft && !closed && conversation.unread > 0;
  useEffect(() => {
    if (!waiting || drafted.current) return;
    drafted.current = true;
    draft.mutate(conversation.id, {
      onSuccess: (result) => setText((current) => (current.trim() ? current : result.text)),
    });
  }, [waiting, conversation.id, draft]);

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > FILE_MAX_BYTES) {
      toast.warning(t('facebook.inbox.fileTooLarge'));
      return;
    }
    void action.run(async () => {
      await sendFile.mutateAsync({ id: conversation.id, file, key: randomUuid() });
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  return (
    <div className="flex flex-col gap-2 border-t border-border/80 bg-background p-3">
      {conversation.window !== 'OPEN' ? (
        <p className="rounded-md bg-warning-soft px-3 py-2 text-xs text-foreground">
          {t(`facebook.inbox.window.${conversation.window}`)}
        </p>
      ) : null}
      <ProblemAlert problem={action.problem} />
      <div className="flex flex-col rounded-2xl border border-input bg-background shadow-control focus-within:ring-2 focus-within:ring-ring">
        <Textarea
          aria-label={t('facebook.inbox.replyLabel')}
          placeholder={
            draft.isPending ? t('facebook.inbox.drafting') : t('facebook.inbox.replyPlaceholder')
          }
          value={text}
          rows={2}
          maxLength={2000}
          disabled={closed}
          className="max-h-48 min-h-14 flex-1 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
          onChange={(event) => {
            setText(event.target.value);
            key.current = null;
          }}
          onKeyDown={onKeyDown}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <input
            ref={picker}
            type="file"
            accept={FILE_ACCEPT}
            className="hidden"
            onChange={onPick}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={closed || busy}
            pending={sendFile.isPending}
            aria-label={t('facebook.inbox.attach')}
            title={t('facebook.inbox.attach')}
            onClick={() => picker.current?.click()}
          >
            <Paperclip />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={closed || draft.isPending}
            pending={draft.isPending}
            onClick={askDraft}
          >
            <Sparkles />
            {t('facebook.inbox.draft')}
          </Button>
          <span className="flex-1" />
          <Button size="sm" pending={reply.isPending} disabled={!canSend} onClick={send}>
            <Send />
            {t('facebook.inbox.send')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Pane(props: { id: number | null; autoDraft: boolean; onBack: () => void }) {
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
      <ListCard className="hidden min-h-[32rem] lg:block">
        <EmptyState title={t('facebook.inbox.pick')} icon={MessageSquareDashed} />
      </ListCard>
    );
  }
  const data = conversation.data;
  const problem = problemFromError(conversation.error) ?? problemFromError(messages.error);
  const today = t('facebook.inbox.today');
  const yesterday = t('facebook.inbox.yesterday');
  return (
    <ListCard scroll beside className="flex min-h-[32rem] flex-col">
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
        {data ? <Avatar seed={data.id} name={data.name} /> : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-sm font-semibold">
            {data ? (data.name ?? t('facebook.inbox.unknownName')) : null}
          </h2>
          {data?.lastIncomingAt ? (
            <span className="text-xs text-muted-foreground">
              {t('facebook.inbox.lastWrote', { at: chatTime(data.lastIncomingAt) })}
            </span>
          ) : null}
        </div>
        {data?.window === 'OPEN' ? (
          <Badge variant="secondary">{t('facebook.inbox.open')}</Badge>
        ) : null}
      </div>
      <ProblemAlert problem={problem} />
      <div
        ref={box}
        role="log"
        aria-label={t('facebook.inbox.messagesLabel')}
        className="min-h-0 flex-1 overflow-y-auto bg-muted/30 px-3.5 py-4"
      >
        {messages.data?.hasOlder ? (
          <p className="mb-3 text-center text-xs text-muted-foreground">
            {t('facebook.inbox.olderHidden')}
          </p>
        ) : null}
        {list.length === 0 && !messages.isPending ? (
          <EmptyState title={t('facebook.inbox.noMessages')} icon={MessageSquareDashed} />
        ) : (
          <ul className="flex flex-col gap-2">
            {list.map((message, index) => {
              const previous = list[index - 1];
              const label = dayLabel(message.sentAt, today, yesterday);
              const newDay = !previous || dayLabel(previous.sentAt, today, yesterday) !== label;
              const first = newDay || previous?.direction !== message.direction;
              return (
                <Fragment key={message.id}>
                  {newDay ? (
                    <li className="my-2 flex items-center gap-3 text-xs text-muted-foreground">
                      <span className="h-px flex-1 bg-border" />
                      <span className="font-medium">{label}</span>
                      <span className="h-px flex-1 bg-border" />
                    </li>
                  ) : null}
                  <Bubble
                    message={message}
                    first={first}
                    seed={data?.id ?? 0}
                    name={data?.name ?? null}
                  />
                </Fragment>
              );
            })}
          </ul>
        )}
      </div>
      {data ? (
        <div className="shrink-0">
          <Composer key={data.id} conversation={data} autoDraft={props.autoDraft} />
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
  const settings = useFacebookSettings(canSettings);
  const tab: Tab = params.get('tab') === 'UNREAD' ? 'UNREAD' : 'ALL';
  const openId = Number.parseInt(params.get('c') ?? '', 10) || null;
  const [search, setSearch] = useState('');
  const list = useFacebookConversations(tab === 'UNREAD');
  const all = list.data?.pages.flatMap((page) => page.data) ?? [];
  const needle = search.trim().toLowerCase();
  const rows = needle
    ? all.filter((row) =>
        [row.name ?? '', row.lastMessageText ?? ''].some((value) =>
          value.toLowerCase().includes(needle),
        ),
      )
    : all;
  const { read } = useFacebookMutations();
  const markRead = read.mutate;
  const unreadOfOpen = all.find((row) => row.id === openId)?.unread ?? 0;
  useEffect(() => {
    if (openId !== null) markRead(openId);
  }, [openId, unreadOfOpen, markRead]);
  // The model drafts on opening unless the AUTO mode answers by itself.
  const autoDraft = settings.data?.aiMode !== 'AUTO';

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
        description={t('facebook.inbox.subtitle')}
        actions={
          canSettings ? (
            <>
              {settings.data?.aiMode === 'AUTO' ? (
                <Badge variant="secondary" className="gap-1">
                  <Bot className="size-3.5" aria-hidden />
                  {t('facebook.inbox.autoOn')}
                </Badge>
              ) : null}
              <Button asChild variant="outline">
                <Link to="/facebook/settings">
                  <Settings2 />
                  {t('facebook.settings.title')}
                </Link>
              </Button>
            </>
          ) : null
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,24rem)_minmax(0,1fr)]">
        <div className={cn('flex min-w-0 flex-col gap-3', openId === null ? '' : 'hidden lg:flex')}>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              options={TABS}
              value={tab}
              name={t('facebook.inbox.tabLabel')}
              label={(value) => t(`facebook.inbox.tabs.${value}`)}
              onChange={(value) => edit({ tab: value === 'ALL' ? null : value })}
            />
            <SearchField
              className="min-w-0 flex-1 sm:w-auto"
              value={search}
              placeholder={t('facebook.inbox.search')}
              aria-label={t('facebook.inbox.search')}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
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
          <Pane id={openId} autoDraft={autoDraft} onBack={() => edit({ c: null })} />
        </div>
      </div>
    </div>
  );
}
