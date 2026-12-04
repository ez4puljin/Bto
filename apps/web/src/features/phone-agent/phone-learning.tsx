import { Check, GraduationCap, Pencil, Plus, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { DialogFormFooter, FormField } from '@/components/form';
import {
  EmptyState,
  FilterBar,
  ListCard,
  ListTable,
  LoadMore,
  RowAction,
  RowActions,
  SegmentedControl,
  SkeletonRows,
  SpacerCell,
  SpacerHead,
  TruncateCell,
} from '@/components/list';
import { ProblemAlert } from '@/components/problem-alert';
import { SearchSelect } from '@/components/search-select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useProductLookup } from '@/features/catalog/api';
import type { ColumnSpec } from '@/lib/column-layout';
import { formatUbMinute } from '@/lib/dayjs';
import { problemFromError } from '@/lib/problem';
import { useSetParam } from '@/lib/search-params';
import { toast } from '@/lib/toast';
import { useAction } from '@/lib/use-action';
import { useDebounced } from '@/lib/use-debounced';
import {
  type PhoneLesson,
  usePhoneAliases,
  usePhoneLearningMutations,
  usePhoneLessons,
} from './phone-agent-api';

const PARTS = ['suggested', 'aliases', 'lessons'] as const;
type Part = (typeof PARTS)[number];

const ALIAS_MAX = 80;
const LESSON_MAX = 300;

const ALIAS_COLUMNS: readonly ColumnSpec[] = [
  { key: 'phrase', kind: 'text', weight: 2, min: 9 },
  { key: 'product', kind: 'text', weight: 3, min: 12 },
  { key: 'createdAt', kind: 'datetime', width: 10, drop: 1 },
  { key: 'spacer', kind: 'spacer' },
  { key: 'actions', kind: 'actions', actions: 2 },
];

const LESSON_COLUMNS: readonly ColumnSpec[] = [
  { key: 'text', kind: 'text', weight: 5, min: 16 },
  { key: 'active', kind: 'status', width: 7 },
  { key: 'spacer', kind: 'spacer' },
  { key: 'actions', kind: 'actions', actions: 1 },
];

/**
 * «Утасны дуудлага → Сургалт» (ADR-0283): what the line learns. The AI's own guesses from the
 * calls wait here for «Зөв» or «Буруу»; the words staff taught; and the instructions the agent hears
 * on every call. Nothing retrains the model: the search and the agent read these from the next call.
 */
export function LearningTab() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const setParam = useSetParam();
  const part: Part = PARTS.find((value) => value === params.get('part')) ?? 'suggested';
  const [teaching, setTeaching] = useState(false);
  const [lesson, setLesson] = useState<PhoneLesson | 'new' | null>(null);
  return (
    <>
      <FilterBar>
        <SegmentedControl
          options={PARTS}
          value={part}
          label={(value) => t(`phoneAgent.learning.parts.${value}`)}
          onChange={(value) => setParam('part', value === 'suggested' ? null : value)}
        />
        <div className="ms-auto">
          {part === 'lessons' ? (
            <Button onClick={() => setLesson('new')}>
              <Plus />
              {t('phoneAgent.learning.addLesson')}
            </Button>
          ) : (
            <Button onClick={() => setTeaching(true)}>
              <Plus />
              {t('phoneAgent.learning.addAlias')}
            </Button>
          )}
        </div>
      </FilterBar>
      <p className="mb-3 text-sm text-muted-foreground">{t(`phoneAgent.learning.hints.${part}`)}</p>
      {part === 'lessons' ? (
        <LessonsList onEdit={setLesson} />
      ) : (
        <AliasesList status={part === 'suggested' ? 'SUGGESTED' : 'ACTIVE'} />
      )}
      <TeachAliasDialog open={teaching} phrase="" onClose={() => setTeaching(false)} />
      <LessonDialog lesson={lesson} onClose={() => setLesson(null)} />
    </>
  );
}

