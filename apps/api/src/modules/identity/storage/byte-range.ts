/**
 * The one range of a `Range` header (`bytes=a-b`, `bytes=a-`, `bytes=-n`) within a file of `size`
 * bytes; null without a header or with a form this route does not serve (several ranges, another
 * unit: the whole file is sent, as the standard allows), UNSATISFIABLE when it lies outside.
 */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'UNSATISFIABLE' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match) return null;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return null;
  if (first === '') {
    const suffix = Number.parseInt(last, 10);
    if (suffix === 0 || size === 0) return 'UNSATISFIABLE';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number.parseInt(first, 10);
  if (start >= size) return 'UNSATISFIABLE';
  const end = last === '' ? size - 1 : Math.min(Number.parseInt(last, 10), size - 1);
  if (end < start) return null;
  return { start, end };
}
