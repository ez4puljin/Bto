import { describe, expect, it } from 'vitest';
import { TEMPLATES, chaptersOf, dateParts, dotDate, rowsOf, shortName } from './templates';

describe('office document templates', () => {
  it('splits a regulation into chapters at «#» lines', () => {
    expect(chaptersOf('Intro\n# One\na\n\nb\n## Two\nc')).toEqual([
      { title: null, articles: ['Intro'] },
      { title: 'One', articles: ['a', 'b'] },
      { title: 'Two', articles: ['c'] },
    ]);
  });

  it('shortens a full name for the signature line', () => {
    expect(shortName('Batyn Bold')).toBe('B.Bold');
    expect(shortName('B.Bold')).toBe('B.Bold');
    expect(shortName('B. Bold')).toBe('B. Bold');
  });

  it('formats dates the way papers print them', () => {
    expect(dotDate('2026-12-21')).toBe('2026.12.21');
    expect(dateParts('2026-03-05')).toEqual({ y: '2026', m: '3', d: '5' });
    expect(dateParts('')).toBeNull();
  });

  it('pads a table to its blank rows and drops empty typed rows', () => {
    expect(
      rowsOf(
        {
          education: [
            ['A', 'B'],
            ['', ''],
          ],
        },
        'education',
        3,
        2,
      ),
    ).toEqual([
      ['A', 'B', ''],
      ['', '', ''],
    ]);
  });

  it('names every template once', () => {
    const keys = TEMPLATES.map((template) => template.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
