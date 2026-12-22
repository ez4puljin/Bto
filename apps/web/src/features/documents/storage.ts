import type { DocValues, TemplateKey } from './templates';

const DRAFT_KEY = (template: TemplateKey) => `tugeel.officeDocs.draft.v1.${template}`;

function read<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full or blocked storage only loses the convenience of remembering.
  }
}

export function readDraft(template: TemplateKey): DocValues | null {
  return read<DocValues>(DRAFT_KEY(template));
}

export function writeDraft(template: TemplateKey, values: DocValues | null) {
  write(DRAFT_KEY(template), values);
}
