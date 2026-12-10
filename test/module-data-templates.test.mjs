import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// Template strings and string methods in module data, and exported data Node computes at
// compile time (an exported constant lives on `exports` in the CommonJS the evaluator loads).
const SOURCE = `
const BASE = 'http://example.org/rels';
const CD4 = 'cd4';

export const TYPES = {
  document: \`\${BASE}/document\`,
  styles: \`\${BASE}/styles\`,
  count: \`\${BASE.length} chars\`,
};

function path(text: string, fill: boolean): { d: string; fill: boolean } {
  return { d: text.toUpperCase(), fill };
}

const LEFT = \`M r b A w y1 \${CD4}\`;
export const PATHS = [
  path(\`\${LEFT} L x3 t \${'M x3 t rest'.replace(/^M x3 t /, '')} Z\`, true),
  path(\`\${LEFT} \${'ab'.repeat(2).padStart(6, '-')}\`, false),
];

export const SIZES = [1, 2, 3].map(n => n * 2);
export const SIZE_COUNT = SIZES.length;

interface Entry { readonly preset: string; readonly name: string }
const CATEGORIES: readonly { id: string; shapes: readonly Entry[] }[] = [
  { id: 'basic', shapes: [{ preset: 'rect', name: 'Rectangle' }, { preset: 'ellipse', name: 'Oval' }] },
  { id: 'arrows', shapes: [{ preset: 'rightArrow', name: 'Right' }] },
];
// An intersection of object types is one record.
export const ENTRIES: readonly (Entry & { readonly category: string })[] = CATEGORIES.flatMap(category =>
  category.shapes.map(shape => ({ ...shape, category: category.id })));

export function entries(): string {
  return ENTRIES.map(entry => entry.category + '/' + entry.preset + '/' + entry.name).join(',');
}

export function types(): string {
  return TYPES.document + '|' + TYPES.styles + '|' + TYPES.count;
}

export function paths(): string {
  return PATHS.map(p => p.d + ':' + String(p.fill)).join(';') + ' ' + SIZE_COUNT;
}
`;

test('module data built from templates and string methods matches JavaScript', async t => {
  await compareStrings(t, SOURCE, ['types', 'paths', 'entries']);
});
