import { maskSecret } from './secret-box';

describe('maskSecret', () => {
  it('shows the first four characters of a long secret, then ****', () => {
    expect(maskSecret('EAAGm0PX4ZCpsBAKZCtoken')).toBe('EAAG****');
  });

  it('never shows more than a quarter of a short secret', () => {
    expect(maskSecret('abcdefgh')).toBe('ab****');
    expect(maskSecret('abc')).toBe('****');
  });

  it('shows no character of a password', () => {
    expect(maskSecret('hunter2-long-password', { reveal: false })).toBe('****');
  });

  it('is null when nothing is saved or the saved value cannot be opened', () => {
    expect(maskSecret(undefined)).toBeNull();
    expect(maskSecret(null)).toBeNull();
    expect(maskSecret('')).toBeNull();
  });
});
