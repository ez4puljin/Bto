/** Who can say that something the user started still runs in this tab. */
const checks = new Set<() => boolean>();

/** `check` answers whether its work still runs; a reload by itself waits for it (`new-version`). */
export function reportWork(check: () => boolean): void {
  checks.add(check);
}

/** Work that a reload would cut off: an answer awaited, cards moving, paper to print. */
export const hasUnfinishedWork = () => [...checks].some((check) => check());

const LOOK_AGAIN_MS = 250;

/** Answers true once nothing runs any more, false when it still does after `patienceMs`. */
export async function workDone(patienceMs: number): Promise<boolean> {
  const until = Date.now() + patienceMs;
  while (hasUnfinishedWork()) {
    if (Date.now() > until) return false;
    await new Promise((resolve) => window.setTimeout(resolve, LOOK_AGAIN_MS));
  }
  return true;
}
