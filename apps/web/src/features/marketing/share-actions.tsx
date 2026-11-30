import { Copy, Download, Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { saveBlob } from '@/lib/download';
import { toast } from '@/lib/toast';

/**
 * Download, send and copy of one picture (ADR-0264). «Илгээх» opens the device's share sheet,
 * where Messenger and its group chats are offered (Android, Windows, iPad); where a browser has
 * none, the picture is copied instead, to be pasted into the chat. Messenger gives no way to post
 * into a group chat from a system, so a person always picks the chat.
 */
export function ShareActions(props: {
  getBlob: () => Promise<Blob>;
  fileName: string;
  title: string;
  size?: 'sm' | 'default';
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<'download' | 'share' | 'copy' | null>(null);
  const size = props.size ?? 'sm';

  const run = async (what: 'download' | 'share' | 'copy') => {
    setBusy(what);
    try {
      const blob = await props.getBlob();
      if (what === 'download') {
        saveBlob(blob, props.fileName);
        return;
      }
      if (what === 'share') {
        const file = new File([blob], props.fileName, { type: blob.type || 'image/png' });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: props.title });
          } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            throw error;
          }
          return;
        }
      }
      await copyPicture(blob);
      toast.success(
        what === 'share' ? t('marketing.share.copiedInstead') : t('marketing.share.copied'),
      );
    } catch {
      toast.warning(t('marketing.share.failed'));
    } finally {
      setBusy(null);
    }
  };

  const icon = (what: 'download' | 'share' | 'copy', Icon: typeof Download) =>
    busy === what ? <Loader2 aria-hidden className="animate-spin" /> : <Icon aria-hidden />;

  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" size={size} onClick={() => void run('share')} disabled={busy !== null}>
        {icon('share', Send)}
        {t('marketing.share.send')}
      </Button>
      <Button
        type="button"
        variant="outline"
        size={size}
        onClick={() => void run('download')}
        disabled={busy !== null}
      >
        {icon('download', Download)}
        {t('marketing.download')}
      </Button>
      <Button
        type="button"
        variant="outline"
        size={size}
        onClick={() => void run('copy')}
        disabled={busy !== null}
      >
        {icon('copy', Copy)}
        {t('marketing.share.copy')}
      </Button>
    </div>
  );
}

/** The clipboard takes PNG pictures only. */
async function copyPicture(blob: Blob): Promise<void> {
  const png = blob.type === 'image/png' ? blob : await toPng(blob);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

async function toPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('no png'))), 'image/png'),
  );
}
