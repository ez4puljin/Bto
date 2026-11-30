import { imageCostUsd } from './image-cost';

describe('imageCostUsd (ADR-0262)', () => {
  it('prices the reported tokens', () => {
    const cost = imageCostUsd(
      { inputTokens: 1_000, outputTokens: 4_000, imageInputTokens: 600 },
      '1024x1024',
      'medium',
    );
    // 400 text × $5 + 600 image × $10 + 4000 × $40, per million
    expect(cost.toFixed(6)).toBe('0.168000');
  });

  it('falls back to the price of one picture by size and quality', () => {
    expect(imageCostUsd(null, '1024x1024', 'low').toFixed(3)).toBe('0.011');
    expect(imageCostUsd(null, '1024x1536', 'high').toFixed(2)).toBe('0.25');
  });
});
