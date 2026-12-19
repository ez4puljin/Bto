import { lazy, Suspense, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

export const GuideHelp = lazy(() => import('./guide-help'));
export function HelpLauncher({ label = false }: { label?: boolean }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <>
      <Button
        type="button"
        variant={label ? 'outline' : 'ghost'}
        size={label ? 'default' : 'icon'}
        aria-label={t(label ? 'guideHelp.startChat' : 'guideHelp.open')}
        title={t('guideHelp.open')}
        onClick={() => setOpen(true)}
      >
        <CircleHelp />
        {label ? t('guideHelp.startChat') : null}
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <GuideHelp close={() => setOpen(false)} />
        </Suspense>
      ) : null}
    </>
  );
}
