import { Plus, Printer } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useHasPermission } from '@/app/auth-context';
import { DateInput } from '@/components/date-input';
import { FormField } from '@/components/form';
import { SegmentedControl } from '@/components/list';
import { PageHeader } from '@/components/page-header';
import { SearchSelect } from '@/components/search-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useCompany } from '@/features/company/api';
import { useStaff } from '@/features/hr/workforce-api';
import { ubTodayDate } from '@/lib/dayjs';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { DocumentSheet } from './document-sheet';
import { ORG_FIELDS, type OrgDetails, readDraft, useOrgDetails, writeDraft } from './storage';
import {
  type DocField,
  type DocTemplate,
  type DocValues,
  type FieldKey,
  type HintKey,
  TEMPLATE_GROUPS,
  TEMPLATES,
  type TableValue,
  templateOf,
} from './templates';

/**
 * The paper: A4 with the margins of a Mongolian official paper, or A5 (a request or a note on half
 * a sheet, owner 2026-12-22) with narrower margins and a smaller letter. The text is set in the
 * app's own font (Inter), whose Cyrillic, Ө and Ү included, prints clean on every PC.
 */
type Paper = 'A4' | 'A5';
const PAPERS = ['A4', 'A5'] as const;
const PAPER = {
  A4: {
    widthMm: 210,
    rule: '@page { size: A4; margin: 20mm 15mm 20mm 30mm; }',
    sheet: 'w-[210mm] min-h-[297mm] py-[20mm] pr-[15mm] pl-[30mm] text-[12pt]',
    print: 'text-[12pt]',
  },
  A5: {
    widthMm: 148,
    rule: '@page { size: A5; margin: 12mm 10mm 12mm 18mm; }',
    sheet: 'w-[148mm] min-h-[210mm] py-[12mm] pr-[10mm] pl-[18mm] text-[10pt]',
    print: 'text-[10pt]',
  },
} as const;
const PAPER_KEY = 'tugeel.officeDocs.paper.v1';

function usePaper(): [Paper, (next: Paper) => void] {
  const [paper, setPaper] = useState<Paper>(() => {
    try {
      return window.localStorage.getItem(PAPER_KEY) === 'A5' ? 'A5' : 'A4';
    } catch {
      return 'A4';
    }
  });
  const choose = (next: Paper) => {
    setPaper(next);
    try {
      window.localStorage.setItem(PAPER_KEY, next);
    } catch {
      // Only the remembering is lost.
    }
  };
  return [paper, choose];
}

/** On paper: only the sheet; the app itself is not printed. */
const printRules = (paper: Paper) => `@media print {
  ${PAPER[paper].rule}
  #root { display: none !important; }
}`;

const HINTS: readonly HintKey[] = [
  'addressee',
  'replyRef',
  'attachments',
  'preparedBy',
  'basis',
  'items',
  'approvedBy',
  'chapters',
  'attendees',
  'agenda',
  'decisions',
  'members',
  'recipient',
  'authority',
  'purpose',
  'validUntil',
];
const isHint = (key: FieldKey): key is HintKey => (HINTS as readonly string[]).includes(key);

/**
 * «Бичиг баримт → Албан бичгийн загвар» (owner 2026-12-21): the template list at the left, the
 * template's blanks in the middle, the paper at the right as it will print; «Хэвлэх» prints the
 * paper alone. What is typed stays in this browser per template until «Цэвэрлэх».
 */
