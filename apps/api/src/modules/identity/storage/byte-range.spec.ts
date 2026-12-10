import { byteRange } from './byte-range';

describe('the public files’ byte ranges (ADR-0312)', () => {
  it('serves the whole file without a range, or with a form it does not serve', () => {
    expect(byteRange(undefined, 100)).toBeNull();
    expect(byteRange('bytes=0-9,20-29', 100)).toBeNull();
    expect(byteRange('items=0-9', 100)).toBeNull();
    expect(byteRange('bytes=-', 100)).toBeNull();
    expect(byteRange('bytes=9-2', 100)).toBeNull();
  });

  it('reads one range, open at either end, cut at the file’s end', () => {
    expect(byteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(byteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
  });

  it('refuses a range outside the file', () => {
    expect(byteRange('bytes=100-', 100)).toBe('UNSATISFIABLE');
    expect(byteRange('bytes=-0', 100)).toBe('UNSATISFIABLE');
    expect(byteRange('bytes=0-', 0)).toBe('UNSATISFIABLE');
  });
});
