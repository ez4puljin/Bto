import { readJson, userKey, writeJson } from '../device/storage';
import { type CountCatalogue, isCatalogue } from './catalogue';

/**
 * The counter's product list in the browser (the iPhone's copy, ADR-0301): the browser's own
 * storage. Safari keeps only a few megabytes there; when the list does not fit it is simply not
 * kept, and a code read without the server is kept by its digits and found once the server answers.
 */
export async function loadCatalogue(
  server: string,
  userId: number,
): Promise<CountCatalogue | null> {
  const value = await readJson(userKey('countCatalogue', server, userId));
  return isCatalogue(value) ? value : null;
}

export async function saveCatalogue(
  server: string,
  userId: number,
  catalogue: CountCatalogue,
): Promise<void> {
  await writeJson(userKey('countCatalogue', server, userId), catalogue);
}
