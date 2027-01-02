// A union of strings (`'up' | 'down'`) is text in the IR. This pass over the finished IR finds the
// parameters, results, locals and record fields that only ever hold the strings of one such union, and
// makes them an enum: a record with one field, its text, and a variant for each string. The writer
// (native/src/emitter/variants.rs) treats it as any union told apart by a string.
//
// Nothing rests on the declared type being right. It only says which strings to try: a place that is
// given anything not known to be one of them stays text, and so does all that is given its value.

import { markSource } from './comments.mjs';
import { variantNames } from './union-enums.mjs';

const TAG = 'text';
// The kinds that may name a record type without reading what the record is made of.
const PLAIN = new Set(['function', 'let', 'recordliteral', 'arrayliteral', 'undefined', 'some', 'static', 'constant', 'arrayconcat',
  'mapliteral', 'dictliteral']);
// The statements whose bodies return from the function around them.
const STATEMENTS = new Set(['if', 'while', 'for', 'forof', 'forofmap', 'labeled', 'try', 'comment']);
// The properties holding names of types and operations, not of variables and functions.
const WORDS = new Set(['kind', 'type', 'op', 'result', 'of', 'key', 'label']);

const textOf = units => String.fromCharCode(...units);

// `choices`: by record field, parameter and function, the union its declared type is: { key, values,
// names }. `reads`: by field read, the field. `nameFor` gives a union the name of its enum.
export function markStringEnums(ir, choices, reads, nameFor, tags) {
  const { records, items, classes, regexes, docs, files, ...tables } = ir;
  const functions = new Map(items.filter(item => item.kind === 'function').map(item => [item.name, item]));
  const slots = new Map();
  const slotOf = (object, choice) => {
    if (choice && !slots.has(object)) slots.set(object, { choice, writes: [], live: true });
    return slots.get(object);
  };
  const named = JSON.stringify(tables);
  for (const record of records) {
    if (named.includes(`"${record.name}"`) || named.includes(`record<${record.name}>`)) continue;
    for (const field of record.fields) {
      if (field.type === 'text' && tags.get(record.name)?.tag !== field.name) slotOf(field, choices.get(field));
    }
  }
  const each = (node, visit, context) => {
    if (Array.isArray(node)) { for (const child of node) each(child, visit, context); return; }
    if (!node || typeof node !== 'object') return;
    const inner = visit(node, context) ?? context;
    for (const child of Object.values(node)) if (child && typeof child === 'object') each(child, visit, inner);
  };
  const roots = [...items, ...classes ?? []];

  // What is used in a way this pass does not follow: records taken apart as a whole, fields read by
  // code that did not say which field it reads, and functions used as values.
  const untracked = new Set(), opaque = new Set(), values = new Set();
  each(roots, node => {
    if (node.kind && !PLAIN.has(node.kind) || node.op) {
      for (const value of Object.values(node)) {
        if (typeof value === 'string') for (const [, name] of value.matchAll(/record<([A-Za-z0-9]+)>/gu)) opaque.add(name);
      }
    }
    if (node.kind === 'field' && !reads.get(node)) untracked.add(node.name);
    for (const [key, value] of Object.entries(node)) {
      if (typeof value !== 'string' || WORDS.has(key) || !functions.has(value)) continue;
      if (!(key === 'name' && (node.kind === 'call' || functions.get(value) === node))) values.add(value);
    }
  });
  for (const record of records) {
    for (const field of record.fields) if (opaque.has(record.name) || untracked.has(field.name)) slots.delete(field);
  }

  // The places of each function: its parameters, its result, and the locals never assigned.
  const scopes = new Map();
  const returns = (node, found) => {
    if (Array.isArray(node)) { node.forEach(child => returns(child, found)); return; }
    if (!node || typeof node !== 'object') return;
    if (node.kind === 'return') { found.push(node); return; }
    if (node.kind && !STATEMENTS.has(node.kind)) return;
    Object.values(node).forEach(child => returns(child, found));
  };
  for (const item of functions.values()) {
    const scope = new Map(), others = new Map(), locals = [];
    scopes.set(item, scope);
    each(item.body, node => {
      for (const [key, value] of Object.entries(node)) {
        if (typeof value !== 'string' || WORDS.has(key) || (node.kind === 'variable' || node.kind === 'move') && key === 'name') continue;
        others.set(value, (others.get(value) ?? 0) + 1);
      }
      if (node.kind === 'let' && node.type === 'text' && !node.mutable && !node.placeholder || node.kind === 'bind') locals.push(node);
    });
    const known = !values.has(item.name) && !named.includes(`"${item.name}"`);
    for (const param of item.params) {
      if (known && param.type === 'text' && !param.default && !param.mutable && !others.has(param.name)) {
        const slot = slotOf(param, choices.get(param));
        if (slot) scope.set(param.name, slot);
      }
    }
    if (known && item.result === 'text') {
      const slot = slotOf(item, choices.get(item));
      const found = [];
      returns(item.body, found);
      for (const node of found) slot?.writes.push({ node, key: 'value', scope });
      if (slot && !found.length) slots.delete(item);
    }
    for (const node of locals) {
      if (others.get(node.name) !== 1 || item.params.some(param => param.name === node.name)) continue;
      const slot = { local: node, scope, live: true };
      slots.set(node, slot);
      scope.set(node.name, slot);
    }
  }
  const scopeAt = (node, scope) => scopes.get(node) ?? scope;
  const byName = new Map(records.map(record => [record.name, record]));
  each(roots, (node, scope) => {
    const inner = scopeAt(node, scope);
    if (node.kind === 'recordliteral') {
      byName.get(/^record<([A-Za-z0-9]+)>$/u.exec(node.type ?? '')?.[1])?.fields
        .forEach((field, index) => slots.get(field)?.writes.push({ node: node.fields, key: index, scope: inner }));
    }
    if (node.kind === 'call' && functions.has(node.name)) {
      functions.get(node.name).params.forEach((param, index) => slots.get(param)?.writes.push({ node: node.args, key: index, scope: inner }));
    }
    return inner;
  }, new Map());

  // The slot a value is read from, where it is one.
  const source = (value, scope) => {
    const slot = value.kind === 'variable' || value.kind === 'move' ? scope.get(value.name)
      : value.kind === 'field' ? slots.get(reads.get(value)?.field)
        : value.kind === 'call' ? functions.has(value.name) && slots.get(functions.get(value.name)) : undefined;
    return slot && slot.live && choiceOf(slot) ? slot : undefined;
  };
  // A local is of the union its value is of.
  const choiceOf = slot => {
    if (!slot.local) return slot.choice;
    if (slot.asked) return undefined;
    slot.asked = true;
    const made = slot.local.value && given(slot.local.value, slot.scope);
    slot.asked = false;
    return made?.choice && fits(made, made.choice) ? made.choice : undefined;
  };
  // What a value can be: strings, and the one union the places it is read from are of.
  const given = (value, scope) => {
    if (!value || typeof value !== 'object') return undefined;
    if (value.kind === 'textliteral') return { strings: [textOf(value.units)] };
    if (value.kind === 'conditional') {
      const yes = given(value.yes, scope), no = given(value.no, scope);
      if (!yes || !no || yes.choice && no.choice && yes.choice.key !== no.choice.key) return undefined;
      return { strings: [...yes.strings, ...no.strings], choice: yes.choice ?? no.choice };
    }
    if (value.kind === 'bind') return given(value.then, scope);
    const slot = source(value, scope);
    return slot && { strings: [], choice: choiceOf(slot) };
  };
  const fits = (made, choice) => Boolean(made) && (!made.choice || made.choice.key === choice.key) && made.strings.every(text => choice.values.includes(text));
  for (let changed = true; changed;) {
    changed = false;
    for (const slot of slots.values()) {
      if (!slot.live || slot.local || slot.writes.every(({ node, key, scope }) => fits(given(node[key], scope), slot.choice))) continue;
      slot.live = false;
      changed = true;
    }
  }

  // The enums of the unions something is left of.
  const made = new Map();
  const enumOf = choice => {
    if (!made.has(choice.key)) {
      const { name, decl } = nameFor(choice);
      const names = variantNames(choice.names ?? choice.values.map(value => value || 'empty'), 'value');
      const record = names && { name, fields: [{ name: TAG, type: 'text' }], variants: { tag: TAG, boolean: false,
        members: choice.values.map((value, index) => ({ name: names[index], value: Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)),
          fields: [TAG], required: [TAG] })) } };
      if (record) markSource(record, decl);
      made.set(choice.key, record);
    }
    return made.get(choice.key);
  };
  for (const slot of slots.values()) if (!slot.local && slot.live && !enumOf(slot.choice)) slot.live = false;
  // (Settled before anything is changed: what a local is rests on the values as they are.)
  const settled = new Map();
  for (const [object, slot] of slots) {
    const choice = slot.live && choiceOf(slot);
    if (choice && enumOf(choice)) settled.set(slot, `record<${enumOf(choice).name}>`);
    slot.object = object;
  }
  if (!settled.size) return;
  const typeAt = (value, scope) => {
    const slot = value.kind === 'variable' || value.kind === 'move' ? scope.get(value.name)
      : value.kind === 'field' ? slots.get(reads.get(value)?.field)
        : value.kind === 'call' && functions.has(value.name) ? slots.get(functions.get(value.name)) : undefined;
    return slot && settled.get(slot);
  };
  const targets = new Map();
  for (const [slot, type] of settled) {
    for (const { node, key } of slot.writes ?? []) {
      if (!targets.has(node)) targets.set(node, new Map());
      targets.get(node).set(key, type);
    }
    if (slot.local) targets.set(slot.local, new Map([['value', type]]));
  }
  const converted = (value, type, scope) => {
    if (value.kind === 'textliteral') return { kind: 'recordliteral', type, fields: [value] };
    if (value.kind === 'conditional') {
      value.test = rewritten(value.test, scope);
      value.yes = converted(value.yes, type, scope);
      value.no = converted(value.no, type, scope);
      if (value.type === 'text') value.type = type;
      return value;
    }
    if (value.kind === 'bind') {
      const { then } = value;
      delete value.then;
      inside(value, scope);
      value.then = converted(then, type, scope);
      return value;
    }
    inside(value, scope);
    return value;
  };
  const rewritten = (value, scope) => {
    if (!value || typeof value !== 'object') return value;
    const type = !Array.isArray(value) && typeAt(value, scope);
    inside(value, scope);
    return type ? { kind: 'field', input: value, name: TAG } : value;
  };
  const inside = (node, scope) => {
    const inner = scopeAt(node, scope), at = targets.get(node);
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (!child || typeof child !== 'object') continue;
      const type = at?.get(Array.isArray(node) ? Number(key) : key);
      node[key] = type ? converted(child, type, inner) : rewritten(child, inner);
    }
  };
  roots.forEach(root => inside(root, new Map()));
  for (const [slot, type] of settled) {
    if (slot.object.kind === 'function') slot.object.result = type;
    else if (slot.object.kind !== 'bind') slot.object.type = type;
  }
  const used = new Set(settled.values());
  ir.records.push(...[...made.values()].filter(record => record && used.has(`record<${record.name}>`)));
}
