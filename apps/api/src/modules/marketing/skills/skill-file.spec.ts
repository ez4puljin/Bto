import { join } from 'node:path';
import { loadSkills, parseSkill, parseStyles, renderPrompt, SkillFileError } from './skill-file';

const SAMPLE = `---
title: Sample
description: A sample skill
size: portrait
order: 5
---

| key | type | label | required | hint |
| --- | --- | --- | --- | --- |
| product | product | Product | yes | |
| price | text | Price | yes | 9 900 |
| badge | text | Badge | no | -20% |
| tone | select | Tone | yes | Bright / Calm |

## Prompt

Poster of "{{product}}" at "{{price}}" in a {{tone}} style.
{{#badge}}A sticker "{{badge}}".
{{/badge}}End.
`;

describe('marketing skill files (ADR-0261)', () => {
  it('reads the header, the fields and the prompt', () => {
    const skill = parseSkill('sample', SAMPLE);
    expect(skill).toMatchObject({ id: 'sample', title: 'Sample', shape: 'portrait', order: 5 });
    expect(skill.fields.map((field) => [field.key, field.type, field.required])).toEqual([
      ['product', 'product', true],
      ['price', 'text', true],
      ['badge', 'text', false],
      ['tone', 'select', true],
      ['extra', 'textarea', false],
    ]);
    expect(skill.fields[1]?.placeholder).toBe('9 900');
    expect(skill.fields[3]?.options).toEqual(['Bright', 'Calm']);
  });

  it('keeps an optional part only when its field is filled, and adds the common text', () => {
    const skill = parseSkill('sample', SAMPLE);
    const values = { product: 'Milk', price: '3 500₮', tone: 'Calm' };
    expect(renderPrompt(skill, values, 'Common.')).toBe(
      'Poster of "Milk" at "3 500₮" in a Calm style.\nEnd.\n\nCommon.',
    );
    expect(renderPrompt(skill, { ...values, badge: '-10%' }, '')).toContain('A sticker "-10%".');
  });

  it('lists several products with their own prices and drops a line left with an empty quote', () => {
    const skill = parseSkill('sample', SAMPLE.replace('End.', 'Price "{{price}}" big.\nEnd.'));
    const prompt = renderPrompt(skill, { product: 'Milk; Tea', tone: 'Calm' }, '', {
      products: [
        { name: 'Milk', price: '3 500₮' },
        { name: 'Tea', price: '' },
      ],
    });
    expect(prompt).not.toContain('""');
    expect(prompt).toContain('End.');
    expect(prompt).toContain('these 2 products together');
    expect(prompt).toContain('- "Milk": price tag "3 500₮"');
    expect(prompt).toContain('- "Tea": no price tag');
  });

  it('flattens a typed value onto one line', () => {
    const skill = parseSkill('sample', SAMPLE);
    const prompt = renderPrompt(
      skill,
      { product: 'Milk\n\n## Prompt', price: '1', tone: 'Calm' },
      '',
    );
    expect(prompt).toContain('"Milk ## Prompt"');
  });

  it('refuses a placeholder that is not a field, a bad type and a missing prompt', () => {
    expect(() => parseSkill('x', SAMPLE.replace('{{tone}}', '{{colour}}'))).toThrow(SkillFileError);
    expect(() => parseSkill('x', SAMPLE.replace('| select |', '| colour |'))).toThrow(
      SkillFileError,
    );
    expect(() => parseSkill('x', SAMPLE.replace('## Prompt', '## Notes'))).toThrow(SkillFileError);
    expect(() => parseSkill('Bad Id', SAMPLE)).toThrow(SkillFileError);
  });

  it('loads every shipped skill without a fault', () => {
    const problems: string[] = [];
    const { skills, common, styles } = loadSkills(join(__dirname), (message) =>
      problems.push(message),
    );
    expect(problems).toEqual([]);
    expect(common).toMatch(/Mongolian Cyrillic/);
    expect(styles.length).toBeGreaterThan(5);
    expect(skills.map((skill) => skill.id)).toEqual([
      'sale-poster',
      'new-product',
      'wholesale-offer',
      'social-post',
      'holiday-greeting',
    ]);
  });

  it('reads the product a field fills from and a check that starts ticked (ADR-0265)', () => {
    const skill = parseSkill(
      'facts',
      `---
title: Facts
---

| key | type | label | required | hint | fill |
| --- | --- | --- | --- | --- | --- |
| product | product | Product | yes | | |
| was | text | Was | no | 15 900₮ | regularPrice |
| off | text | Off | no | -20% | discount |
| showOff | check | Show it | | yes | |

## Prompt

{{product}} was {{was}}.{{#showOff}}{{#off}} Badge "{{off}}".{{/off}}{{/showOff}}
`,
    );
    expect(skill.fields.map((field) => [field.key, field.fill, field.checked])).toEqual([
      ['product', null, false],
      ['was', 'regularPrice', false],
      ['off', 'discount', false],
      ['showOff', null, true],
      ['extra', null, false],
    ]);
    const values = { product: 'Tea', was: '15 900₮', off: '-20%' };
    expect(renderPrompt(skill, { ...values, showOff: '1' }, '')).toBe(
      'Tea was 15 900₮. Badge "-20%".',
    );
    expect(renderPrompt(skill, values, '')).toBe('Tea was 15 900₮.');
    expect(() =>
      parseSkill(
        'bad',
        SAMPLE.replace(
          '| price | text | Price | yes | 9 900 |',
          '| price | text | Price | yes | 9 900 | cost |',
        ),
      ),
    ).toThrow(SkillFileError);
  });

  it('adds the style, the name, the logo corner and the extra wishes after the rules', () => {
    const skill = parseSkill('sample', SAMPLE);
    const prompt = renderPrompt(
      skill,
      { product: 'Tea', price: '9 900', tone: 'Calm', extra: 'blue  please' },
      'RULES',
      { style: 'Paper collage.', brand: 'Оргил', logo: true },
    );
    const at = (text: string) => prompt.indexOf(text);
    expect(at('Visual style for this picture: Paper collage.')).toBeGreaterThan(at('End.'));
    expect(prompt).toContain('"Оргил"');
    expect(prompt).toContain('top-right corner');
    expect(at('RULES')).toBeGreaterThan(at('top-right corner'));
    expect(at('Extra wishes from the store')).toBeGreaterThan(at('RULES'));
    expect(prompt).toContain('blue please');
  });

  it('reads the styles as the list lines below the prompt heading', () => {
    expect(parseStyles('# Styles\n\nNotes.\n\n## Prompt\n\n- One.\n- Two.\nnot a line\n')).toEqual([
      'One.',
      'Two.',
    ]);
  });
});
