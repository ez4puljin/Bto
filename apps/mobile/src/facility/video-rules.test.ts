import { describe, expect, it } from 'vitest';
import { clock, megabytes } from './video-rules';

describe('the counter video’s clock and size', () => {
  it('shows minutes and seconds', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(67)).toBe('1:07');
    expect(clock(600)).toBe('10:00');
  });

  it('shows megabytes with one decimal', () => {
    expect(megabytes(0)).toBe('0');
    expect(megabytes(10)).toBe('0.1');
    expect(megabytes(5 * 1024 * 1024)).toBe('5.0');
    expect(megabytes(12_345_678)).toBe('11.8');
  });
});
