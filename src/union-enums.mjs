// A union of object types told apart by a string (`{ kind: 'circle'; r } | { kind: 'rect'; w; h }`) is
// one record in the IR: the fields every member has, and the others optional. Rust writes such a type
// as an enum. This pass over the finished IR finds the records whose every use an enum can serve, and
// gives them their `variants`; the writer (native/src/emitter/variants.rs) does the rest.

import { FIELDS, markSource } from './comments.mjs';

const TYPE = /record<([A-Za-z0-9]+)>/gu;

// The places a type may stand in without reading what the record is made of.
const PLAIN = new Set(['function', 'let', 'recordliteral', 'arrayliteral', 'undefined', 'some', 'static', 'constant', 'arrayconcat',
  'mapliteral', 'dictliteral']);

// `circle` is Circle, `fill-rect` FillRect and `ADD_TODO` AddTodo.
const pascal = text => {
  const words = text.split(/[^A-Za-z0-9]+/u).filter(Boolean);
  const shouted = !/[a-z]/u.test(text) && (words.length > 1 || text.length > 3);
  return words.map(word => word[0].toUpperCase() + (shouted ? word.slice(1).toLowerCase() : word.slice(1))).join('');
};

// The variants' names: of the strings telling them apart. `tag` goes before one that is no Rust name by
// itself (`2d` of a `mode` is Mode2d), and a number after one another string has made already.
export function variantNames(values, tag = 'kind') {
  const names = [];
  for (const value of values) {
    // (A string with letters Rust names are not made of here keeps the union a struct.)
    if (/[^\x00-\x7f]/u.test(value)) return undefined;
    // (`UTC` is Utc, as Rust writes an acronym.)
    const written = pascal(value), name = /^[A-Z]{3,}$/u.test(written) ? written[0] + written.slice(1).toLowerCase() : written;
    const base = /^[A-Z]/u.test(name) && name !== 'Self' ? name : pascal(tag) + name;
    if (!/^[A-Z][A-Za-z0-9]*$/u.test(base)) return undefined;
    let unique = base;
    for (let n = 2; names.includes(unique); n++) unique = base + n;
    names.push(unique);
  }
  return names;
}

// The comments of a member of a union and of its fields, for its variant: of the type declared for it
// (`declared`, where it has one), and of each property's declaration.
export function memberSources(declared, properties) {
  const own = {};
  markSource(own, declared);
  own[FIELDS] = properties.map(({ name, decl }) => {
    const field = { name };
    markSource(field, decl);
    return field;
  });
  return own;
}

// Those of a boolean: `ok` tells Ok from Err, `done` Done from NotDone.
function booleanNames(values, tag) {
  const name = pascal(tag);
  if (!/^[A-Z][A-Za-z0-9]*$/u.test(name) || name === 'Self') return undefined;
  return values.map(value => value === 'true' ? name : name === 'Ok' ? 'Err' : 'Not' + name);
}

const unitsOf = text => [...Array(text.length).keys()].map(index => text.charCodeAt(index));
const recordOf = type => /^record<([A-Za-z0-9]+)>$/u.exec(type ?? '')?.[1];

