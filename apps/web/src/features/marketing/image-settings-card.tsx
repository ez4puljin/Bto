import { Loader2, PlugZap, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/form';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { problemFromError, settle } from '@/lib/problem';
import { toast } from '@/lib/toast';
import {
  type ImageCheck,
  type ImageSettings,
  useImageSettings,
  useImageSettingsMutations,
} from './api';

const QUALITIES = ['low', 'medium', 'high'] as const;

function CheckLine({ check }: { check: ImageCheck }) {
  const { t } = useTranslation();
  if (check.ok) {
    return (
      <p role="status" className="text-sm text-success">
        {t('aiSettings.image.testOk')}
      </p>
    );
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {t(`aiSettings.image.failed.${check.reason ?? 'INVALID_RESPONSE'}`, { status: check.status })}
    </p>
  );
}

/**
 * «Тохиргоо → AI → Маркетингийн зураг» (ADR-0261): OpenAI's key for the advertising pictures,
 * typed by the owner and never shown again, with a free check; the model and the quality.
 */
export function ImageSettingsCard() {
  const { t } = useTranslation();
  const settings = useImageSettings();
  const view = settings.data;
  return (
    <Card role="region" aria-labelledby="marketing-image-title">
      <CardHeader>
        <CardTitle id="marketing-image-title">{t('aiSettings.image.title')}</CardTitle>
        <CardDescription>{t('aiSettings.image.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ProblemAlert problem={problemFromError(settings.error)} onRetry={settings.refetch} />
        {view ? <ImageSettingsForm key={view.updatedAt ?? 'new'} view={view} /> : null}
      </CardContent>
    </Card>
  );
}

function ImageSettingsForm({ view }: { view: ImageSettings }) {
  const { t } = useTranslation();
  const mutations = useImageSettingsMutations();
  const [key, setKey] = useState('');
  const [model, setModel] = useState(view.model);
  const [quality, setQuality] = useState(view.quality);
  const [brandName, setBrandName] = useState(view.brandName ?? '');
  const [check, setCheck] = useState<ImageCheck | null>(null);
  const typed = key.trim();
  const changed =
    typed.length >= 8 ||
    model.trim() !== view.model ||
    quality !== view.quality ||
    brandName.trim() !== (view.brandName ?? '');

  const save = async () => {
    const saved = await settle(
      mutations.update.mutateAsync({
        ...(typed ? { apiKey: typed } : {}),
        model: model.trim(),
        quality,
        brandName: brandName.trim() || null,
      }),
    );
    if (saved) {
      setKey('');
      toast.success(t('common.saved'));
    }
  };
  const removeKey = async () => {
    if (await settle(mutations.update.mutateAsync({ apiKey: null }))) {
      toast.success(t('aiSettings.image.keyRemoved'));
    }
  };
  const test = async () => {
    setCheck(null);
    const result = await settle(
      mutations.test.mutateAsync({ ...(typed ? { apiKey: typed } : {}), model: model.trim() }),
    );
    if (result) setCheck(result);
  };

  return (
    <>
      <ProblemAlert problem={problemFromError(mutations.update.error ?? mutations.test.error)} />
      {!view.secretReady ? (
        <Alert variant="destructive">
          <AlertDescription>{t('aiSettings.connection.secretMissing')}</AlertDescription>
        </Alert>
      ) : null}
      {view.keyUnreadable ? (
        <Alert variant="destructive">
          <AlertDescription>{t('aiSettings.connection.keyUnreadable')}</AlertDescription>
        </Alert>
      ) : null}
      <FormField
        label={t('aiSettings.image.key')}
        htmlFor="marketing-image-key"
        hint={
          view.keyHint
            ? `${t('aiSettings.image.keySaved', { hint: view.keyHint })} ${t('aiSettings.image.keyKeep')}`
            : t('aiSettings.image.keyHelp')
        }
      >
        <Input
          id="marketing-image-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="sm:w-80"
          placeholder={view.keyMask ?? undefined}
          disabled={!view.secretReady}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t('aiSettings.image.model')} htmlFor="marketing-image-model">
          <Input
            id="marketing-image-model"
            spellCheck={false}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        </FormField>
        <FormField label={t('aiSettings.image.quality')} htmlFor="marketing-image-quality">
          <NativeSelect
            id="marketing-image-quality"
            value={quality}
            onChange={(event) => setQuality(event.target.value as ImageSettings['quality'])}
          >
            {QUALITIES.map((option) => (
              <option key={option} value={option}>
                {t(`aiSettings.image.qualities.${option}`)}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      </div>
      <FormField
        label={t('aiSettings.image.brandName')}
        htmlFor="marketing-image-brand"
        hint={t('aiSettings.image.brandHint')}
      >
        <Input
          id="marketing-image-brand"
          className="sm:w-80"
          maxLength={80}
          value={brandName}
          onChange={(event) => setBrandName(event.target.value)}
        />
      </FormField>
      {check ? <CheckLine check={check} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={!changed || !model.trim() || mutations.update.isPending}
          onClick={() => void save()}
        >
          {t('aiSettings.image.save')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={(!typed && !view.keyHint) || mutations.test.isPending}
          onClick={() => void test()}
        >
          {mutations.test.isPending ? (
            <Loader2 aria-hidden className="animate-spin" />
          ) : (
            <PlugZap aria-hidden />
          )}
          {t('aiSettings.image.test')}
        </Button>
        {view.keyHint ? (
          <Button
            type="button"
            variant="ghost"
            disabled={mutations.update.isPending}
            onClick={() => void removeKey()}
          >
            <Trash2 aria-hidden />
            {t('aiSettings.image.removeKey')}
          </Button>
        ) : null}
      </div>
    </>
  );
}
