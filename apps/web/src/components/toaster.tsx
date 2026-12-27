import { AlertTriangle, CircleCheck, Info, X } from 'lucide-react';
import { type CSSProperties, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { dismissToast, getToasts, pauseToasts, resumeToasts, subscribeToasts } from '@/lib/toast';
import { useFootSpace } from '@/lib/use-foot-bar';
import { cn } from '@/lib/utils';

/**
 * The toasts of `lib/toast` (ADR-0042): a dark pill at the bottom of the screen (at the top on
 * phones, above the keyboard), each one a polite `status` so screen readers read it once. Colours
 * are the theme's tokens turned around (ADR-0066): the text colour as the pill, white as its text,
 * the switch green for a success; a warning is the danger colour (ADR-0101's overdue reminder). A
 * toast may carry one step to take from it («Буцаах», ADR-0404).
 */
export function Toaster() {
  const { t } = useTranslation();
  const items = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  const footSpace = useFootSpace();
  if (items.length === 0) return null;
  return (
    <section
      aria-label={t('toast.region')}
      className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex flex-col items-center gap-2 px-4 md:top-auto md:bottom-[calc(1.5rem+var(--foot-space))] print:hidden"
      style={{ '--foot-space': footSpace } as CSSProperties}
      onMouseEnter={pauseToasts}
      onMouseLeave={resumeToasts}
    >
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          className={cn(
            'pointer-events-auto flex max-w-full items-center gap-2.5 rounded-full py-2 pr-2 pl-4 text-[0.8125rem] font-medium text-background shadow-popover animate-in fade-in-0 slide-in-from-bottom-2',
            item.tone === 'warning' ? 'bg-destructive' : 'bg-foreground/95',
          )}
        >
          {item.tone === 'success' ? (
            <CircleCheck aria-hidden className="size-4 shrink-0 text-toggle" />
          ) : item.tone === 'warning' ? (
            <AlertTriangle aria-hidden className="size-4 shrink-0" />
          ) : (
            <Info aria-hidden className="size-4 shrink-0 text-background/80" />
          )}
          <span className="min-w-0">{item.message}</span>
          {item.action ? (
            <button
              type="button"
              className="relative shrink-0 rounded-full bg-background/15 px-3 py-1 font-semibold hover:bg-background/25 focus-visible:outline-2 focus-visible:outline-background touch:after:absolute touch:after:-inset-2"
              onClick={() => {
                dismissToast(item.id);
                item.action?.run();
              }}
            >
              {item.action.label}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t('toast.dismiss')}
            className="grid size-6 shrink-0 place-items-center rounded-full text-background/70 hover:bg-background/15 hover:text-background focus-visible:outline-2 focus-visible:outline-background"
            onClick={() => dismissToast(item.id)}
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </div>
      ))}
    </section>
  );
}
