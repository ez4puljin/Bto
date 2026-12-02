import { CheckCircle2, Copy } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { FormFooter, FormRow, FormSection } from '@/components/form';
import { SegmentedControl } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { ProblemAlert } from '@/components/problem-alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { type FacebookSettings, useFacebookSettings, useUpdateFacebookSettings } from './api';

function CopyField({ id, value }: { id: string; value: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-2">
      <Input id={id} readOnly value={value} className="font-mono text-xs" />
      <Button
        type="button"
        variant="outline"
        aria-label={t('facebook.settings.copy')}
        onClick={() =>
          void navigator.clipboard
            .writeText(value)
            .then(() => toast.success(t('facebook.settings.copied')))
        }
      >
        <Copy />
      </Button>
    </div>
  );
}

const AI_MODES = ['DRAFT', 'AUTO'] as const;

function SettingsForm({ settings }: { settings: FacebookSettings }) {
  const { t } = useTranslation();
  const update = useUpdateFacebookSettings();
  const action = useAction();
  const [appSecret, setAppSecret] = useState('');
  const [pageToken, setPageToken] = useState('');
  const [groupUrl, setGroupUrl] = useState(settings.groupUrl ?? '');
  const groupChanged = groupUrl.trim() !== (settings.groupUrl ?? '');
  const [aiMode, setAiMode] = useState(settings.aiMode);
  const aiChanged = aiMode !== settings.aiMode;
  const webhookUrl = `${window.location.origin}${settings.webhookPath}`;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await update.mutateAsync({
        ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
        ...(pageToken.trim() ? { pageToken: pageToken.trim() } : {}),
        ...(groupChanged ? { groupUrl: groupUrl.trim() || null } : {}),
        ...(aiChanged ? { aiMode } : {}),
      });
      setAppSecret('');
      setPageToken('');
      toast.success(t('facebook.settings.saved'));
    });
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <FormSection
        title={t('facebook.settings.statusTitle')}
        description={
          settings.connected
            ? t('facebook.settings.connected', { page: settings.pageName ?? settings.pageId ?? '' })
            : t('facebook.settings.notConnected')
        }
      >
        <div className="flex flex-col gap-1 px-4 py-3 text-sm">
          {settings.connected ? (
            <p className="flex items-center gap-2 font-medium text-success">
              <CheckCircle2 className="size-4" />
              {settings.pageName}
            </p>
          ) : null}
          <p className="text-muted-foreground">
            {settings.lastEventAt
              ? t('facebook.settings.lastEvent', { at: formatUbMinute(settings.lastEventAt) })
              : t('facebook.settings.noEvent')}
          </p>
          {settings.lastBadSignatureAt ? (
            <p className="text-destructive">
              {t('facebook.settings.badSignature', {
                at: formatUbMinute(settings.lastBadSignatureAt),
              })}
            </p>
          ) : null}
          {settings.unreadable ? (
            <p className="text-destructive">{t('facebook.settings.unreadable')}</p>
          ) : null}
        </div>
      </FormSection>
      <FormSection
        step={1}
        title={t('facebook.settings.step1')}
        description={t('facebook.settings.step1Hint')}
      >
        <FormRow label={t('facebook.settings.webhookUrl')} htmlFor="fb-webhook-url">
          <CopyField id="fb-webhook-url" value={webhookUrl} />
        </FormRow>
        <FormRow label={t('facebook.settings.verifyToken')} htmlFor="fb-verify-token">
          <CopyField id="fb-verify-token" value={settings.verifyToken} />
        </FormRow>
      </FormSection>
      <FormSection
        step={2}
        title={t('facebook.settings.step2')}
        description={t('facebook.settings.step2Hint')}
      >
        <FormRow
          label={t('facebook.settings.appSecret')}
          htmlFor="fb-app-secret"
          hint={settings.hasAppSecret ? t('facebook.settings.savedSecret') : undefined}
        >
          <Input
            id="fb-app-secret"
            type="password"
            autoComplete="off"
            placeholder={settings.appSecretMask ?? undefined}
            value={appSecret}
            onChange={(event) => setAppSecret(event.target.value)}
          />
        </FormRow>
      </FormSection>
      <FormSection
        step={3}
        title={t('facebook.settings.step3')}
        description={t('facebook.settings.step3Hint')}
      >
        <FormRow
          label={t('facebook.settings.pageToken')}
          htmlFor="fb-page-token"
          hint={settings.hasPageToken ? t('facebook.settings.savedSecret') : undefined}
        >
          <Input
            id="fb-page-token"
            type="password"
            autoComplete="off"
            placeholder={settings.pageTokenMask ?? undefined}
            value={pageToken}
            onChange={(event) => setPageToken(event.target.value)}
          />
        </FormRow>
      </FormSection>
      <FormSection
        title={t('facebook.settings.aiTitle')}
        description={t('facebook.settings.aiHint')}
      >
        <div className="flex flex-col gap-2 px-4 py-3">
          <SegmentedControl
            options={AI_MODES}
            value={aiMode}
            name={t('facebook.settings.aiTitle')}
            label={(value) => t(`facebook.settings.aiModes.${value}`)}
            onChange={setAiMode}
          />
          <p className="text-sm text-muted-foreground">
            {t(`facebook.settings.aiModeHint.${aiMode}`)}
          </p>
        </div>
      </FormSection>
      <FormSection
        title={t('facebook.settings.groupTitle')}
        description={t('facebook.settings.groupHint')}
      >
        <FormRow label={t('facebook.settings.groupUrl')} htmlFor="fb-group-url">
          <Input
            id="fb-group-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://www.facebook.com/groups/…"
            value={groupUrl}
            onChange={(event) => setGroupUrl(event.target.value)}
          />
        </FormRow>
      </FormSection>
      {!settings.secretReady ? (
        <p className="text-sm text-destructive">{t('facebook.settings.secretMissing')}</p>
      ) : null}
      <ProblemAlert problem={action.problem} />
      <FormFooter>
        <Button asChild variant="outline">
          <Link to="/facebook">{t('common.cancel')}</Link>
        </Button>
        <Button
          type="submit"
          pending={update.isPending}
          disabled={!appSecret.trim() && !pageToken.trim() && !groupChanged && !aiChanged}
        >
          {t('common.save')}
        </Button>
      </FormFooter>
    </form>
  );
}

/** «Facebook холболт» (ADR-0276): the three steps that connect the company's Page to Bto. */
export function FacebookSettingsPage() {
  const { t } = useTranslation();
  const settings = useFacebookSettings();
  return (
    <div className="space-y-4">
      <PageHeader
        title={t('facebook.settings.title')}
        description={t('facebook.settings.description')}
        crumbs={[{ label: t('facebook.inbox.title'), to: '/facebook' }]}
      />
      <ProblemAlert problem={problemFromError(settings.error)} onRetry={settings.refetch} />
      {settings.data ? <SettingsForm settings={settings.data} /> : null}
    </div>
  );
}
