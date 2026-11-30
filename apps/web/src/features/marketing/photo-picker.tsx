import { ImagePlus, Loader2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/app/api-client-context';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { IMAGE_MAX_SIDE, resizeToJpeg } from '@/lib/image-resize';
import type { ProblemDetails } from '@tugeel/api-client';
import { problemFromError } from '@/lib/problem';
import { uploadFile } from '@/lib/upload';

const MAX_MARKETING_PHOTOS = 3;

export interface PickedPhoto {
  fileId: number;
  url: string;
}

/**
 * «Өөрийн зураг» of a marketing skill's window (ADR-0263): up to three photos  chosen and
 * scaled to 1280 px and uploaded as private `marketing.photo` files; the model is shown
 * them beside the product's own photo.
 */
export function PhotoPicker(props: {
  photos: PickedPhoto[];
  onChange: (photos: PickedPhoto[]) => void;
}) {
  const { t } = useTranslation();
  const api = useApiClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const room = MAX_MARKETING_PHOTOS - props.photos.length;

  const add = async (files: readonly File[]) => {
    const chosen = files.filter((file) => file.type.startsWith('image/')).slice(0, room);
    if (chosen.length === 0) return;
    setBusy(true);
    setProblem(null);
    setUnsupported(false);
    const added: PickedPhoto[] = [];
    try {
      for (const file of chosen) {
        let jpeg: Blob;
        try {
          jpeg = await resizeToJpeg(file, IMAGE_MAX_SIDE);
        } catch {
          setUnsupported(true);
          continue;
        }
        const fileId = await uploadFile(api, 'marketing.photo', jpeg);
        added.push({ fileId, url: URL.createObjectURL(jpeg) });
      }
    } catch (error) {
      setProblem(problemFromError(error));
    } finally {
      setBusy(false);
      if (added.length > 0) props.onChange([...props.photos, ...added]);
    }
  };

  const remove = (photo: PickedPhoto) => {
    URL.revokeObjectURL(photo.url);
    props.onChange(props.photos.filter((item) => item.fileId !== photo.fileId));
  };

  const picker = (
    <input
      ref={input}
      type="file"
      accept="image/png,image/jpeg,image/webp"
      multiple
      hidden
      onChange={(event) => {
        void add([...(event.target.files ?? [])]);
        event.target.value = '';
      }}
    />
  );

  return (
    <div className="flex flex-col gap-2">
      {picker}
      <div className="flex flex-wrap items-center gap-2">
        {props.photos.map((photo, index) => (
          <div key={photo.fileId} className="relative size-16">
            <img
              src={photo.url}
              alt={t('marketing.photos.alt', { n: index + 1 })}
              className="size-16 rounded-lg border border-border object-cover"
            />
            <button
              type="button"
              aria-label={t('marketing.photos.remove')}
              onClick={() => remove(photo)}
              className="absolute -top-2 -right-2 grid size-6 place-items-center rounded-full bg-background shadow ring-1 ring-border touch:size-8"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || room <= 0}
          onClick={() => input.current?.click()}
        >
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : <ImagePlus aria-hidden />}
          {t('marketing.photos.add')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('marketing.photos.hint')}</p>
      {unsupported ? (
        <p role="alert" className="text-sm text-destructive">
          {t('marketing.photos.unsupported')}
        </p>
      ) : null}
      <ProblemAlert problem={problem} />
    </div>
  );
}
