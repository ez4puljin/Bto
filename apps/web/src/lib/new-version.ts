import { workDone } from '@/lib/unfinished-work';

/** The build this tab last reloaded itself for, and when. */
const KEY = 'bto.new-version-reload';
/** Two reloads by themselves are never closer than this. */
const APART_MS = 60_000;

/** How long the tab waits for what the user started before: many cards moving, paper. */
const PATIENCE_MS = 120_000;

/** The page's own script: its name carries the build's hash. */
const buildOf = () =>
  document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? '';

/** Whether this tab may reload itself now; writes down that it does. */
function mayReload(): boolean {
  try {
    const build = buildOf();
    const last = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as {
      build?: unknown;
      at?: unknown;
    } | null;
    // The last reload brought the same build back, so another one would too.
    if (last?.build === build) return false;
    if (typeof last?.at === 'number' && Math.abs(Date.now() - last.at) < APART_MS) return false;
    window.sessionStorage.setItem(KEY, JSON.stringify({ build, at: Date.now() }));
    return true;
  } catch {
    // A browser that keeps nothing cannot promise to do it only once.
    return false;
  }
}

/** The server's door is open: a reload brings a page, not the browser's «no connection». */
async function serverAnswers(): Promise<boolean> {
  try {
    return (await fetch('/', { method: 'HEAD', cache: 'no-store' })).ok;
  } catch {
    return false;
  }
}

/**
 * A page's code did not come. An update replaces the hashed files on the server while tabs stay
 * open for days, so the usual reason is that this tab's build is gone: the tab reloads itself once,
 * at the address just opened, and comes back with the new build, after what the user started before
 * is done (`unfinished-work`). Answers false when it stays: the
 * user went on to another page meanwhile (what is typed there is theirs), paper is being printed,
 * the server is away, or a reload has already been tried.
 */
export async function reloadForNewVersion(
  openedPath: string,
  reload: () => void = () => window.location.reload(),
): Promise<boolean> {
  if (!(await serverAnswers()) || !(await workDone(PATIENCE_MS))) return false;
  if (window.location.pathname !== openedPath) return false;
  if (document.querySelector('[data-print-job]')) return false;
  if (!mayReload()) return false;
  reload();
  return true;
}
