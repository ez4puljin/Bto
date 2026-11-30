import { join } from 'node:path';
import { loadSkills, parseSkill, renderPrompt, SkillFileError } from './skill-file';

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
    const { skills, common } = loadSkills(join(__dirname), (message) => problems.push(message));
    expect(problems).toEqual([]);
    expect(common).toMatch(/Mongolian Cyrillic/);
    expect(skills.map((skill) => skill.id)).toEqual([
      'sale-poster',
      'new-product',
      'wholesale-offer',
      'social-post',
      'holiday-greeting',
    ]);
  });
});