// Gives the records of `ir` that can be enums their variants. `tags`: by record name, its tag and the
// members ({ value, fields }) the front end made it of. `reads`: by field read, the field it is of, and
// the string (`text`) its checked type says it is.
export function markEnums(ir, tags, reads) {
  const records = new Map(ir.records.map(record => [record.name, record]));
  const possible = new Map();
  for (const [name, { tag, boolean, members }] of tags) {
    const values = members.map(member => member.value);
    const record = records.get(name), names = boolean ? booleanNames(values, tag) : variantNames(values, tag);
    if (!record || !names || record.fields.find(field => field.name === tag)?.type !== (boolean ? 'bool' : 'text')) continue;
    // (What holds objects, functions or promises is traced and copied field by field.)
    if (record.fields.some(field => /class<|func|promise|fn[(<]/u.test(field.type))) continue;
    // (A field the record was given later belongs to no member.)
    if (record.fields.some(field => !members.some(member => member.fields.includes(field.name)))) continue;
    possible.set(name, { tag, boolean: Boolean(boolean), members: members.map((member, index) => ({ name: names[index], value: unitsOf(member.value),
      fields: member.fields, required: member.required, ...member.sources })) });
  }
  if (!possible.size) return;
  const { records: declared, items, classes, regexes, docs, files, ...tables } = ir;
  // What writes, shows or copies a record field by field reads a struct.
  const named = JSON.stringify(tables);
  const inTables = name => named.includes(`"${name}"`) || named.includes(`record<${name}>`);
  for (const name of possible.keys()) if (inTables(name)) possible.delete(name);
  const drop = text => { for (const [, name] of text.matchAll(TYPE)) possible.delete(name); };
  // The literals of every record, and what each `bind` of a copy holds (its names are unique).
  const literals = new Map(), bound = new Map();
  const visit = node => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    if (node.kind && !PLAIN.has(node.kind) || node.op) {
      for (const value of Object.values(node)) if (typeof value === 'string') drop(value);
    }
    if (node.kind === 'recordliteral') {
      const name = recordOf(node.type);
      if (!literals.has(name)) literals.set(name, []);
      literals.get(name).push(node);
    }
    if (node.kind === 'bind') bound.set(node.name, node);
    Object.values(node).forEach(visit);
  };
  visit(items);
  visit(classes ?? []);
  if (!possible.size) return;
  const recordWith = new Map(ir.records.flatMap(record => record.fields.map(field => [field, record.name])));
  // The string a tag is known to be, where the value says so.
  const textOf = value => {
    if (value?.kind === 'move' && bound.has(value.name)) return textOf(bound.get(value.name).value);
    if (value?.kind === 'textliteral') return String(value.units);
    if (value?.kind === 'literal' && value.type === 'bool') return String(unitsOf(value.value));
    const read = value?.kind === 'field' && value.input.kind === 'variable' && reads.get(value);
    if (!read) return undefined;
    const from = recordWith.get(read.field);
    if (possible.has(from)) return read.text === undefined ? undefined : String(unitsOf(read.text));
    // (A record of its own, every object of which is made with the one string.)
    if (!from || inTables(from)) return undefined;
    const index = records.get(from).fields.indexOf(read.field);
    const made = new Set((literals.get(from) ?? []).map(literal => ['textliteral', 'literal'].includes(literal.fields[index].kind) ? textOf(literal.fields[index]) : undefined));
    return made.size === 1 ? [...made][0] : undefined;
  };
  const changes = [];
  for (const name of [...possible.keys()]) {
    const { tag, boolean, members } = possible.get(name), { fields } = records.get(name);
    const at = fields.findIndex(field => field.name === tag);
    for (const literal of literals.get(name) ?? []) {
      const text = textOf(literal.fields[at]);
      const member = members.find(member => String(member.value) === text);
      // A field of another member is missing, or copied from the object the tag is (which lacks it).
      const plain = value => value.kind === 'undefined' || value.kind === 'field' && value.input.kind === 'variable'
        || value.kind === 'move' && bound.get(value.name)?.value.kind === 'field' && bound.get(value.name).value.input.kind === 'variable';
      if (!member || fields.some((field, index) => !member.fields.includes(field.name) && !plain(literal.fields[index]))) {
        possible.delete(name);
        break;
      }
      changes.push({ name, literal, at, member, fields, boolean });
    }
  }
  const unused = new Set();
  // A field of a record, which never changes, is read where the copy of it goes.
  const assigned = new Set();
  const assignments = node => {
    if (Array.isArray(node)) { node.forEach(assignments); return; }
    if (!node || typeof node !== 'object') return;
    if (node.kind !== 'let' && node.kind !== 'move' && node.kind !== 'variable' && typeof node.name === 'string' && /assign|update|set|push/iu.test(node.kind ?? '')) assigned.add(node.name);
    Object.values(node).forEach(assignments);
  };
  assignments(items);
  assignments(classes ?? []);
  for (const { name, literal, at, member, fields, boolean } of changes) {
    if (!possible.has(name)) continue;
    fields.forEach((field, index) => {
      const value = literal.fields[index];
      if (index !== at && member.fields.includes(field.name)) {
        const held = value.kind === 'move' && bound.get(value.name)?.value;
        if (held?.kind === 'field' && held.input.kind === 'variable' && possible.has(recordWith.get(reads.get(held)?.field)) && !assigned.has(held.input.name)) {
          unused.add(value.name);
          literal.fields[index] = held;
        } else if (held?.kind === 'some' && member.required.includes(field.name)) {
          // (Kept bare, as its variant holds it.)
          bound.get(value.name).value = held.value;
          literal.fields[index] = { kind: 'some', value };
        }
        return;
      }
      if (value.kind === 'move') unused.add(value.name);
      literal.fields[index] = index === at ? boolean ? { kind: 'literal', type: 'bool', value: String.fromCharCode(...member.value) } : { kind: 'textliteral', units: member.value } : { kind: 'undefined', type: field.type };
    });
  }
  const without = node => {
    if (Array.isArray(node)) { node.forEach(without); return; }
    if (!node || typeof node !== 'object') return;
    while (node.kind === 'bind' && unused.has(node.name) && !node.effects?.length) {
      const { then } = node;
      for (const key of Object.keys(node)) delete node[key];
      Object.assign(node, then);
    }
    Object.values(node).forEach(without);
  };
  if (unused.size) { without(items); without(classes ?? []); }
  for (const [name, variants] of possible) records.get(name).variants = variants;
}