export function DocumentsPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useSearchParams();
  const template = templateOf(search.get('t'));
  const org = useResolvedOrg();
  const [orgOpen, setOrgOpen] = useState(false);
  const [paper, setPaper] = usePaper();
  const defaults = useDefaults(template, org.details);
  const [draft, setDraft] = useState<DocValues>(() => readDraft(template.key) ?? {});
  const [draftOf, setDraftOf] = useState(template.key);
  if (draftOf !== template.key) {
    setDraftOf(template.key);
    setDraft(readDraft(template.key) ?? {});
  }
  const values: DocValues = { ...defaults, ...draft };

  const change = (patch: DocValues) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    writeDraft(template.key, next);
  };
  const clear = () => {
    setDraft({});
    writeDraft(template.key, null);
    toast.info(t('officeDocs.cleared'));
  };
  const choose = (key: string) =>
    setSearch(
      (current) => {
        const params = new URLSearchParams(current);
        params.set('t', key);
        return params;
      },
      { replace: true },
    );

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('officeDocs.title')}
        description={t('officeDocs.hint')}
        actions={
          <>
            <SegmentedControl
              options={PAPERS}
              value={paper}
              label={(value) => value}
              onChange={setPaper}
              name={t('officeDocs.paper')}
            />
            <Button variant="outline" onClick={() => setOrgOpen(true)}>
              {t('officeDocs.orgButton')}
            </Button>
            <Button variant="outline" onClick={clear}>
              {t('officeDocs.clear')}
            </Button>
            <Button onClick={() => window.print()}>
              <Printer aria-hidden />
              {t('officeDocs.print')}
            </Button>
          </>
        }
      />
      <div className="@container">
        <div className="grid grid-cols-[12rem_minmax(0,1fr)] gap-4 @[76rem]:grid-cols-[13rem_minmax(20rem,30rem)_minmax(0,1fr)]">
          <TemplateList current={template.key} onChoose={choose} />
          <Card>
            <CardHeader>
              <CardTitle>{t(`officeDocs.templates.${template.key}.name`)}</CardTitle>
              <p className="text-sm text-muted-foreground">
                {t(`officeDocs.templates.${template.key}.hint`)}
              </p>
            </CardHeader>
            <CardContent>
              <TemplateForm template={template} values={values} onChange={change} />
            </CardContent>
          </Card>
          <Preview paper={paper} className="col-start-2 @[76rem]:col-start-3">
            <DocumentSheet template={template} values={values} org={org.details} paper={paper} />
          </Preview>
        </div>
      </div>
      {createPortal(
        <div
          className={cn(
            'hidden bg-background font-sans leading-normal text-foreground print:block',
            PAPER[paper].print,
          )}
        >
          <style>{printRules(paper)}</style>
          <DocumentSheet template={template} values={values} org={org.details} paper={paper} />
        </div>,
        document.body,
      )}
      <OrgDialog
        open={orgOpen}
        onOpenChange={setOrgOpen}
        details={org.details}
        onSave={(next) => {
          org.save(next);
          setOrgOpen(false);
          toast.success(t('officeDocs.orgSaved'));
        }}
      />
    </div>
  );
}

/** This computer's organisation details, the company's name and register number filling the gaps. */
function useResolvedOrg(): { details: OrgDetails; save: (next: Partial<OrgDetails>) => void } {
  const company = useCompany().data;
  const [stored, save] = useOrgDetails();
  const details: OrgDetails = {
    name: stored.name || company?.legalName || '',
    registerNo: stored.registerNo || company?.registerNo || '',
    address: stored.address ?? '',
    phone: stored.phone ?? '',
    email: stored.email ?? '',
    city: stored.city ?? '',
    directorTitle: stored.directorTitle ?? '',
    directorName: stored.directorName ?? '',
    accountantName: stored.accountantName ?? '',
  };
  return { details, save };
}

const PERSONAL: ReadonlySet<string> = new Set(['request', 'application', 'explanation']);

/** The values a fresh template starts with: today, the director as signer and as addressee. */
function useDefaults(template: DocTemplate, org: OrgDetails): DocValues {
  const { t } = useTranslation();
  const has = (key: FieldKey) => template.fields.some((field) => field.key === key);
  const out: DocValues = {};
  // A person's own paper may be printed blank and written by hand: no date, no signed-in name.
  if (has('docDate') && !PERSONAL.has(template.key)) out.docDate = ubTodayDate();
  if (has('signerTitle')) out.signerTitle = org.directorTitle;
  if (has('signerName')) out.signerName = org.directorName;
  if (has('accountantName')) out.accountantName = org.accountantName;
  if (has('city')) out.city = org.city;
  if (has('place') && template.key !== 'minutes') out.place = org.city;
  if (has('recipient') && org.directorName) {
    out.recipient = t('officeDocs.text.recipientDefault', {
      company: org.name,
      title: org.directorTitle.toLowerCase(),
      name: org.directorName,
    });
  }
  return out;
}

