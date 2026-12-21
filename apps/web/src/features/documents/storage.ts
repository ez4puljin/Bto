import { useCallback, useState } from 'react';
import type { DocValues, TemplateKey } from './templates';

/**
 * The organisation's details for the letterhead and the signatures. The server's company record
 * holds only the name and numbers, so the rest is typed once on this computer and kept here.
 */
export interface OrgDetails {
  name: string;
  registerNo: string;
  address: string;
  phone: string;
  email: string;
  city: string;
  directorTitle: string;
  directorName: string;
  accountantName: string;
}

export const ORG_FIELDS: readonly (keyof OrgDetails)[] = [
  'name',
  'registerNo',
  'address',
  'phone',
  'email',
  'city',
  'directorTitle',
  'directorName',
  'accountantName',
];

const ORG_KEY = 'tugeel.officeDocs.org.v1';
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

export function useOrgDetails(): [Partial<OrgDetails>, (next: Partial<OrgDetails>) => void] {
  const [org, setOrg] = useState<Partial<OrgDetails>>(() => read(ORG_KEY) ?? {});
  const save = useCallback((next: Partial<OrgDetails>) => {
    write(ORG_KEY, next);
    setOrg(next);
  }, []);
  return [org, save];
}

export function readDraft(template: TemplateKey): DocValues | null {
  return read<DocValues>(DRAFT_KEY(template));
}

export function writeDraft(template: TemplateKey, values: DocValues | null) {
  write(DRAFT_KEY(template), values);
}
