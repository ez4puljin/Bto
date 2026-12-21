import { Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { FormField } from '@/components/form';
import { PageHeader } from '@/components/page-header';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { GalleryTab } from './gallery-tab';
import { type PictureProduct, type PriceMode, priceOf } from './picture-products';
import { ProductListField } from './product-list-field';
import { type PickedPhoto, PhotoPicker } from './photo-picker';
import { ShareActions } from './share-actions';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { problemFromError } from '@/lib/problem';
import {
  adImageFailureCodeOf,
  adImageFailureOf,
  type MarketingSkill,
  type MarketingSkillField,
  type ProductFacts,
  pngBlobOf,
  useAdImage,
  useMarketingSkills,
  useFetchProductFacts,
  useMarketingStatus,
  useRefreshGallery,
  useStartAdImage,
} from './api';
import { UsageTab } from './usage-tab';

/** A picture asked for on this visit: its id and the skill it was made with. */
interface Made {
  id: string;
  skill: MarketingSkill;
}

/**
 * «Маркетингийн зураг» (ADR-0261): the skills of the server's `skills/*.md` as cards; a card opens
 * a window with that skill's fields, and «Зураг үүсгэх» makes a new advertising picture shown in
 * the window, to download. The pictures of this visit stay below the cards until the page closes;
 * nothing is stored on the server.
 */
export function MarketingPage() {
  const { t } = useTranslation();
  const mayConfigure = useHasPermission('ai.settings.manage');
  const [search, setSearch] = useSearchParams();
  // ADR-0262: the usage is the AI settings holder's, like the key; the kept pictures are everyone's
  // who makes them (ADR-0264).
  const asked = search.get('tab');
  const tab = asked === 'saved' ? 'saved' : mayConfigure && asked === 'usage' ? 'usage' : 'make';
  return (
    <>
      <PageHeader title={t('marketing.title')} description={t('marketing.description')} />
      <Tabs
        value={tab}
        onValueChange={(next) => setSearch(next === 'make' ? {} : { tab: next }, { replace: true })}
      >
        <TabsList aria-label={t('marketing.tabs.label')} className="mb-4">
          <TabsTrigger value="make">{t('marketing.tabs.make')}</TabsTrigger>
          <TabsTrigger value="saved">{t('marketing.tabs.saved')}</TabsTrigger>
          {mayConfigure ? (
            <TabsTrigger value="usage">{t('marketing.tabs.usage')}</TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent value="make">
          <MakeTab mayConfigure={mayConfigure} />
        </TabsContent>
        <TabsContent value="saved">
          <GalleryTab mayManage={mayConfigure} />
        </TabsContent>
        {mayConfigure ? (
          <TabsContent value="usage">
            <UsageTab />
          </TabsContent>
        ) : null}
      </Tabs>
    </>
  );
}

/** The skills' cards, the window of the chosen one and this visit's pictures. */
function MakeTab({ mayConfigure }: { mayConfigure: boolean }) {
  const { t } = useTranslation();
  const skills = useMarketingSkills();
  const status = useMarketingStatus();
  const [open, setOpen] = useState<MarketingSkill | null>(null);
  const [made, setMade] = useState<Made[]>([]);

  return (
    <>
      <div className="flex flex-col gap-4">
        <ProblemAlert
          problem={problemFromError(skills.error ?? status.error)}
          onRetry={skills.error ? skills.refetch : undefined}
        />
        {status.data && !status.data.configured ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span>
                {t('marketing.notConfigured')}{' '}
                {mayConfigure
                  ? t('marketing.notConfiguredAdmin')
                  : t('marketing.notConfiguredStaff')}
              </span>
              {mayConfigure ? (
                <Button asChild size="sm" variant="outline">
                  <Link to="/settings?tab=ai">{t('marketing.openSettings')}</Link>
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {skills.data && skills.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('marketing.empty')}</p>
        ) : null}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-4">
          {(skills.data ?? []).map((skill) => (
            <Card key={skill.id} className="flex flex-col">
              <CardHeader>
                <CardTitle className="flex items-start justify-between gap-2">
                  <span>{skill.title}</span>
                  <Badge variant="secondary">{t(`marketing.shapes.${skill.shape}`)}</Badge>
                </CardTitle>
                <CardDescription>{skill.description}</CardDescription>
              </CardHeader>
              <CardContent className="mt-auto">
                <Button type="button" className="w-full" onClick={() => setOpen(skill)}>
                  <Sparkles aria-hidden />
                  {t('marketing.pick')}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
        {made.length > 0 ? (
          <section aria-labelledby="marketing-gallery" className="flex flex-col gap-2">
            <h2 id="marketing-gallery" className="text-base font-semibold">
              {t('marketing.gallery')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('marketing.galleryHint')}</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4">
              {made.map((item) => (
                <Card key={item.id}>
                  <CardContent className="flex flex-col gap-2 pt-4">
                    <PictureView id={item.id} skill={item.skill} />
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ) : null}
      </div>
      {open ? (
        <SkillDialog
          key={open.id}
          skill={open}
          onClose={() => setOpen(null)}
          onStarted={(id) => setMade((list) => [{ id, skill: open }, ...list])}
        />
      ) : null}
    </>
  );
}

/** The window of one skill: its fields, then the picture as it is made. */
function SkillDialog(props: {
  skill: MarketingSkill;
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { skill } = props;
  const start = useStartAdImage();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      skill.fields.flatMap((field): [string, string][] => {
        if (field.type === 'select' && field.required && field.options.length > 0) {
          return [[field.key, field.options[0] ?? '']];
        }
        return field.type === 'check' && field.checked ? [[field.key, '1']] : [];
      }),
    ),
  );
  const facts = useFetchProductFacts();
  // owner 2026-12-21: several products on one picture, each with its price from the chosen list
  const productField = skill.fields.find((field) => field.type === 'product') ?? null;
  const [items, setItems] = useState<PictureProduct[]>([]);
  const [mode, setMode] = useState<PriceMode>(() => defaultMode(skill, productField));
  const fillFirst = (known: ProductFacts, chosen: PriceMode) => {
    // the first product's own facts fill the skill's fields that ask (ADR-0265); its price is
    // the product's row, and the struck price and percent follow the chosen list
    const list =
      chosen === 'RETAIL' ? known.retail : chosen === 'WHOLESALE' ? known.wholesale : null;
    const next: Record<string, string> = {};
    for (const field of skill.fields) {
      if (!field.fill || field.fill === 'price') continue;
      if (field.fill === 'name') next[field.key] = known.name;
      else if (chosen === 'MANUAL') continue;
      else if (field.fill === 'regularPrice') next[field.key] = list?.regularPrice ?? '';
      else if (field.fill === 'discount') next[field.key] = list?.discount ?? '';
    }
    setValues((before) => ({ ...before, ...next }));
    setMissing((before) => before.filter((key) => !(key in next) || !next[key]));
  };
  const addProduct = async (id: number, name: string) => {
    if (items.some((item) => item.id === id)) return;
    const first = items.length === 0;
    setItems((before) => [...before, { id, name, price: '', typed: false, facts: null }]);
    setMissing((before) => before.filter((key) => key !== productField?.key));
    try {
      const known = await facts(id);
      setItems((before) =>
        before.map((item) =>
          item.id === id
            ? { ...item, facts: known, price: item.typed ? item.price : priceOf(known, mode) }
            : item,
        ),
      );
      if (first) fillFirst(known, mode);
    } catch {
      // the price stays empty: the person types it
      setItems((before) =>
        before.map((item) => (item.id === id ? { ...item, facts: { name, ...NO_FACTS } } : item)),
      );
    }
  };
  const changeMode = (next: PriceMode) => {
    setMode(next);
    setItems((before) =>
      before.map((item) => (item.typed ? item : { ...item, price: priceOf(item.facts, next) })),
    );
    const first = items[0]?.facts;
    if (first && items.length === 1) fillFirst(first, next);
  };
  const priceFieldShown = (field: MarketingSkillField) => {
    if (!productField || !field.fill || items.length === 0) return true;
    if (field.fill === 'price') return false;
    if (field.fill === 'regularPrice' || field.fill === 'discount') return items.length === 1;
    return true;
  };
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  useRevokeOnUnmount(photos);
  const [missing, setMissing] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  const set = (key: string, value: string) => {
    setValues((before) => ({ ...before, [key]: value }));
    setMissing((before) => before.filter((item) => item !== key));
  };

  const submit = async () => {
    const empty = skill.fields
      .filter((field) => field.type !== 'product' && priceFieldShown(field))
      .filter((field) => field.required && !(values[field.key] ?? '').trim())
      .map((field) => field.key);
    // a photo of their own stands in for the product (ADR-0263)
    if (productField?.required && items.length === 0 && photos.length === 0) {
      empty.unshift(productField.key);
    }
    // one product carries the skill's required price in its row
    const priceField = skill.fields.find((field) => field.fill === 'price' && field.required);
    if (priceField && items.length === 1 && !items[0]?.price.trim()) empty.push(priceField.key);
    setMissing(empty);
    if (empty.length > 0) {
      document.getElementById(`marketing-field-${empty[0]}`)?.focus();
      return;
    }
    try {
      const { id } = await start.mutateAsync({
        skillId: skill.id,
        values,
        ...(photos.length > 0 ? { photoFileIds: photos.map((photo) => photo.fileId) } : {}),
        ...(items.length > 0
          ? { products: items.map((item) => ({ productId: item.id, price: item.price })) }
          : {}),
      });
      setCurrent(id);
      props.onStarted(id);
    } catch {
      // shown by the ProblemAlert below
    }
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogContent size="xl" guard={false}>
        <DialogHeader>
          <DialogTitle>{skill.title}</DialogTitle>
          <DialogDescription>{skill.description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5 @container md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {skill.fields.map((field) =>
              field.type === 'product' ? (
                <ProductListField
                  key={field.key}
                  id={`marketing-field-${field.key}`}
                  label={field.label}
                  items={items}
                  mode={mode}
                  error={
                    missing.includes(field.key)
                      ? t('marketing.required')
                      : items.length === 1 &&
                          missing.some(
                            (key) =>
                              skill.fields.find((other) => other.key === key)?.fill === 'price',
                          )
                        ? t('marketing.products.priceRequired')
                        : undefined
                  }
                  onMode={changeMode}
                  onAdd={(id, name) => void addProduct(id, name)}
                  onPrice={(id, price) => {
                    setItems((before) =>
                      before.map((item) =>
                        item.id === id ? { ...item, price, typed: true } : item,
                      ),
                    );
                    setMissing((before) =>
                      before.filter(
                        (key) => skill.fields.find((other) => other.key === key)?.fill !== 'price',
                      ),
                    );
                  }}
                  onRemove={(id) => {
                    const left = items.filter((item) => item.id !== id);
                    setItems(left);
                    // the one product left fills the struck price and percent again
                    const only = left.length === 1 ? left[0]?.facts : null;
                    if (only) fillFirst(only, mode);
                  }}
                />
              ) : priceFieldShown(field) ? (
                <SkillFieldInput
                  key={field.key}
                  field={field}
                  value={values[field.key] ?? ''}
                  error={missing.includes(field.key) ? t('marketing.required') : undefined}
                  onChange={(value) => set(field.key, value)}
                />
              ) : null,
            )}
            <FormField label={t('marketing.photos.label')}>
              <PhotoPicker photos={photos} onChange={setPhotos} />
            </FormField>
            {missing.length > 0 ? (
              <p role="alert" className="text-sm text-destructive">
                {t('marketing.missingFields')}
              </p>
            ) : null}
            <ProblemAlert problem={problemFromError(start.error)} />
            <button type="submit" hidden aria-hidden tabIndex={-1} />
          </form>
          <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border p-3">
            {current ? (
              <PictureView id={current} skill={skill} large />
            ) : (
              <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
                <Sparkles aria-hidden className="size-10" />
                <span>{t('marketing.previewHint')}</span>
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.onClose}>
            {t('common.close')}
          </Button>
          <Button type="button" disabled={start.isPending} onClick={() => void submit()}>
            {start.isPending ? (
              <Loader2 aria-hidden className="animate-spin" />
            ) : (
              <Sparkles aria-hidden />
            )}
            {current ? t('marketing.recreate') : t('marketing.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SkillFieldInput(props: {
  field: MarketingSkillField;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const { field } = props;
  const id = `marketing-field-${field.key}`;
  if (field.type === 'check') {
    return (
      <label htmlFor={id} className="flex items-center gap-3 text-sm touch:min-h-11">
        <Checkbox
          id={id}
          checked={props.value === '1'}
          onCheckedChange={(next) => props.onChange(next === true ? '1' : '')}
        />
        {field.label}
      </label>
    );
  }
  if (field.type === 'select') {
    return (
      <FormField label={field.label} htmlFor={id} error={props.error}>
        <NativeSelect
          id={id}
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
        >
          <option value="" />
          {field.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    );
  }
  const common = {
    id,
    value: props.value,
    placeholder: field.placeholder ?? undefined,
    maxLength: field.type === 'textarea' ? 800 : 200,
  };
  return (
    <FormField label={field.label} htmlFor={id} error={props.error}>
      {field.type === 'textarea' ? (
        <Textarea {...common} rows={3} onChange={(event) => props.onChange(event.target.value)} />
      ) : (
        <Input {...common} onChange={(event) => props.onChange(event.target.value)} />
      )}
    </FormField>
  );
}

/** What a product with no readable prices shows: the person types its price. */
const NO_FACTS = {
  regularPrice: null,
  price: null,
  discount: null,
  list: null,
  wholesale: null,
  retail: null,
} as const;

/**
 * The price choice a skill starts with (owner 2026-12-21: the system's price by default): the
 * wholesale list for a wholesale offer, typed by hand where the product is only decoration (a
 * greeting), the supermarket's price otherwise.
 */
function defaultMode(skill: MarketingSkill, productField: MarketingSkillField | null): PriceMode {
  if (!productField?.required) return 'MANUAL';
  return skill.id.includes('wholesale') ? 'WHOLESALE' : 'RETAIL';
}

/** A picture being made, made or failed; made ones show with «Татах». */
function PictureView(props: { id: string; skill: MarketingSkill; large?: boolean }) {
  const { t } = useTranslation();
  const image = useAdImage(props.id);
  const data = image.data;
  const url = useObjectUrl(data?.status === 'DONE' ? data.image : null);
  const refreshGallery = useRefreshGallery();
  const saved = data?.savedId ?? null;
  useEffect(() => {
    // once, when this picture lands in the gallery
    if (saved !== null) void refreshGallery();
  }, [saved, refreshGallery]);
  if (image.error) return <ProblemAlert problem={problemFromError(image.error)} />;
  if (!data || data.status === 'PENDING') {
    return (
      <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
        {t('marketing.making')}
      </p>
    );
  }
  if (data.status === 'FAILED' || !url) {
    return (
      <div role="alert" className="flex flex-col gap-1 p-4 text-sm text-destructive">
        <p className="flex items-center gap-2">
          <RefreshCw aria-hidden className="size-4 shrink-0" />
          {t(`marketing.${adImageFailureOf(data)}`)}
        </p>
        {adImageFailureCodeOf(data) ? (
          <p className="text-xs text-muted-foreground">
            {t('marketing.failureCode', { code: adImageFailureCodeOf(data) })}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <>
      <img
        src={url}
        alt={t('marketing.imageAlt', { title: props.skill.title })}
        className={props.large ? 'max-h-[60svh] w-auto rounded-lg' : 'w-full rounded-lg'}
      />
      <ShareActions
        getBlob={() => Promise.resolve(pngBlobOf(data.image ?? ''))}
        fileName={`${props.skill.id}-${props.id.slice(0, 8)}.png`}
        title={props.skill.title}
      />
    </>
  );
}

/** An object URL of a base64 PNG, revoked when it changes or the view goes. */
function useObjectUrl(base64: string | null | undefined): string | null {
  const blob = useMemo(() => (base64 ? pngBlobOf(base64) : null), [base64]);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return undefined;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

/** Frees the photos' preview URLs when the window closes. */
function useRevokeOnUnmount(photos: PickedPhoto[]) {
  const latest = useRef(photos);
  latest.current = photos;
  useEffect(
    () => () => {
      for (const photo of latest.current) URL.revokeObjectURL(photo.url);
    },
    [],
  );
}
