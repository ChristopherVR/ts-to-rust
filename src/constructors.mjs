// The body of a constructor as a person would write it. It is built with a local for every field,
// filled as the TypeScript assigns them (see `emitConstructorBody`); a field that is given its
// value once needs no local that waits for it, nor one at all where the object is made at once.

import { joinSource, sameSource } from './comments.mjs';

const PURE = new Set(['literal', 'textliteral', 'undefined', 'variable']);

/** How often `name` occurs in `ir`. */
function mentions(ir, name) {
  if (ir === name) return 1;
  if (!ir || typeof ir !== 'object') return 0;
  let count = 0;
  for (const part of Object.values(ir)) count += mentions(part, name);
  return count;
}

/** The values `ir` holds, each replaced where `swap` gives another. */
function replaced(ir, swap) {
  if (!ir || typeof ir !== 'object') return ir;
  const other = swap(ir);
  if (other) return other;
  for (const key of Object.keys(ir)) ir[key] = replaced(ir[key], swap);
  return ir;
}

/** Whether `ir` is written out in the program. */
const isConstant = ir => ['literal', 'textliteral', 'undefined'].includes(ir.kind) || ir.kind === 'some' && isConstant(ir.value);

/** Types whose values nothing changes in place. */
const isPlain = type => /^(?:f64|bool|text|class<[^<>]*>)$/u.test(type);

/** Whether `name` only ever occurs in `ir` as a variable that is read. */
function onlyRead(ir, name) {
  let count = 0;
  replaced(ir, part => {
    if (part.kind === 'variable' && part.name === name) count++;
  });
  return count === mentions(ir, name);
}

const isStore = (statement, name) => statement.kind === 'assign' && statement.op === '=' && statement.name === name
  && !mentions(statement.value, name);

// Values a local of any type may start as: nothing else holds them.
const FRESH = new Set(['arrayliteral', 'dictliteral', 'mapliteral', 'setfrom', 'copy', 'arraycallback', 'arrayslice', 'objnew', 'recordliteral']);

/** Declares `name` where it is first given a value that is read. */
function declareLate(body, name) {
  let at = body.findIndex(statement => ['let', 'declare'].includes(statement.kind) && statement.name === name);
  if (at < 0) return;
  const { type } = body[at];
  for (;;) {
    const current = body[at];
    if (current.kind !== 'declare' && !PURE.has(current.value.kind)) return;
    const next = body.findIndex((statement, index) => index > at && mentions(statement, name));
    if (next < 0 || !isStore(body[next], name)) return;
    body[next] = sameSource({ kind: 'let', name, type, mutable: true, value: body[next].value }, body[next]);
    joinSource(body[next], current);
    body.splice(at, 1);
    at = next - 1;
  }
}

/**
 * Shortens `body`, whose locals for fields are `fields`. `params` are the names of parameters
 * that nothing assigns.
 */
export function shortenConstructor(body, fields, params) {
  for (const name of fields) declareLate(body, name);
  // What `super(...)` gave a base's parameter is the parameter it came from.
  for (let index = 0; index < body.length; index++) {
    const { kind, name, mutable, value } = body[index];
    if (kind !== 'let' || mutable || fields.has(name) || name === 'this') continue;
    if (value.kind !== 'literal' && !(value.kind === 'variable' && params.has(value.name) && value.name !== name)) continue;
    if (!onlyRead(body.filter((_, other) => other !== index), name)) continue;
    joinSource(body[index + 1], body[index]);
    body.splice(index--, 1);
    replaced(body, ir => ir.kind === 'variable' && ir.name === name ? { ...value } : undefined);
  }
  const madeBy = () => body.findIndex(statement => statement.kind === 'let' && statement.name === 'this' && statement.value.kind === 'objnew');
  const made = madeBy();
  if (made < 0) return;
  const object = body[made].value;
  const place = name => object.fields.findIndex(field => field.kind === 'move' && field.name === name);
  for (let index = made - 1; index >= 0; index--) {
    const { kind, name, type, value } = body[index];
    if (kind !== 'let' || !fields.has(name) || place(name) < 0 || mentions(body, name) !== 2) continue;
    const given = value.kind === 'variable' && params.has(value.name) && isPlain(type) && onlyRead(body, value.name);
    if (!given && !isConstant(value)) continue;
    object.fields[place(name)] = value;
    joinSource(body[madeBy()], body[index]);
    body.splice(index, 1);
  }
  // Other values are worked out in the order the fields have.
  for (let index = madeBy() - 1, before = Infinity; index >= 0; index--) {
    const { kind, name, value } = body[index];
    const at = kind === 'let' && fields.has(name) ? place(name) : -1;
    if (at < 0 || mentions(body, name) !== 2 || at > before) break;
    // (A field before it takes its local, which the value may read.)
    if (object.fields.slice(0, at).some(field => field.kind === 'move' && mentions(value, field.name))) break;
    object.fields[at] = value;
    joinSource(body[index + 1], body[index]);
    body.splice(index, 1);
    before = at;
  }
  for (const statement of body) {
    if (statement.kind === 'let' && fields.has(statement.name) && mentions(body, statement.name) === 2 && place(statement.name) >= 0) {
      statement.mutable = false;
    }
  }
  // A list something else may hold is copied into its local by an assignment, not as its first value.
  for (let index = 0; index < body.length; index++) {
    const statement = body[index];
    const { kind, name, type, value } = statement;
    if (kind !== 'let' || !fields.has(name) || isPlain(type) || isConstant(value) || FRESH.has(value.kind)) continue;
    body.splice(index++, 1, { kind: 'declare', name, type }, sameSource({ kind: 'assign', name, op: '=', value }, statement));
  }
  const last = body.at(-1);
  if (body.at(-2)?.value === object && last.kind === 'return' && last.value.kind === 'variable' && last.value.name === 'this') {
    joinSource(last, body.at(-2));
    last.value = object;
    body.splice(-2, 1);
  }
}
