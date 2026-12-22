const KEY = 'tugeel.officeDocs.org.v1';

/**
 * The details «Бичиг баримт» kept in the browser from 2026-12-21 until the server held them
 * (ADR-0383). Read only: they stand in, and fill the form, until «Байгууллагын мэдээлэл» is saved.
 */
export function typedDetails(): Record<string, string | undefined> | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (typeof value !== 'object' || value === null) return null;
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
      ),
    );
  } catch {
    return null;
  }
}
