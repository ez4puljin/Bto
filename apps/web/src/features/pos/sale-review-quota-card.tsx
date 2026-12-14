import { SALE_REVIEW_MAX_DAILY } from '@tugeel/shared/pos';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DetailCard, FieldList } from '@/components/detail';
import { FormFooter, FormRow, FormSection } from '@/components/form';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatTugrik } from '@/lib/money';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type PosSettings, usePosMutations } from './api';

const WHOLE = /^[1-9]\d{0,11}$/;
const COUNT = /^\d{1,3}$/;

/**
 * «Касс камер хяналтын норм» (ADR-0343, owner 2026-12-14): the admin sets how many high- and
 * low-amount receipts the camera operator checks each day, and the amount from which a receipt is
 * high; the staff app's «Касс камер хяналт» reads them on its next refresh.
 */
export function SaleReviewQuotaCard({ settings }: { settings: PosSettings }) {
  const { t } = useTranslation();
  return (
    <DetailCard
      title={t('pos.saleReviewQuota.title')}
      canEdit
      view={
        <div className="flex flex-col gap-3">
          <FieldList
            items={[
              {
                label: t('pos.saleReviewQuota.highDaily'),
                value: String(settings.saleReviewHighDaily),
              },
              {
                label: t('pos.saleReviewQuota.lowDaily'),
                value: String(settings.saleReviewLowDaily),
              },
              {
                label: t('pos.saleReviewQuota.highFrom'),
                value: formatTugrik(settings.saleReviewHighFrom),
              },
            ]}
          />
          <p className="text-xs text-muted-foreground">{t('pos.saleReviewQuota.note')}</p>
        </div>
      }
      edit={(close) => <SaleReviewQuotaForm settings={settings} onClose={close} />}
    />
  );
}

function SaleReviewQuotaForm({
  settings,
  onClose,
}: {
  settings: PosSettings;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutations = usePosMutations();
  const action = useAction();
  const [high, setHigh] = useState(String(settings.saleReviewHighDaily));
  const [low, setLow] = useState(String(settings.saleReviewLowDaily));
  const [from, setFrom] = useState(settings.saleReviewHighFrom.replace(/\.00$/, ''));
  const [checked, setChecked] = useState(false);
  const countOk = (value: string) =>
    COUNT.test(value) && Number.parseInt(value, 10) <= SALE_REVIEW_MAX_DAILY;
  const highOk = countOk(high);
  const lowOk = countOk(low);
  const fromOk = WHOLE.test(from);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!highOk || !lowOk || !fromOk) return;
    void action
      .run(async () => {
        await mutations.saveSettings.mutateAsync({
          saleReviewHighDaily: Number.parseInt(high, 10),
          saleReviewLowDaily: Number.parseInt(low, 10),
          saleReviewHighFrom: from,
        });
        toast.success(t('pos.settings.saved'));
      })
      .then((ok) => {
        if (ok) onClose();
      });
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FormSection>
        <FormRow
          label={t('pos.saleReviewQuota.highDaily')}
          htmlFor="review-high"
          error={checked && !highOk ? 'validation.reviewDaily' : undefined}
        >
          <Input
            id="review-high"
            inputMode="numeric"
            className="w-32 font-mono"
            value={high}
            onChange={(event) => setHigh(event.target.value.trim())}
          />
        </FormRow>
        <FormRow
          label={t('pos.saleReviewQuota.lowDaily')}
          htmlFor="review-low"
          error={checked && !lowOk ? 'validation.reviewDaily' : undefined}
        >
          <Input
            id="review-low"
            inputMode="numeric"
            className="w-32 font-mono"
            value={low}
            onChange={(event) => setLow(event.target.value.trim())}
          />
        </FormRow>
        <FormRow
          label={t('pos.saleReviewQuota.highFrom')}
          htmlFor="review-from"
          hint={t('pos.saleReviewQuota.highFromHint')}
          error={checked && !fromOk ? 'validation.wholeAmount' : undefined}
        >
          <Input
            id="review-from"
            inputMode="numeric"
            className="w-40 font-mono"
            value={from}
            onChange={(event) => setFrom(event.target.value.replace(/[\s,]/g, ''))}
          />
        </FormRow>
      </FormSection>
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={mutations.saveSettings.isPending}>
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}
