import {
  COUNT_PARTICIPANT_NOTE_MAX,
  COUNT_PARTICIPANT_RATINGS,
  type CountParticipantRating,
  countRatingNeedsNote,
  MAX_COUNT_PARTICIPANTS,
} from '@tugeel/shared/inventory';
import { CheckCheck, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthState } from '@/app/auth-context';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FilterChip } from '@/components/list';
import { NativeSelect } from '@/components/native-select';
import { ProblemAlert } from '@/components/problem-alert';
import { SearchSelect } from '@/components/search-select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { type DirectoryEntry, useStaffDirectory } from '@/features/hr/directory-api';
import { problemFromError } from '@/lib/problem';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  type StockCountDetail,
  type StockCountParticipant,
  useStockCountMutations,
  useStockCountParticipants,
} from './counts-api';

// Who is called to a count and how they took part (ADR-0393): chosen by name or a division at once
// when the count is made, marked «Ирсэн» with a rating or «Ирээгүй» on its page.

/** Adds people to a list: one by name, or everyone of a division. */
function AddPeople(props: {
  chosen: ReadonlySet<number>;
  onAdd: (people: DirectoryEntry[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const directory = useStaffDirectory();
  const left = useMemo(
    () => (directory.data ?? []).filter((person) => !props.chosen.has(person.userId)),
    [directory.data, props.chosen],
  );
  const divisions = useMemo(
    () =>
      [...new Set(left.flatMap((person) => person.divisionName ?? []))].sort((a, b) =>
        a.localeCompare(b, 'mn'),
      ),
    [left],
  );
  return (
    <div className="@container">
      <div className="grid gap-2 @md:grid-cols-2">
        <SearchSelect
          id={`${id}-person`}
          aria-label={t('inventory.counts.people.search')}
          value=""
          options={left.map((person) => ({
            value: String(person.userId),
            label: [person.fullName, person.position].filter(Boolean).join(' · '),
          }))}
          placeholder={t('inventory.counts.people.search')}
          onChange={(next) => {
            const person = left.find((one) => String(one.userId) === next);
            if (person && !props.disabled) props.onAdd([person]);
          }}
        />
        <NativeSelect
          aria-label={t('inventory.counts.people.division')}
          value=""
          disabled={props.disabled || divisions.length === 0}
          onChange={(event) =>
            props.onAdd(left.filter((person) => person.divisionName === event.target.value))
          }
        >
          <option value="">{t('inventory.counts.people.division')}</option>
          {divisions.map((name) => (
            <option key={name} value={name}>
              {t('inventory.counts.people.divisionOption', {
                name,
                count: left.filter((person) => person.divisionName === name).length,
              })}
            </option>
          ))}
        </NativeSelect>
      </div>
      <ProblemAlert problem={problemFromError(directory.error)} onRetry={directory.refetch} />
    </div>
  );
}

/** The people called to a count being created. */
export function PeopleField(props: {
  value: readonly DirectoryEntry[];
  onChange: (people: DirectoryEntry[]) => void;
}) {
  const { t } = useTranslation();
  const { value, onChange } = props;
  const chosen = useMemo(() => new Set(value.map((person) => person.userId)), [value]);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">
        {value.length > 0
          ? t('inventory.counts.people.chosen', { count: value.length })
          : t('inventory.counts.people.title')}
      </legend>
      <AddPeople
        chosen={chosen}
        onAdd={(people) => onChange([...value, ...people].slice(0, MAX_COUNT_PARTICIPANTS))}
      />
      {value.length > 0 ? (
        <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto [scrollbar-width:thin]">
          {value.map((person) => (
            <FilterChip
              key={person.userId}
              clearLabel={t('inventory.counts.remove', { name: person.fullName })}
              onClear={() => onChange(value.filter((one) => one.userId !== person.userId))}
            >
              {person.displayName}
            </FilterChip>
          ))}
        </div>
      ) : (
        <span className="text-[0.8125rem] text-muted-foreground">
          {t('inventory.counts.people.hint')}
        </span>
      )}
    </fieldset>
  );
}

type Choice = CountParticipantRating | 'ABSENT';
const CHOICES: readonly Choice[] = [...COUNT_PARTICIPANT_RATINGS, 'ABSENT'];
const CHOICE_TONE: Record<Choice, string> = {
  GOOD: 'bg-success-soft text-success',
  FAIR: 'bg-warning-soft text-warning',
  POOR: 'bg-danger-soft text-destructive',
  ABSENT: 'bg-danger-soft text-destructive',
};

interface Mark {
  choice: Choice | null;
  note: string;
}
const markOf = (row: StockCountParticipant): Mark => ({
  choice: row.came === null ? null : row.came ? row.rating : 'ABSENT',
  note: row.note ?? '',
});
const needsNote = (choice: Choice | null): boolean =>
  choice !== null && choice !== 'ABSENT' && countRatingNeedsNote(choice);

/**
 * «Оролцогчид» on the count's page: everyone called, what each counted, and their mark — one press
 * for «Сайн» or «Ирээгүй», a reason with «Дунд» and «Муу». Nobody marks themselves.
 */
export function ParticipantsDialog(props: { detail: StockCountDetail; onDone: () => void }) {
  const { t } = useTranslation();
  const auth = useAuthState();
  const meId = auth.status === 'authenticated' ? auth.me.id : null;
  const { detail } = props;
  const people = useStockCountParticipants(detail.id);
  const mutations = useStockCountMutations();
  const [drafts, setDrafts] = useState<ReadonlyMap<number, Mark>>(new Map());
  const [removing, setRemoving] = useState<StockCountParticipant | null>(null);
  const rows = useMemo(() => people.data ?? [], [people.data]);
  const chosen = useMemo(() => new Set(rows.map((row) => row.userId)), [rows]);
  const shown = (row: StockCountParticipant): Mark => drafts.get(row.userId) ?? markOf(row);
  const change = (userId: number, mark: Mark) => setDrafts((all) => new Map(all).set(userId, mark));
  const changed = rows.flatMap((row) => {
    const mark = drafts.get(row.userId);
    const before = markOf(row);
    return mark?.choice &&
      (mark.choice !== before.choice || mark.note.trim() !== before.note.trim())
      ? [{ userId: row.userId, choice: mark.choice, note: mark.note.trim() }]
      : [];
  });
  const incomplete = changed.some((mark) => needsNote(mark.choice) && mark.note === '');
  const others = rows.filter((row) => row.userId !== meId && shown(row).choice === null);
  const busy = mutations.participants.isPending || mutations.marks.isPending;
  const save = () =>
    mutations.marks.mutate(
      {
        id: detail.id,
        marks: changed.map(({ userId, choice, note }) => ({
          userId,
          came: choice !== 'ABSENT',
          rating: choice === 'ABSENT' ? null : choice,
          note: note || null,
        })),
      },
      {
        onSuccess: () => {
          setDrafts(new Map());
          toast.success(t('inventory.counts.people.saved'));
        },
      },
    );
  const setPeople = (userIds: number[]) =>
    mutations.participants.mutate(
      { id: detail.id, userIds },
      { onSuccess: () => setRemoving(null) },
    );
  const without = (userId: number) => [...chosen].filter((id) => id !== userId);

  return (
    <DialogContent closeLabel={t('common.close')} size="lg">
      <DialogHeader>
        <DialogTitle>{t('inventory.counts.people.title')}</DialogTitle>
        <DialogDescription>{t('inventory.counts.people.description')}</DialogDescription>
      </DialogHeader>
      <ProblemAlert
        problem={problemFromError(
          people.error ?? mutations.marks.error ?? mutations.participants.error,
        )}
      />
      <AddPeople
        chosen={chosen}
        disabled={busy || !people.data}
        onAdd={(added) =>
          setPeople(
            [...chosen, ...added.map((person) => person.userId)].slice(0, MAX_COUNT_PARTICIPANTS),
          )
        }
      />
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {people.isPending ? t('common.loading') : t('inventory.counts.people.empty')}
        </p>
      ) : (
        <ul className="@container flex max-h-[50vh] flex-col overflow-y-auto rounded-lg border border-border [scrollbar-width:thin]">
          {rows.map((row) => {
            const mark = shown(row);
            const self = row.userId === meId;
            return (
              <li
                key={row.userId}
                className="flex flex-col gap-2 border-b border-border px-3 py-2 last:border-b-0"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex min-w-40 flex-1 flex-col">
                    <span className="text-sm font-medium">{row.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {[
                        t('inventory.counts.people.products', { count: row.products }),
                        row.markedByName
                          ? t('inventory.counts.people.markedBy', { name: row.markedByName })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                  {self ? (
                    <span className="text-xs text-muted-foreground">
                      {t('inventory.counts.people.self')}
                    </span>
                  ) : (
                    <div role="group" aria-label={row.name} className="grid grid-cols-4 gap-1">
                      {CHOICES.map((choice) => (
                        <Button
                          key={choice}
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-pressed={mark.choice === choice}
                          disabled={busy}
                          className={cn(
                            'px-2.5 touch:min-h-11',
                            mark.choice === choice && CHOICE_TONE[choice],
                          )}
                          onClick={() => change(row.userId, { ...mark, choice })}
                        >
                          {t(`inventory.counts.people.choices.${choice}`)}
                        </Button>
                      ))}
                    </div>
                  )}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={t('inventory.counts.remove', { name: row.name })}
                    title={t('inventory.counts.remove', { name: row.name })}
                    onClick={() =>
                      // A mark goes with the person: asked once.
                      row.came === null ? setPeople(without(row.userId)) : setRemoving(row)
                    }
                  >
                    <X />
                  </Button>
                </div>
                {needsNote(mark.choice) || (mark.choice !== null && mark.note !== '') ? (
                  <Input
                    value={mark.note}
                    maxLength={COUNT_PARTICIPANT_NOTE_MAX}
                    disabled={self || busy}
                    aria-label={t('inventory.counts.people.noteFor', { name: row.name })}
                    placeholder={t('inventory.counts.people.note')}
                    onChange={(event) => change(row.userId, { ...mark, note: event.target.value })}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <DialogFooter>
        {others.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            className="sm:mr-auto"
            disabled={busy}
            onClick={() =>
              setDrafts((all) => {
                const next = new Map(all);
                for (const row of others) next.set(row.userId, { choice: 'GOOD', note: '' });
                return next;
              })
            }
          >
            <CheckCheck />
            {t('inventory.counts.people.allGood', { count: others.length })}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={props.onDone}>
          {t('common.close')}
        </Button>
        <Button type="button" disabled={busy || changed.length === 0 || incomplete} onClick={save}>
          {t('common.save')}
        </Button>
      </DialogFooter>
      <ConfirmDialog
        open={removing !== null}
        title={t('inventory.counts.people.removeTitle', { name: removing?.name ?? '' })}
        description={t('inventory.counts.people.removeText')}
        confirmLabel={t('inventory.counts.people.remove')}
        pending={mutations.participants.isPending}
        problem={problemFromError(mutations.participants.error)}
        onConfirm={() => {
          if (removing) setPeople(without(removing.userId));
        }}
        onClose={() => setRemoving(null)}
      />
    </DialogContent>
  );
}

/** How many of the called people nobody marked yet. */
export function UnmarkedBadge({ count }: { count: number }) {
  const { t } = useTranslation();
  return count > 0 ? (
    <Badge variant="warning">{t('inventory.counts.people.unmarked', { count })}</Badge>
  ) : null;
}
