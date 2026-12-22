import type mn from '@tugeel/shared/i18n/mn.json';

/**
 * «Бичиг баримт → Албан бичгийн загвар» (owner 2026-12-21: the company has no secretary, so anyone
 * fills an official paper's blanks and prints it). The templates live here, the words in mn.json
 * (`officeDocs`); nothing is stored on the server: the organisation's details and each template's
 * last values stay in this browser (`storage.ts`).
 */
type Docs = (typeof mn)['officeDocs'];
export type TemplateKey = keyof Docs['templates'];
export type TemplateGroup = keyof Docs['groups'];
export type FieldKey = keyof Docs['fields'];
export type HintKey = keyof Docs['hints'];
export type ColumnKey = keyof Docs['columns'];

export type DocField =
  | { key: FieldKey; kind: 'text' | 'date'; half?: boolean }
  | { key: FieldKey; kind: 'textarea'; rows: number }
  | { key: FieldKey; kind: 'table'; columns: readonly ColumnKey[]; rows: number };

export interface DocTemplate {
  key: TemplateKey;
  group: TemplateGroup;
  /** «Ажилтнаас бөглөх»: picking an employee fills the name, position, division, phone. */
  staff?: boolean;
  fields: readonly DocField[];
}

/** A table field's value: rows of cells, in the field's column order. */
export type TableValue = string[][];
export type DocValues = Partial<Record<FieldKey, string | TableValue>>;

const text = (key: FieldKey, half = false): DocField => ({ key, kind: 'text', half });
const date = (key: FieldKey): DocField => ({ key, kind: 'date', half: true });
const area = (key: FieldKey, rows = 3): DocField => ({ key, kind: 'textarea', rows });

const SIGNER = [text('signerTitle', true), text('signerName', true)] as const;

export const TEMPLATES: readonly DocTemplate[] = [
  {
    key: 'blankForm',
    group: 'letters',
    fields: [
      text('docNumber', true),
      date('docDate'),
      text('subject'),
      area('body', 10),
      ...SIGNER,
    ],
  },
  {
    key: 'letter',
    group: 'letters',
    fields: [
      text('docNumber', true),
      date('docDate'),
      text('replyRef'),
      area('addressee', 3),
      text('subject'),
      area('body', 10),
      text('attachments', true),
      text('preparedBy', true),
      ...SIGNER,
    ],
  },
  {
    key: 'order',
    group: 'orders',
    fields: [
      text('docNumber', true),
      date('docDate'),
      text('city', true),
      text('subject'),
      area('basis', 2),
      area('items', 8),
      ...SIGNER,
    ],
  },
  {
    key: 'regulation',
    group: 'orders',
    fields: [text('subject'), text('approvedBy'), area('chapters', 16)],
  },
  {
    key: 'minutes',
    group: 'orders',
    fields: [
      date('docDate'),
      text('time', true),
      text('place'),
      text('chair', true),
      text('secretary', true),
      area('attendees', 4),
      area('agenda', 3),
      area('discussion', 8),
      area('decisions', 4),
    ],
  },
  {
    key: 'act',
    group: 'letters',
    fields: [
      text('docNumber', true),
      date('docDate'),
      text('place'),
      text('subject'),
      area('members', 4),
      area('body', 10),
    ],
  },
  {
    key: 'powerOfAttorney',
    group: 'letters',
    staff: true,
    fields: [
      text('docNumber', true),
      date('docDate'),
      text('fullName', true),
      text('regNo', true),
      text('position', true),
      text('phone', true),
      area('authority', 3),
      text('validUntil'),
      ...SIGNER,
      text('accountantName', true),
    ],
  },
  {
    key: 'certificate',
    group: 'staff',
    staff: true,
    fields: [
      text('docNumber', true),
      date('docDate'),
      text('fullName', true),
      text('regNo', true),
      text('position', true),
      date('employedOn'),
      text('salary', true),
      text('purpose', true),
      area('note', 2),
      ...SIGNER,
    ],
  },
  {
    key: 'request',
    group: 'staff',
    staff: true,
    fields: [
      text('recipient'),
      text('fullName', true),
      text('position', true),
      text('division', true),
      text('phone', true),
      area('body', 10),
      date('docDate'),
    ],
  },
  {
    key: 'application',
    group: 'staff',
    staff: true,
    fields: [
      text('recipient'),
      text('fullName', true),
      text('position', true),
      text('division', true),
      text('phone', true),
      area('body', 10),
      date('docDate'),
    ],
  },
  {
    key: 'explanation',
    group: 'staff',
    staff: true,
    fields: [
      text('recipient'),
      text('fullName', true),
      text('position', true),
      text('division', true),
      text('phone', true),
      text('subject'),
      area('body', 10),
      date('docDate'),
    ],
  },
  {
    key: 'jobApplication',
    group: 'staff',
    fields: [
      text('appliedPosition'),
      text('fullName', true),
      text('regNo', true),
      date('birthDate'),
      text('gender', true),
      text('phone', true),
      text('email', true),
      text('address'),
      text('maritalStatus', true),
      text('expectedSalary', true),
      { key: 'education', kind: 'table', columns: ['school', 'major', 'years'], rows: 3 },
      {
        key: 'workHistory',
        kind: 'table',
        columns: ['organisation', 'jobTitle', 'years', 'leftReason'],
        rows: 4,
      },
      {
        key: 'family',
        kind: 'table',
        columns: ['relation', 'personName', 'occupation'],
        rows: 4,
      },
      area('skills', 3),
      text('emergencyContact'),
      date('docDate'),
    ],
  },
];

