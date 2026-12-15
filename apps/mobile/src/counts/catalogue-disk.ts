import { Directory, File, Paths } from 'expo-file-system';
import { type CountCatalogue, isCatalogue } from './catalogue';

/**
 * The counter's product list on the phone's disk (ADR-0366): one file per server and user,
 * `<documents>/bto-counts/<server>-<userId>.json`, written whole (a new file, then renamed over the
 * old one) so a failed download never leaves half a list.
 */
const nameOf = (server: string, userId: number) =>
  `${server.replace(/[^a-z0-9]+/gi, '_')}-${userId}.json`;

export async function loadCatalogue(
  server: string,
  userId: number,
): Promise<CountCatalogue | null> {
  try {
    const file = new File(Paths.document, 'bto-counts', nameOf(server, userId));
    if (!file.exists) return null;
    const value = JSON.parse(await file.text()) as unknown;
    return isCatalogue(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveCatalogue(
  server: string,
  userId: number,
  catalogue: CountCatalogue,
): Promise<void> {
  const folder = new Directory(Paths.document, 'bto-counts');
  folder.create({ intermediates: true, idempotent: true });
  const name = nameOf(server, userId);
  const fresh = new File(folder, `${name}.new`);
  fresh.create({ overwrite: true });
  fresh.write(JSON.stringify(catalogue));
  const old = new File(folder, name);
  if (old.exists) old.delete();
  fresh.rename(name);
  return Promise.resolve();
}