function AliasesList(props: { status: 'SUGGESTED' | 'ACTIVE' }) {
  const { t } = useTranslation();
  const aliases = usePhoneAliases(props.status);
  const mutations = usePhoneLearningMutations();
  const action = useAction();
  const rows = aliases.data?.pages.flatMap((page) => page.data) ?? [];
  const decide = (id: number, status: 'ACTIVE' | 'REJECTED') => {
    void action.run(async () => {
      await mutations.decideAlias.mutateAsync({ id, status });
      toast.success(
        t(status === 'ACTIVE' ? 'phoneAgent.learning.kept' : 'phoneAgent.learning.rejected'),
      );
    });
  };
  return (
    <>
      <ProblemAlert
        problem={problemFromError(aliases.error) ?? action.problem}
        onRetry={aliases.refetch}
      />
      <ListCard scroll>
        <ListTable columns={ALIAS_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('phoneAgent.learning.fields.phrase')}</TableHead>
              <TableHead>{t('phoneAgent.learning.fields.product')}</TableHead>
              <TableHead>{t('phoneAgent.learning.fields.createdAt')}</TableHead>
              <SpacerHead />
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {aliases.isPending ? <SkeletonRows columns={5} /> : null}
            {rows.map((alias) => (
              <TableRow key={alias.id}>
                <TruncateCell text={alias.phrase} />
                <TruncateCell text={`${alias.productName} · ${alias.productSku}`} />
                <TableCell className="font-mono">{formatUbMinute(alias.createdAt)}</TableCell>
                <SpacerCell />
                <RowActions>
                  {props.status === 'SUGGESTED' ? (
                    <RowAction
                      label={`${t('phoneAgent.learning.keep')}: ${alias.phrase}`}
                      icon={Check}
                      disabled={mutations.decideAlias.isPending}
                      onClick={() => decide(alias.id, 'ACTIVE')}
                    />
                  ) : null}
                  <RowAction
                    label={`${t('phoneAgent.learning.reject')}: ${alias.phrase}`}
                    icon={X}
                    destructive
                    disabled={mutations.decideAlias.isPending}
                    onClick={() => decide(alias.id, 'REJECTED')}
                  />
                </RowActions>
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!aliases.isPending && rows.length === 0 ? (
          <EmptyState
            icon={GraduationCap}
            title={t(
              props.status === 'SUGGESTED'
                ? 'phoneAgent.learning.suggestedEmpty'
                : 'phoneAgent.learning.aliasesEmpty',
            )}
          />
        ) : null}
        <LoadMore query={aliases} />
      </ListCard>
    </>
  );
}

function LessonsList(props: { onEdit: (lesson: PhoneLesson) => void }) {
  const { t } = useTranslation();
  const lessons = usePhoneLessons();
  const mutations = usePhoneLearningMutations();
  const action = useAction();
  const rows = lessons.data ?? [];
  const toggle = (lesson: PhoneLesson, active: boolean) => {
    void action.run(async () => {
      await mutations.updateLesson.mutateAsync({ id: lesson.id, active });
      toast.success(t('phoneAgent.learning.lessonSaved'));
    });
  };
  return (
    <>
      <ProblemAlert
        problem={problemFromError(lessons.error) ?? action.problem}
        onRetry={lessons.refetch}
      />
      <ListCard scroll>
        <ListTable columns={LESSON_COLUMNS}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('phoneAgent.learning.fields.lesson')}</TableHead>
              <TableHead>{t('phoneAgent.learning.fields.active')}</TableHead>
              <SpacerHead />
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {lessons.isPending ? <SkeletonRows columns={4} rows={3} /> : null}
            {rows.map((lesson) => (
              <TableRow key={lesson.id}>
                <TruncateCell text={lesson.text} />
                <TableCell>
                  <Switch
                    aria-label={`${t('phoneAgent.learning.fields.active')}: ${lesson.text}`}
                    checked={lesson.active}
                    disabled={mutations.updateLesson.isPending}
                    onCheckedChange={(next) => toggle(lesson, next)}
                  />
                </TableCell>
                <SpacerCell />
                <RowActions>
                  <RowAction
                    label={`${t('common.edit')}: ${lesson.text}`}
                    icon={Pencil}
                    onClick={() => props.onEdit(lesson)}
                  />
                </RowActions>
              </TableRow>
            ))}
          </TableBody>
        </ListTable>
        {!lessons.isPending && rows.length === 0 ? (
          <EmptyState icon={GraduationCap} title={t('phoneAgent.learning.lessonsEmpty')} />
        ) : null}
      </ListCard>
    </>
  );
}

/** «Бараатай холбох»: the caller's words and the product they meant (ADR-0283). */
export function TeachAliasDialog(props: { open: boolean; phrase: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={(next) => (next ? undefined : props.onClose())}>
      {props.open ? (
        <TeachAliasForm phrase={props.phrase} onClose={props.onClose} />
      ) : (
        <DialogContent closeLabel={t('common.close')} />
      )}
    </Dialog>
  );
}

function TeachAliasForm(props: { phrase: string; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = usePhoneLearningMutations();
  const action = useAction();
  const [phrase, setPhrase] = useState(props.phrase);
  const [product, setProduct] = useState<{ id: number; label: string } | null>(null);
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState(false);
  const q = useDebounced(search.trim(), 200);
  const lookup = useProductLookup(q, 20);
  const options = (lookup.data ?? []).map((row) => ({
    value: String(row.id),
    label: `${row.name} · ${row.sku}`,
  }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!phrase.trim() || !product) return;
    void action
      .run(async () => {
        await mutations.teachAlias.mutateAsync({ phrase: phrase.trim(), productId: product.id });
        toast.success(t('phoneAgent.learning.taught'));
      })
      .then((ok) => {
        if (ok) props.onClose();
      });
  };

  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>{t('phoneAgent.learning.teachTitle')}</DialogTitle>
        <DialogDescription>{t('phoneAgent.learning.teachDescription')}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <FormField
          label={t('phoneAgent.learning.fields.phrase')}
          htmlFor="phone-alias-phrase"
          error={checked && !phrase.trim() ? 'validation.required' : undefined}
        >
          <Input
            id="phone-alias-phrase"
            value={phrase}
            maxLength={ALIAS_MAX}
            autoFocus={props.phrase === ''}
            placeholder={t('phoneAgent.learning.phrasePlaceholder')}
            onChange={(event) => setPhrase(event.target.value)}
          />
        </FormField>
        <FormField
          label={t('phoneAgent.learning.fields.product')}
          htmlFor="phone-alias-product"
          error={checked && !product ? 'validation.required' : undefined}
        >
          <SearchSelect
            id="phone-alias-product"
            value={product ? String(product.id) : ''}
            options={options}
            placeholder={t('phoneAgent.learning.productSearch')}
            onSearch={setSearch}
            searching={lookup.isFetching}
            chosenLabel={product?.label ?? ''}
            invalid={checked && !product}
            onChange={(next) => {
              const chosen = options.find((option) => option.value === next);
              setProduct(
                chosen ? { id: Number.parseInt(chosen.value, 10), label: chosen.label } : null,
              );
            }}
            onClear={() => setProduct(null)}
          />
        </FormField>
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter pending={mutations.teachAlias.isPending} onCancel={props.onClose} />
      </form>
    </DialogContent>
  );
}

function LessonDialog(props: { lesson: PhoneLesson | 'new' | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={props.lesson !== null}
      onOpenChange={(next) => (next ? undefined : props.onClose())}
    >
      {props.lesson !== null ? (
        <LessonForm lesson={props.lesson === 'new' ? null : props.lesson} onClose={props.onClose} />
      ) : (
        <DialogContent closeLabel={t('common.close')} />
      )}
    </Dialog>
  );
}

function LessonForm(props: { lesson: PhoneLesson | null; onClose: () => void }) {
  const { t } = useTranslation();
  const mutations = usePhoneLearningMutations();
  const action = useAction();
  const [text, setText] = useState(props.lesson?.text ?? '');
  const [checked, setChecked] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!text.trim()) return;
    void action
      .run(async () => {
        if (props.lesson) {
          await mutations.updateLesson.mutateAsync({ id: props.lesson.id, text: text.trim() });
        } else {
          await mutations.teachLesson.mutateAsync({ text: text.trim() });
        }
        toast.success(t('phoneAgent.learning.lessonSaved'));
      })
      .then((ok) => {
        if (ok) props.onClose();
      });
  };
  return (
    <DialogContent closeLabel={t('common.close')} size="md">
      <DialogHeader>
        <DialogTitle>
          {props.lesson ? t('phoneAgent.learning.editLesson') : t('phoneAgent.learning.addLesson')}
        </DialogTitle>
        <DialogDescription>{t('phoneAgent.learning.lessonDescription')}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <FormField
          label={t('phoneAgent.learning.fields.lesson')}
          htmlFor="phone-lesson-text"
          error={checked && !text.trim() ? 'validation.required' : undefined}
        >
          <Textarea
            id="phone-lesson-text"
            rows={3}
            value={text}
            maxLength={LESSON_MAX}
            autoFocus
            placeholder={t('phoneAgent.learning.lessonPlaceholder')}
            onChange={(event) => setText(event.target.value)}
          />
        </FormField>
        <ProblemAlert problem={action.problem} />
        <DialogFormFooter
          pending={mutations.teachLesson.isPending || mutations.updateLesson.isPending}
          onCancel={props.onClose}
        />
      </form>
    </DialogContent>
  );
}
