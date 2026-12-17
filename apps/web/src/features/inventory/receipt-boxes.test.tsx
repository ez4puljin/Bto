import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '@/lib/i18n';
import { BoxCount } from './receipt-boxes';

const box = { factor: '24', baseUnitName: 'ш' };

describe('BoxCount (owner 2026-12-17)', () => {
  it('shows whole boxes and the pieces in one box', () => {
    render(<BoxCount box={box} qtyBase="480" />);
    expect(screen.getByText('20 хайрцаг · хайрцагтаа 24 ш')).toBeInTheDocument();
  });
  it('shows the pieces left over', () => {
    render(<BoxCount box={box} qtyBase="80" />);
    expect(screen.getByText('3 хайрцаг + 8 ш · хайрцагтаа 24 ш')).toBeInTheDocument();
  });
  it('shows only the box size under one box, nothing without a box', () => {
    const { container, rerender } = render(<BoxCount box={box} qtyBase="10" />);
    expect(screen.getByText('хайрцагтаа 24 ш')).toBeInTheDocument();
    rerender(<BoxCount box={null} qtyBase="10" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BoxCount box={box} qtyBase="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
