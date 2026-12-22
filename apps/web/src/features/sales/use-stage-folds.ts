import { useCallback, useMemo, useState } from 'react';
import { useAuthState } from '@/app/auth-context';

/** Stage id → folded (`true`) or kept open (`false`) by hand; a stage not named folds by itself. */
type Folds = Readonly<Record<string, boolean>>;

const NONE: Folds = {};

function read(key: string): Folds {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (typeof value !== 'object' || value === null) return NONE;
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
      ),
    );
  } catch {
    // Storage blocked or not JSON: every stage folds by itself.
    return NONE;
  }
}

/**
 * Which columns of the sales boards stand folded (owner 2026-12-23: most screens are 1920 wide or
 * smaller). A stage without orders folds by itself; a stage folded or opened by hand stays so for
 * the signed-in user in this browser (`tugeel.salesStageFolds.v1:<userId>`).
 */
export function useStageFolds() {
  const auth = useAuthState();
  const userId = auth.status === 'authenticated' ? auth.me.id : 0;
  const key = `tugeel.salesStageFolds.v1:${userId}`;
  const stored = useMemo(() => read(key), [key]);
  const [chosen, setChosen] = useState<{ key: string; folds: Folds } | null>(null);
  const folds = chosen?.key === key ? chosen.folds : stored;
  const isFolded = (stageId: number, empty: boolean) => folds[String(stageId)] ?? empty;
  /** `empty`: how the stage stands by itself; a choice equal to it is forgotten. */
  const setFolded = useCallback(
    (stageId: number, folded: boolean, empty: boolean) => {
      const next: Record<string, boolean> = { ...read(key) };
      if (folded === empty) delete next[String(stageId)];
      else next[String(stageId)] = folded;
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage blocked or full: the choice lasts until the page is closed.
      }
      setChosen({ key, folds: next });
    },
    [key],
  );
  return { isFolded, setFolded };
}
