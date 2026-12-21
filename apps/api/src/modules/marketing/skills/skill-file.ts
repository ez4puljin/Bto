import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ImageSize } from '../../../integrations/image-gen';

/**
 * «Маркетингийн зураг» skills (ADR-0261): one Markdown file per kind of advertising picture in this
 * folder, written for a person to read and change. A file `<id>.md` holds
 *
 *   ---                                  the header: `title`, `description`, `size`
 *   title: Хямдралын постер              (square | portrait | landscape) and `order`
 *   ---
 *   | key | type | label | required | hint |   the first table: the window's fields
 *   ## Prompt                            everything below it: the words sent to the image model,
 *                                        with {{key}} for a field and {{#key}}…{{/key}} for a part
 *                                        kept only when that field is filled
 *
 * `_common.md` is added to every skill's prompt; other files starting with `_` are ignored. A field
 * `type` is `product` (picked from the catalogue; its name fills {{key}} and its main photo goes to
 * the model), `text`, `textarea` or `select` (the hint lists the choices, split by `/`).
 */

export const SKILL_FIELD_TYPES = ['product', 'text', 'textarea', 'select', 'check'] as const;
export type SkillFieldType = (typeof SKILL_FIELD_TYPES)[number];

export const SKILL_SHAPES = ['square', 'portrait', 'landscape'] as const;
export type SkillShape = (typeof SKILL_SHAPES)[number];

export const SHAPE_SIZE: Readonly<Record<SkillShape, ImageSize>> = {
  square: '1024x1024',
  portrait: '1024x1536',
  landscape: '1536x1024',
};

/** The longest value a field takes. */
export const FIELD_MAX_LENGTH: Readonly<Record<SkillFieldType, number>> = {
  product: 20,
  text: 200,
  textarea: 800,
  select: 200,
  check: 3,
};

/**
 * What a field takes from the chosen product (ADR-0265), named in the skill table's sixth column:
 * its name, its price today without and with the discount programs, and the discount in percent.
 */
export const PRODUCT_FACTS = ['name', 'regularPrice', 'price', 'discount'] as const;
export type ProductFact = (typeof PRODUCT_FACTS)[number];

/** The field every skill gets last: the person's own wishes, sent after the rules (ADR-0265). */
export const EXTRA_FIELD: SkillField = {
  key: 'extra',
  type: 'textarea',
  label: 'Нэмэлт заавар (заавал биш)',
  required: false,
  placeholder: 'Жишээ: цэнхэр өнгө давамгайлсан, шинэ жилийн чимэглэлтэй, текст зүүн талд',
  options: [],
  fill: null,
  checked: false,
};

export interface SkillField {
  key: string;
  type: SkillFieldType;
  label: string;
  required: boolean;
  /** An example shown in an empty box; null for a select. */
  placeholder: string | null;
  /** A select's choices; empty otherwise. */
  options: string[];
  /** Filled from the chosen product when it is picked (ADR-0265); null otherwise. */
  fill: ProductFact | null;
  /** A check that starts ticked. */
  checked: boolean;
}

export interface MarketingSkill {
  id: string;
  title: string;
  description: string;
  shape: SkillShape;
  order: number;
  fields: SkillField[];
  /** The words sent to the model, with the placeholders still in them. */
  prompt: string;
}

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const YES = new Set(['yes', 'true', 'тийм', 'заавал', '+', 'x']);
const PROMPT_HEADING = /^#{1,3}\s*(prompt|заавар)\b/i;

export class SkillFileError extends Error {}

