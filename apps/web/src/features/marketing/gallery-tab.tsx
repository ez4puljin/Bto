import { ImageOff, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import {
  type GalleryItem,
  useFetchGalleryPicture,
  useGallery,
  useGalleryPicture,
  useRemoveFromGallery,
} from './api';
import { FacebookPublishButton } from '@/features/facebook/publish-button';
import { ShareActions } from './share-actions';

/**
 * «Хадгалсан зургууд» (ADR-0264): every picture the company made, newest first, to look at again,
 * download, send to a chat or copy; its maker or the AI settings' holder takes one out.
 */
export function GalleryTab({ mayManage }: { mayManage: boolean }) {
  const { t } = useTranslation();
  const [mine, setMine] = useState(false);
  const gallery = useGallery(mine);
  const items = gallery.data?.pages.flatMap((page) => page.data) ?? [];
  const [viewing, setViewing] = useState<GalleryItem | null>(null);
  const [removing, setRemoving] = useState<GalleryItem | null>(null);
  const remove = useRemoveFromGallery();
  const fetchPicture = useFetchGalleryPicture();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('marketing.saved.hint')}</p>
        <Tabs value={mine ? 'mine' : 'all'} onValueChange={(next) => setMine(next === 'mine')}>
          <TabsList aria-label={t('marketing.saved.whose')}>
            <TabsTrigger value="all">{t('marketing.saved.all')}</TabsTrigger>
            <TabsTrigger value="mine">{t('marketing.saved.mine')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <ProblemAlert problem={problemFromError(gallery.error)} onRetry={gallery.refetch} />
      {gallery.isPending ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin" />
          {t('common.loading')}
        </p>
      ) : null}
      {gallery.isSuccess && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('marketing.saved.empty')}</p>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-4">
        {items.map((item) => (
          <Card key={item.id} className="flex flex-col">
            <CardContent className="flex flex-1 flex-col gap-3 pt-4">
              <button
                type="button"
                className="overflow-hidden rounded-lg border border-border"
                onClick={() => setViewing(item)}
                aria-label={t('marketing.saved.open', { title: item.skillTitle })}
              >
                <Thumb id={item.id} alt={item.skillTitle} />
              </button>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 text-sm">
                  <p className="truncate font-medium">{item.skillTitle}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {item.userName ?? t('marketing.usage.unknown')} ·{' '}
                    {formatUbMinute(item.createdAt)}
                  </p>
                </div>
                {item.mine || mayManage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('marketing.saved.remove')}
                    onClick={() => setRemoving(item)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                ) : null}
              </div>
              <ShareActions
                getBlob={() => fetchPicture(item.id)}
                fileName={`bto-${item.skillId}-${item.id}.png`}
                title={item.skillTitle}
              />
              <FacebookPublishButton imageId={item.id} />
            </CardContent>
          </Card>
        ))}
      </div>
      {gallery.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          className="self-center"
          disabled={gallery.isFetchingNextPage}
          onClick={() => void gallery.fetchNextPage()}
        >
          {gallery.isFetchingNextPage ? <Loader2 aria-hidden className="animate-spin" /> : null}
          {t('common.loadMore')}
        </Button>
      ) : null}
      {viewing ? (
        <Dialog open onOpenChange={(next) => (next ? undefined : setViewing(null))}>
          <DialogContent size="xl" guard={false}>
            <DialogHeader>
              <DialogTitle>{viewing.skillTitle}</DialogTitle>
              <DialogDescription>
                {viewing.userName ?? t('marketing.usage.unknown')} ·{' '}
                {formatUbMinute(viewing.createdAt)}
              </DialogDescription>
            </DialogHeader>
            <FullPicture id={viewing.id} alt={viewing.skillTitle} />
            <ShareActions
              size="default"
              getBlob={() => fetchPicture(viewing.id)}
              fileName={`bto-${viewing.skillId}-${viewing.id}.png`}
              title={viewing.skillTitle}
            />
            <FacebookPublishButton imageId={viewing.id} size="default" />
          </DialogContent>
        </Dialog>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={t('marketing.saved.removeTitle')}
        description={t('marketing.saved.removeBody')}
        confirmLabel={t('marketing.saved.remove')}
        pending={remove.isPending}
        problem={problemFromError(remove.error)}
        onClose={() => {
          setRemoving(null);
          remove.reset();
        }}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(removing.id, { onSuccess: () => setRemoving(null) });
        }}
      />
    </div>
  );
}

function Thumb(props: { id: number; alt: string }) {
  const picture = useGalleryPicture(props.id, true);
  const url = useBlobUrl(picture.data);
  if (picture.isError) {
    return (
      <div className="grid aspect-square w-full place-items-center bg-muted text-muted-foreground">
        <ImageOff aria-hidden className="size-8" />
      </div>
    );
  }
  return url ? (
    <img src={url} alt={props.alt} className="aspect-square w-full bg-muted object-contain" />
  ) : (
    <div className="aspect-square w-full animate-pulse bg-muted" />
  );
}

function FullPicture(props: { id: number; alt: string }) {
  const { t } = useTranslation();
  const picture = useGalleryPicture(props.id, false);
  const url = useBlobUrl(picture.data);
  if (picture.error) return <ProblemAlert problem={problemFromError(picture.error)} />;
  return url ? (
    <img src={url} alt={props.alt} className="mx-auto max-h-[65svh] w-auto rounded-lg" />
  ) : (
    <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
      <Loader2 aria-hidden className="size-4 animate-spin" />
      {t('common.loading')}
    </p>
  );
}

function useBlobUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return undefined;
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);
  return url;
}
