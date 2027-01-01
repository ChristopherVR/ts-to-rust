import { test } from 'node:test';
import { compareStrings } from './support/compare.mjs';

// The writer lays out, shortens and renames the code it makes: what a program says in its strings stays as it is.
test('text that looks like the code around it is kept as it is', async t => {
  await compareStrings(t, String.raw`
const WORDS = ['self::__tsr_error::Error', '::std::vec::Vec<::core::primitive::u16>', '3_f64', '__tsr_m3_total', '__tsr_item_3', 'item_3',
  '//@ a.ts', '// not a comment', '/* nor this */', '/// or this', '#[allow(dead_code)]', '#![allow(unused)]', 'fn total() {', '}', '{{', '");', "'", '\\', '\\"',
  'mod __tsr_error {', '😀 - 😀', 'é == é && 1 < 2', '𝒳😀\u{1F468}\u200D\u{1F469}', '\0', '\x007', '\x00\x008', '\u2028\u2029', '\uD83D', '\uDE00x', '\t\r\n  two\n\n\nlines\n', '\x7F\x80', 'js!("x")', 'r#"x"#', ''];
interface Item { name: string; count: number; }
function total(items: readonly Item[]): number {
  let sum = 0;
  for (const item of items) sum += item.count;
  return sum;
}
export function kept(): string {
  const items: Item[] = WORDS.map((name, count) => ({ name, count }));
  const emoji = '😀' + items.length + '😀 - 😀' + (items.length - items.length) + 'é';
  const codes = WORDS.map(word => Array.from({ length: word.length }, (_, i) => word.charCodeAt(i).toString(16)).join('.'));
  return [codes.join(' '), emoji, total(items), items.filter(item => item.name === '😀 - 😀' || item.name === '}').length,
    '{ let value = 1.0; }'.length, 'return Err(self::__tsr_error::Error::new(1_f64));'.split('::').length].join('|');
}
export function thrown(): string {
  try {
    if (WORDS.length > 3) throw new RangeError('😀 } self::__tsr_x { ' + WORDS[4]);
    return 'none';
  } catch (error) {
    return (error as Error).message;
  }
}
`, ['kept', 'thrown']);
});