/** One skill from its file's text; a `SkillFileError` tells what is wrong with it. */
export function parseSkill(id: string, text: string): MarketingSkill {
  if (!ID.test(id))
    throw new SkillFileError(`skill id "${id}" must be lowercase letters, digits and -`);
  const { header, body } = splitHeader(text.replace(/\r\n?/g, '\n'));
  const title = header.get('title');
  if (!title) throw new SkillFileError(`${id}: the header has no title`);
  const shape = (header.get('size') ?? 'square') as SkillShape;
  if (!SKILL_SHAPES.includes(shape)) {
    throw new SkillFileError(`${id}: size must be one of ${SKILL_SHAPES.join(', ')}`);
  }
  const orderText = header.get('order');
  const order = orderText && /^\d{1,4}$/.test(orderText) ? Number.parseInt(orderText, 10) : 1000;

  const lines = body.split('\n');
  const promptAt = lines.findIndex((line) => PROMPT_HEADING.test(line.trim()));
  if (promptAt < 0) throw new SkillFileError(`${id}: no "## Prompt" heading`);
  const prompt = lines
    .slice(promptAt + 1)
    .join('\n')
    .trim();
  if (!prompt) throw new SkillFileError(`${id}: the prompt is empty`);
  const fields = parseFields(id, lines.slice(0, promptAt));
  for (const key of placeholdersOf(prompt)) {
    if (!fields.some((field) => field.key === key)) {
      throw new SkillFileError(`${id}: {{${key}}} is not a field`);
    }
  }
  if (!fields.some((field) => field.key === EXTRA_FIELD.key)) fields.push(EXTRA_FIELD);
  return {
    id,
    title,
    description: header.get('description') ?? '',
    shape,
    order,
    fields,
    prompt,
  };
}

/** The text every prompt ends with (`_common.md` below its prompt heading, or all of it). */
export function parseCommon(text: string): string {
  const { body } = splitHeader(text.replace(/\r\n?/g, '\n'));
  const lines = body.split('\n');
  const at = lines.findIndex((line) => PROMPT_HEADING.test(line.trim()));
  return lines
    .slice(at + 1)
    .join('\n')
    .trim();
}

/** Every skill of a folder, ordered; a broken file is reported and left out, never the rest. */
export function loadSkills(
  folder: string,
  report: (message: string) => void,
): { skills: MarketingSkill[]; common: string; styles: string[] } {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith('.md'));
  } catch {
    report(`the skills folder ${folder} cannot be read`);
    return { skills: [], common: '', styles: [] };
  }
  const skills: MarketingSkill[] = [];
  let common = '';
  let styles: string[] = [];
  for (const name of names.sort()) {
    const text = readFileSync(join(folder, name), 'utf8');
    if (name === '_common.md') {
      common = parseCommon(text);
      continue;
    }
    if (name === '_styles.md') {
      styles = parseStyles(text);
      continue;
    }
    if (name.startsWith('_')) continue;
    try {
      skills.push(parseSkill(name.slice(0, -'.md'.length), text));
    } catch (error: unknown) {
      if (!(error instanceof SkillFileError)) throw error;
      report(error.message);
    }
  }
  skills.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  return { skills, common, styles };
}

/**
 * The looks a picture is given one of at random (`_styles.md`, ADR-0265): every `- ` line below
 * its prompt heading, so two pictures of one skill do not share a background.
 */
export function parseStyles(text: string): string[] {
  return parseCommon(text)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
}

/**
 * The prompt with the values in it: `{{#key}}…{{/key}}` is kept only when `key` has a value, and
 * `{{key}}` is replaced by it. Values are single-spaced so a typed line cannot start a new section.
 */