function TemplateList({ current, onChoose }: { current: string; onChoose: (key: string) => void }) {
  const { t } = useTranslation();
  return (
    <Card className="self-start">
      <CardContent className="space-y-4 py-4">
        {TEMPLATE_GROUPS.map((group) => (
          <div key={group} className="space-y-1">
            <p className="px-2 text-xs font-medium text-muted-foreground">
              {t(`officeDocs.groups.${group}`)}
            </p>
            <ul className="space-y-0.5">
              {TEMPLATES.filter((template) => template.group === group).map((template) => (
                <li key={template.key}>
                  <button
                    type="button"
                    aria-current={template.key === current ? 'page' : undefined}
                    onClick={() => onChoose(template.key)}
                    className={cn(
                      'w-full rounded-md px-2 py-1.5 text-left text-sm touch:min-h-11 hover:bg-accent',
                      template.key === current &&
                        'bg-secondary font-medium text-secondary-foreground hover:bg-secondary',
                    )}
                  >
                    {t(`officeDocs.templates.${template.key}.name`)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function TemplateForm(props: {
  template: DocTemplate;
  values: DocValues;
  onChange: (patch: DocValues) => void;
}) {
  const { template, values, onChange } = props;
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4">
      {template.staff ? <StaffPicker onPick={onChange} /> : null}
      {template.fields.map((field) => (
        <div
          key={field.key}
          className={field.kind !== 'table' && 'half' in field && field.half ? '' : 'col-span-2'}
        >
          <FieldInput field={field} values={values} onChange={onChange} />
        </div>
      ))}
    </div>
  );
}

function FieldInput(props: {
  field: DocField;
  values: DocValues;
  onChange: (patch: DocValues) => void;
}) {
  const { t } = useTranslation();
  const { field, values, onChange } = props;
  const id = `doc-${field.key}`;
  const label = t(`officeDocs.fields.${field.key}`);
  const hint = isHint(field.key) ? t(`officeDocs.hints.${field.key}`) : undefined;
  const raw = values[field.key];
  const value = typeof raw === 'string' ? raw : '';
  if (field.kind === 'table') {
    return (
      <TableInput
        label={label}
        columns={field.columns.map((column) => t(`officeDocs.columns.${column}`))}
        rows={field.rows}
        value={Array.isArray(raw) ? raw : []}
        onChange={(next) => onChange({ [field.key]: next })}
      />
    );
  }
  return (
    <FormField label={label} htmlFor={id} hint={hint}>
      {field.kind === 'date' ? (
        <DateInput id={id} value={value} onChange={(next) => onChange({ [field.key]: next })} />
      ) : field.kind === 'textarea' ? (
        <Textarea
          id={id}
          rows={field.rows}
          value={value}
          onChange={(event) => onChange({ [field.key]: event.target.value })}
        />
      ) : (
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange({ [field.key]: event.target.value })}
        />
      )}
    </FormField>
  );
}

function TableInput(props: {
  label: string;
  columns: string[];
  rows: number;
  value: TableValue;
  onChange: (next: TableValue) => void;
}) {
  const { t } = useTranslation();
  const count = Math.max(props.rows, props.value.length);
  const rows = Array.from({ length: count }, (_, index) => props.value[index] ?? []);
  const set = (rowIndex: number, cellIndex: number, cell: string) => {
    const next = rows.map((row) => props.columns.map((_, index) => row[index] ?? ''));
    next[rowIndex]![cellIndex] = cell;
    props.onChange(next);
  };
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">{props.label}</legend>
      <div
        className="grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${props.columns.length}, minmax(0, 1fr))` }}
      >
        {props.columns.map((column) => (
          <span key={column} className="truncate text-xs text-muted-foreground">
            {column}
          </span>
        ))}
        {rows.map((row, rowIndex) =>
          props.columns.map((column, cellIndex) => (
            <Input
              key={`${rowIndex}-${cellIndex}`}
              aria-label={`${column} ${rowIndex + 1}`}
              value={row[cellIndex] ?? ''}
              onChange={(event) => set(rowIndex, cellIndex, event.target.value)}
            />
          )),
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() =>
          props.onChange([
            ...rows.map((row) => props.columns.map((_, index) => row[index] ?? '')),
            props.columns.map(() => ''),
          ])
        }
      >
        <Plus aria-hidden />
        {t('officeDocs.addRow')}
      </Button>
    </fieldset>
  );
}

/** «Ажилтнаас бөглөх»: for those who may read the staff list; others type the person in. */
function StaffPicker({ onPick }: { onPick: (patch: DocValues) => void }) {
  const canRead = useHasPermission('hr.attendance.view');
  if (!canRead) return null;
  return <StaffPickerList onPick={onPick} />;
}

function StaffPickerList({ onPick }: { onPick: (patch: DocValues) => void }) {
  const { t } = useTranslation();
  const staff = useStaff();
  const [chosen, setChosen] = useState('');
  const people = useMemo(
    () => (staff.data ?? []).filter((person) => person.status === 'ACTIVE' && !person.leftOn),
    [staff.data],
  );
  const options = useMemo(
    () =>
      people.map((person) => ({
        value: String(person.userId),
        label: person.position ? `${person.fullName} · ${person.position}` : person.fullName,
        keys: [person.phone ?? ''],
      })),
    [people],
  );
  return (
    <div className="col-span-2">
      <FormField
        label={t('officeDocs.pickStaff')}
        htmlFor="doc-staff"
        hint={t('officeDocs.pickStaffHint')}
      >
        <SearchSelect
          id="doc-staff"
          value={chosen}
          options={options}
          placeholder={t('officeDocs.pickStaffPlaceholder')}
          onChange={(value) => {
            setChosen(value);
            const person = people.find((row) => String(row.userId) === value);
            if (!person) return;
            const name =
              person.lastName && person.firstName
                ? `${person.lastName} ${person.firstName}`
                : person.fullName;
            onPick({
              fullName: name,
              position: person.position ?? '',
              division: person.divisionName ?? '',
              phone: person.phone ? person.phone.replace(/^\+976/, '') : '',
              employedOn: person.employedOn ?? '',
            });
          }}
        />
      </FormField>
    </div>
  );
}

/** The paper as it prints, zoomed down to its column (never up). */
function Preview({
  children,
  className,
  paper,
}: {
  children: ReactNode;
  className?: string;
  paper: Paper;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const sheetPx = (PAPER[paper].widthMm / 25.4) * 96;
    const measure = () => setZoom(Math.min(1, element.clientWidth / sheetPx));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [paper]);
  return (
    <section aria-label={t('officeDocs.preview')} className={cn('min-w-0 self-start', className)}>
      <div ref={box} className="w-full">
        <div
          style={{ zoom }}
          className={cn(
            'bg-background font-sans leading-normal text-foreground shadow-card',
            PAPER[paper].sheet,
          )}
        >
          {children}
        </div>
      </div>
    </section>
  );
}

function OrgDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  details: OrgDetails;
  onSave: (next: OrgDetails) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent closeLabel={t('common.close')} size="lg">
        <DialogHeader>
          <DialogTitle>{t('officeDocs.orgTitle')}</DialogTitle>
          <DialogDescription>{t('officeDocs.orgHint')}</DialogDescription>
        </DialogHeader>
        {props.open ? (
          <OrgForm
            details={props.details}
            onCancel={() => props.onOpenChange(false)}
            onSave={props.onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OrgForm(props: {
  details: OrgDetails;
  onCancel: () => void;
  onSave: (next: OrgDetails) => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<OrgDetails>(props.details);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onSave(form);
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-2 gap-x-3 gap-y-4">
        {ORG_FIELDS.map((key) => (
          <div key={key} className={key === 'name' || key === 'address' ? 'col-span-2' : ''}>
            <FormField label={t(`officeDocs.org.${key}`)} htmlFor={`org-${key}`}>
              <Input
                id={`org-${key}`}
                value={form[key]}
                onChange={(event) => setForm({ ...form, [key]: event.target.value })}
              />
            </FormField>
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={props.onCancel}>
          {t('officeDocs.cancel')}
        </Button>
        <Button type="submit">{t('officeDocs.save')}</Button>
      </div>
    </form>
  );
}
