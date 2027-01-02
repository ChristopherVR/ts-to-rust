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

// A string, or one that may be `undefined`.
const isText = type => type === 'text' || type === 'optionaltext';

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
      if (isText(field.type) && tags.get(record.name)?.tag !== field.name) slotOf(field, choices.get(field));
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

  // The places of each function: its parameters, its result and its locals.
  const scopes = new Map();
  const returns = (node, found) => {
    if (Array.isArray(node)) { node.forEach(child => returns(child, found)); return; }
    if (!node || typeof node !== 'object') return;
    if (node.kind === 'return') { found.push(node); return; }
    if (node.kind && !STATEMENTS.has(node.kind)) return;
    Object.values(node).forEach(child => returns(child, found));
  };
  for (const item of functions.values()) {
    const scope = new Map(), others = new Map(), locals = [], assigned = new Map();
    scopes.set(item, scope);
    each(item.body, node => {
      for (const [key, value] of Object.entries(node)) {
        if (typeof value !== 'string' || WORDS.has(key) || ['variable', 'move', 'field', 'call'].includes(node.kind) && key === 'name') continue;
        if (node.kind === 'assign' && node.op === '=' && key === 'name') assigned.set(value, [...assigned.get(value) ?? [], node]);
        else others.set(value, (others.get(value) ?? 0) + 1);
      }
      if ((node.kind === 'let' || node.kind === 'declare') && isText(node.type) && !node.placeholder || node.kind === 'bind' || node.kind === 'optionalchain') locals.push(node);
    });
    const known = !values.has(item.name) && !named.includes(`"${item.name}"`);
    for (const param of item.params) {
      if (known && isText(param.type) && !param.mutable && !others.has(param.name) && !assigned.has(param.name)) {
        const slot = slotOf(param, choices.get(param));
        if (slot) scope.set(param.name, slot);
        if (param.default) slot?.writes.push({ node: param, key: 'default', scope });
      }
    }
    if (known && isText(item.result)) {
      const slot = slotOf(item, choices.get(item));
      const found = [];
      returns(item.body, found);
      for (const node of found) slot?.writes.push({ node, key: 'value', scope });
      if (slot && !found.length) slots.delete(item);
    }
    for (const node of locals) {
      if (others.get(node.name) !== 1 || item.params.some(param => param.name === node.name)) continue;
      const slot = { local: node, live: true, writes: (assigned.get(node.name) ?? []).map(node => ({ node, key: 'value', scope })) };
      if (node.kind !== 'declare') slot.writes.push({ node, key: node.kind === 'optionalchain' ? 'input' : 'value', scope });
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

  const slotAt = (value, scope) => value.kind === 'variable' || value.kind === 'move' ? scope.get(value.name)
    : value.kind === 'field' ? slots.get(reads.get(value)?.field)
      : value.kind === 'call' && functions.has(value.name) ? slots.get(functions.get(value.name)) : undefined;
  // What a value can be: strings, and the one union the places it is read from are of. `open` are the
  // locals it is read from that were only given strings: they are of the union they are used as.
  const merged = (...parts) => {
    if (parts.some(part => !part)) return undefined;
    const known = [...new Set(parts.map(part => part.choice).filter(Boolean))];
    return known.length > 1 ? undefined : { strings: [...new Set(parts.flatMap(part => part.strings))], choice: known[0],
      open: [...new Set(parts.flatMap(part => part.open))] };
  };
  const nothing = { strings: [], open: [] };
  const given = (value, scope) => {
    if (!value || typeof value !== 'object') return undefined;
    switch (value.kind) {
      case 'textliteral': return { strings: [textOf(value.units)], open: [] };
      case 'undefined': return isText(value.type) ? nothing : undefined;
      case 'some': case 'unwrap': return given(value.value, scope);
      case 'conditional': return merged(given(value.yes, scope), given(value.no, scope));
      case 'bytefallback': return merged(given(value.left, scope), given(value.right, scope));
      case 'bind': return given(value.then, scope);
      default: {
        const slot = slotAt(value, scope);
        return slot?.live ? heldBy(slot) : undefined;
      }
    }
  };
  // (A local given its own value again is what its other values are. What was found in such a circle
  // is not kept: it is only part of the answer.)
  const found = new Map(), asked = [];
  let circle = Infinity;
  const heldBy = slot => {
    if (!slot.local) return { strings: [], choice: slot.choice, open: [] };
    if (slot.adopted) return { strings: [], choice: slot.adopted, open: [] };
    if (found.has(slot)) return found.get(slot);
    const at = asked.indexOf(slot);
    if (at >= 0) {
      circle = Math.min(circle, at);
      return nothing;
    }
    asked.push(slot);
    let held = merged(...slot.writes.map(({ node, key, scope }) => given(node[key], scope)));
    asked.pop();
    if (held?.choice && !held.strings.every(text => held.choice.values.includes(text))) held = undefined;
    if (held) held = held.choice ? { strings: [], choice: held.choice, open: held.open } : { ...held, open: [...held.open, slot] };
    if (circle >= asked.length) {
      circle = Infinity;
      found.set(slot, held);
    }
    return held;
  };
  const choiceOf = slot => slot.local ? heldBy(slot)?.choice : slot.choice;
  // Whether a value is always one of the union's strings. The locals it is read from are then of it.
  const fits = (made, choice) => {
    if (!made || made.choice && made.choice !== choice || !made.strings.every(text => choice.values.includes(text))) return false;
    for (const slot of made.open) {
      if (slot.adopted) continue;
      slot.adopted = choice;
      found.clear();
    }
    return true;
  };
  const all = [...slots.values()], locals = all.filter(slot => slot.local);
  for (let changed = true; changed;) {
    changed = false;
    for (const slot of locals) slot.adopted = undefined;
    found.clear();
    for (const slot of all) {
      if (!slot.live || slot.local || slot.writes.every(({ node, key, scope }) => fits(given(node[key], scope), slot.choice))) continue;
      slot.live = false;
      changed = true;
    }
    // (A local whose own values were only strings until another was found to be of a union.)
    for (const slot of changed ? [] : locals) {
      const choice = choiceOf(slot);
      if (choice && !slot.writes.every(({ node, key, scope }) => fits(given(node[key], scope), choice))) {
        slot.live = false;
        changed = true;
      }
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
    if (choice && enumOf(choice)) settled.set(slot, { type: `record<${enumOf(choice).name}>`, choice });
    slot.object = object;
  }
  if (!settled.size) return;
  // The union of a value that is read as it is, from one of its places or a choice between them.
  const settledAt = (value, scope) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    if (value.kind === 'unwrap') return settledAt(value.value, scope);
    if (value.kind === 'bytefallback') {
      const union = settledAt(value.left, scope), right = union && given(value.right, scope);
      return right && (!right.choice || right.choice === union.choice) && !right.open.some(slot => !settled.has(slot))
        && right.strings.every(text => union.choice.values.includes(text)) ? union : undefined;
    }
    const slot = slotAt(value, scope);
    return slot && settled.get(slot);
  };
  const mayMiss = (value, scope) => {
    if (value.kind === 'unwrap') return false;
    if (value.kind === 'bytefallback') return mayMiss(value.right, scope);
    if (value.kind === 'undefined' || value.kind === 'some') return true;
    const object = slotAt(value, scope)?.object;
    return (object?.kind === 'function' ? object.result : object?.kind === 'bind' ? undefined : object?.type) === 'optionaltext'
      || object?.kind === 'bind' && mayMiss(object.value, scope);
  };
  const targets = new Map();
  for (const [slot, { type }] of settled) {
    for (const { node, key } of slot.writes) {
      if (!targets.has(node)) targets.set(node, new Map());
      targets.get(node).set(key, type);
    }
  }
  const converted = (value, type, scope) => {
    if (value.kind === 'textliteral') return { kind: 'recordliteral', type, fields: [value] };
    if (value.kind === 'undefined') return { ...value, type: `optional<${type}>` };
    if (value.kind === 'some' || value.kind === 'unwrap') {
      value.value = converted(value.value, type, scope);
      return value;
    }
    if (value.kind === 'bytefallback') {
      value.left = converted(value.left, type, scope);
      value.right = converted(value.right, type, scope);
      return value;
    }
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
  let chains = 0;
  const rewritten = (value, scope) => {
    if (!value || typeof value !== 'object') return value;
    if (value.kind === 'isundefined' || value.kind === 'truthy' || value.kind === 'bytecompare') {
      const held = value.kind === 'bytecompare' ? value.left : value.value, union = settledAt(held, scope);
      if (union && mayMiss(held, scope)) {
        // `m.dir === undefined`, `m.dir` as a test where no string is empty, and `m.dir === 'up'`.
        if (value.kind === 'isundefined') return { ...value, value: converted(held, union.type, scope) };
        if (value.kind === 'truthy' && !union.choice.values.includes('')) return { kind: 'isundefined', value: converted(held, union.type, scope), negate: true };
        if (value.kind === 'bytecompare' && value.right.kind === 'textliteral' && union.choice.values.includes(textOf(value.right.units))) {
          return { ...value, left: converted(held, union.type, scope) };
        }
      }
    }
    const union = settledAt(value, scope);
    if (!union) {
      inside(value, scope);
      // (`!m.dir` of one no string of which is empty.)
      const tested = value.kind === 'unary' && value.op === '!' && value.value;
      return tested && tested.kind === 'isundefined' ? { ...tested, negate: !tested.negate } : value;
    }
    const missing = mayMiss(value, scope), input = converted(value, union.type, scope);
    if (!missing) return { kind: 'field', input, name: TAG };
    const name = '__tsr_choice' + chains++;
    return { kind: 'optionalchain', input, name, then: { kind: 'field', input: { kind: 'variable', name }, name: TAG } };
  };
  const inside = (node, scope) => {
    const inner = scopeAt(node, scope), at = targets.get(node);
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (!child || typeof child !== 'object') continue;
      const type = at?.get(Array.isArray(node) ? Number(key) : key);
      // A function called for what it does: nothing reads its result.
      if (node.kind === 'expr' && child.kind === 'call') {
        inside(child, inner);
        continue;
      }
      node[key] = type ? converted(child, type, inner) : rewritten(child, inner);
    }
  };
  roots.forEach(root => inside(root, new Map()));
  for (const [{ object }, { type }] of settled) {
    const key = object.kind === 'function' ? 'result' : 'type';
    if (object.kind !== 'bind' && object.kind !== 'optionalchain') object[key] = object[key] === 'optionaltext' ? `optional<${type}>` : type;
  }
  const used = new Set([...settled.values()].map(union => union.type));
  ir.records.push(...[...made.values()].filter(record => record && used.has(`record<${record.name}>`)));
}