export function renderPrompt(
  skill: MarketingSkill,
  values: Readonly<Record<string, string>>,
  common: string,
  extras: {
    style?: string | null;
    brand?: string | null;
    logo?: boolean;
    /** Several products on one picture, each with the price written beside it (owner 2026-12-21). */
    products?: readonly { name: string; price: string }[];
  } = {},
): string {
  const value = (key: string) => (values[key] ?? '').replace(/\s+/g, ' ').trim();
  // sections may sit inside each other ({{#showBadge}}{{#badge}}…{{/badge}}{{/showBadge}})
  let kept = skill.prompt;
  for (let round = 0; round < 5; round += 1) {
    const next = kept.replace(
      /\{\{#([A-Za-z][A-Za-z0-9_]*)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
      (_all, key: string, inner: string) => (value(key) ? inner : ''),
    );
    if (next === kept) break;
    kept = next;
  }
  const filled = kept.replace(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g, (_all, key: string) =>
    value(key),
  );
  // a line that would write an empty quote ("") asks for nothing: a field left empty or carried
  // by the products' own prices
  const lines = filled.split('\n').filter((line) => !line.includes('""'));
  const parts = [
    lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  ];
  const products = (extras.products ?? []).map((item) => ({
    name: item.name.replace(/\s+/g, ' ').trim(),
    price: item.price.replace(/\s+/g, ' ').trim(),
  }));
  if (products.length === 1 && products[0]?.price) {
    parts.push(
      `Show a neat price tag "${products[0].price}" beside the product, written exactly like that.`,
    );
  } else if (products.length > 1) {
    parts.push(
      [
        `This picture shows these ${products.length} products together, each one clearly visible and arranged neatly (in a row or a grid), with its own price tag right beside it. Write each price exactly as given, and only the prices given:`,
        ...products.map((item) =>
          item.price
            ? `- "${item.name}": price tag "${item.price}"`
            : `- "${item.name}": no price tag`,
        ),
      ].join('\n'),
    );
  }
  if (extras.style) parts.push(`Visual style for this picture: ${extras.style}`);
  if (extras.brand) {
    parts.push(
      `Show the store's name "${extras.brand.replace(/\s+/g, ' ').trim()}" on the picture, smaller than the headline but clearly readable, written exactly like that.`,
    );
  }
  if (extras.logo) {
    parts.push(
      "Keep the top-right corner (about a fifth of the width and a sixth of the height) plain and free of text and important details: the store's logo is placed there afterwards. Do not draw any logo yourself.",
    );
  }
  if (common) parts.push(common);
  const extra = value(EXTRA_FIELD.key);
  if (extra) {
    parts.push(
      `Extra wishes from the store (follow them unless they break the rules above): ${extra}`,
    );
  }
  return parts.join('\n\n');
}

function splitHeader(text: string): { header: Map<string, string>; body: string } {
  const header = new Map<string, string>();
  if (!text.startsWith('---\n')) return { header, body: text };
  const end = text.indexOf('\n---', 4);
  if (end < 0) return { header, body: text };
  for (const line of text.slice(4, end).split('\n')) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line
      .slice(at + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key && value) header.set(key, value);
  }
  return { header, body: text.slice(end + 4).replace(/^[^\n]*\n/, '') };
}

function parseFields(id: string, lines: readonly string[]): SkillField[] {
  const rows = lines
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .map((line) =>
      line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((cell) => cell.trim()),
    );
  // The first row names the columns, the second is the --- line.
  const fields: SkillField[] = [];
  for (const cells of rows.slice(2)) {
    const [key = '', type = '', label = '', required = '', hint = '', fillText = ''] = cells;
    if (!KEY.test(key)) throw new SkillFileError(`${id}: field key "${key}" is not a plain word`);
    if (!SKILL_FIELD_TYPES.includes(type as SkillFieldType)) {
      throw new SkillFileError(`${id}: field ${key} has type "${type}"`);
    }
    if (!label) throw new SkillFileError(`${id}: field ${key} has no label`);
    if (fields.some((field) => field.key === key)) {
      throw new SkillFileError(`${id}: field ${key} appears twice`);
    }
    const fieldType = type as SkillFieldType;
    const options =
      fieldType === 'select'
        ? hint
            .split('/')
            .map((option) => option.trim())
            .filter(Boolean)
        : [];
    if (fieldType === 'select' && options.length < 2) {
      throw new SkillFileError(`${id}: select ${key} needs at least two choices split by /`);
    }
    const fill = fillText ? (fillText as ProductFact) : null;
    if (fill !== null && !PRODUCT_FACTS.includes(fill)) {
      throw new SkillFileError(`${id}: field ${key} fills "${fillText}" from the product`);
    }
    const plain = fieldType === 'select' || fieldType === 'check';
    fields.push({
      key,
      type: fieldType,
      label,
      required: fieldType !== 'check' && YES.has(required.toLowerCase()),
      placeholder: plain || !hint ? null : hint,
      options,
      fill,
      checked: fieldType === 'check' && YES.has(hint.toLowerCase()),
    });
  }
  if (fields.filter((field) => field.type === 'product').length > 1) {
    throw new SkillFileError(`${id}: at most one product field`);
  }
  return fields;
}

function placeholdersOf(prompt: string): string[] {
  return [...prompt.matchAll(/\{\{[#/]?([A-Za-z][A-Za-z0-9_]*)\}\}/g)].map(
    (match) => match[1] ?? '',
  );
}
