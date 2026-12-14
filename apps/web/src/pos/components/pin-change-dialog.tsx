import { type EdgePinChangeResponse, POS_LIMITS, pinWeakness } from '@tugeel/shared/pos';
import { CheckCircle2, KeyRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
import { typeDigits } from '../keys';
import { useKiosk } from '../kiosk-context';
import { useProblemText } from '../messages';
import { KioskAlert } from './layout';

/**
 * «ПИН солих» on the till's own menu (ADR-0360): the signed-in cashier types the PIN they have and a
 * new one twice. The centre checks the old one and keeps the new; with the centre out of reach the
 * PIN stays as it was. The admin's «Засах» in Bto still sets a forgotten one.
 */
export function PinChangeDialog(props: {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent size="sm" onCloseAutoFocus={props.onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound aria-hidden className="size-5 text-primary" />
            {t('posKiosk.pinChange.title')}
          </DialogTitle>
          <DialogDescription>{t('posKiosk.pinChange.description')}</DialogDescription>
        </DialogHeader>
        {props.open ? <PinChangeForm onClose={props.onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

type Field = 'oldPin' | 'newPin' | 'repeat';
const FIELDS: Field[] = ['oldPin', 'newPin', 'repeat'];

function PinChangeForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { client } = useKiosk();
  const problemText = useProblemText();
  const [values, setValues] = useState<Record<Field, string>>({
    oldPin: '',
    newPin: '',
    repeat: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<EdgePinChangeResponse | null>(null);
  const inputs = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});
  const length = POS_LIMITS.pinLength;

  useEffect(() => {
    inputs.current.oldPin?.focus();
  }, []);

  const set = (field: Field, value: string) => {
    const next = value.replace(/\D/g, '').slice(0, length);
    setValues((current) => ({ ...current, [field]: next }));
    if (next.length === length) {
      const following = FIELDS[FIELDS.indexOf(field) + 1];
      if (following) inputs.current[following]?.focus();
    }
  };

  const complete = FIELDS.every((field) => values[field].length === length);

  const submit = async () => {
    if (!complete || pending) return;
    const weakness = pinWeakness(values.newPin, values.oldPin);
    if (weakness) {
      setError(t(`posKiosk.pinChange.weak.${weakness}`));
      setValues((current) => ({ ...current, newPin: '', repeat: '' }));
      inputs.current.newPin?.focus();
      return;
    }
    if (values.newPin !== values.repeat) {
      setError(t('posKiosk.pinChange.mismatch'));
      setValues((current) => ({ ...current, repeat: '' }));
      inputs.current.repeat?.focus();
      return;
    }
    setPending(true);
    setError(null);
    try {
      setDone(await client.changePin({ oldPin: values.oldPin, newPin: values.newPin }));
    } catch (caught) {
      setError(problemText(caught));
      setValues({ oldPin: '', newPin: '', repeat: '' });
      inputs.current.oldPin?.focus();
    } finally {
      setPending(false);
    }
  };

  if (done) {
    return (
      <div className="flex flex-col items-center gap-4 py-2 text-center">
        <CheckCircle2 aria-hidden className="size-10 text-success" />
        <p className="text-[0.9375rem] font-medium" role="status">
          {t('posKiosk.pinChange.done')}
        </p>
        {done.live ? null : (
          <p className="text-sm text-muted-foreground">{t('posKiosk.pinChange.notLiveYet')}</p>
        )}
        <DialogFooter className="w-full">
          <Button type="button" className="h-11" onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {FIELDS.map((field) => (
        <label key={field} className="block space-y-1.5">
          <span className="text-sm font-medium">{t(`posKiosk.pinChange.${field}`)}</span>
          <Input
            ref={(element) => {
              inputs.current[field] = element;
            }}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={length}
            className="h-12 text-center font-mono text-2xl tracking-[0.5em] md:text-2xl"
            value={values[field]}
            onChange={(event) => set(field, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') return;
              typeDigits(event, values[field], (next) => set(field, next));
            }}
          />
        </label>
      ))}
      {error ? <KioskAlert>{error}</KioskAlert> : null}
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" className="h-11" disabled={!complete || pending}>
          {t('posKiosk.pinChange.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