export const TEMPLATE_GROUPS: readonly TemplateGroup[] = ['letters', 'orders', 'staff'];

export function templateOf(key: string | null): DocTemplate {
  return TEMPLATES.find((template) => template.key === key) ?? TEMPLATES[0]!;
}

/** A field's value as text ('' for none or a table). */
export function textOf(values: DocValues, key: FieldKey): string {
  const value = values[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** The non-empty lines of a multi-line field, trimmed. */
export function linesOf(values: DocValues, key: FieldKey): string[] {
  return textOf(values, key)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** A table field's rows, padded to at least `min` rows of `width` cells (blank rows print as lines). */
export function rowsOf(values: DocValues, key: FieldKey, width: number, min: number): TableValue {
  const value = values[key];
  const rows = Array.isArray(value) ? value : [];
  const filled = rows.filter((row) => row.some((cell) => cell.trim() !== ''));
  const out = filled.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ''));
  while (out.length < min) out.push(Array.from({ length: width }, () => ''));
  return out;
}

export interface Chapter {
  title: string | null;
  articles: string[];
}

/**
 * A regulation's text: a line starting with «#» opens a chapter, every other line is an article of
 * the open chapter (numbered 1.1, 1.2 … on paper). Lines before the first «#» form a chapter with
 * no title.
 */
export function chaptersOf(source: string): Chapter[] {
  const chapters: Chapter[] = [];
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('#')) {
      chapters.push({ title: line.replace(/^#+\s*/, ''), articles: [] });
      continue;
    }
    if (chapters.length === 0) chapters.push({ title: null, articles: [] });
    chapters[chapters.length - 1]!.articles.push(line);
  }
  return chapters;
}

/** `Б.Болд` from «Батын Болд» (the last word with the first word's initial), for signature lines. */
export function shortName(full: string): string {
  const words = full.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return full.trim();
  const first = words[0]!;
  if (first.endsWith('.')) return words.join(' ');
  return `${first.charAt(0)}.${words[words.length - 1]}`;
}

/** `2026-12-21` → `2026.12.21`; anything else as typed. */
export function dotDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.replaceAll('-', '.') : value;
}

/** `2026-12-21` → { y: 2026, m: 12, d: 21 }, or null. */
export function dateParts(value: string): { y: string; m: string; d: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return { y: match[1]!, m: String(Number(match[2])), d: String(Number(match[3])) };
}
