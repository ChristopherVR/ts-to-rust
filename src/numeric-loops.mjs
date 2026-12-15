// Internal numeric helpers and scratch space. Run after linking, when all references
// (including ones from other modules and closures) have been resolved.

function walk(value, visit) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const part of value) walk(part, visit);
    return;
  }
  if (visit(value) !== false) {
    for (const part of Object.values(value)) walk(part, visit);
  }
}

const bitwise = new Set(['&', '|', '^', '<<', '>>', '>>>']);

// A small, closed expression in scalar parameters. Inlining it preserves the
// caller's known integer ranges across what would otherwise be an f64 boundary.
function bitHelper(item) {
  if (item.kind !== 'function' || item.exported || item.result !== 'f64'
      || !item.params.length || item.params.some(p => p.type !== 'f64' || p.mutable || p.default)
      || item.body.length !== 1 || item.body[0].kind !== 'return') return false;
  const value = item.body[0].value;
  if (value?.kind !== 'binary' || !bitwise.has(value.op)) return false;
  const params = new Set(item.params.map(p => p.name));
  const used = new Set();
  let budget = 20;
  function pure(expr) {
    if (--budget < 0) return false;
    if (expr.kind === 'variable' && params.has(expr.name)) {
      used.add(expr.name);
      return true;
    }
    if (expr.kind === 'literal') return expr.type === 'f64';
    if (expr.kind === 'unary' && expr.op === '~') return pure(expr.value);
    return expr.kind === 'binary' && (bitwise.has(expr.op) || expr.op === '+' || expr.op === '-')
      && pure(expr.left) && pure(expr.right);
  }
  return pure(value) && used.size === params.size;
}

// Arguments may be used more than once. Only substitute small expressions with
// no side effects, no calls and no shared loads. An asserted indexed read may
// fail, so allow at most one nontrivial argument and require all parameters used.
function simpleArgs(args) {
  let budget = 32;
  function simple(arg) {
    if (--budget < 0) return false;
    if (arg.kind === 'literal' || arg.kind === 'variable') return true;
    if (arg.kind === 'binary' && (bitwise.has(arg.op) || arg.op === '+' || arg.op === '-')) {
      return simple(arg.left) && simple(arg.right);
    }
    if (arg.kind === 'unwrap') {
      const read = arg.value;
      return (read.kind === 'typedat' || read.kind === 'byteat')
        && read.input.kind === 'variable' && simple(read.index);
    }
    return false;
  }
  const complex = args.filter(arg => arg.kind !== 'literal' && arg.kind !== 'variable');
  return complex.length === 0 || (complex.length === 1 && simple(complex[0]));
}

function inline(call, helper) {
  const args = new Map(helper.params.map((p, i) => [p.name, call.args[i]]));
  function copy(expr) {
    if (expr.kind === 'variable') {
      const arg = args.get(expr.name);
      return arg.kind === 'binary' ? { kind: 'group', value: arg } : arg;
    }
    if (expr.kind === 'binary') return { ...expr, left: copy(expr.left), right: copy(expr.right) };
    if (expr.kind === 'unary') return { ...expr, value: copy(expr.value) };
    return expr;
  }
  // Calls can occur inside other expressions. Keep their grouping.
  const value = copy(helper.body[0].value);
  delete call.name;
  delete call.args;
  Object.assign(call, { kind: 'group', value });
}

function integer(expr) {
  if (expr?.kind === 'literal' && expr.type === 'f64' && Number.isSafeInteger(+expr.value)) return +expr.value;
}

// Evaluate only the subscript, never an element or a user computation.
function subscript(expr, counter, i) {
  if (expr.kind === 'variable' && expr.name === counter) return i;
  if (expr.kind !== 'binary') return integer(expr);
  const a = subscript(expr.left, counter, i);
  const b = subscript(expr.right, counter, i);
  const value = expr.op === '+' ? a + b : expr.op === '-' ? a - b : expr.op === '*' ? a * b : NaN;
  if (Number.isSafeInteger(value)) return value;
}

function load(expr, name) {
  return expr?.kind === 'load' && expr.target.kind === 'static' && expr.target.name === name;
}

function store(stmt, name) {
  const op = stmt.kind === 'expr' && stmt.value;
  return op?.kind === 'mutate' && op.target.kind === 'static' && op.target.name === name
    && op.op === 'typedset' && op.args.length === 2;
}

// Check each read against preceding writes in a bounded, straight-line prefix of
// counted loops. This includes the reads on the RHS of the write itself.
function initialized(body, name, length) {
  const written = new Set();
  let budget = 4096;
  for (const loop of body) {
    if (loop.kind !== 'for' || loop.init.length !== 1 || loop.update.length !== 1) return false;
    const [init] = loop.init;
    const [update] = loop.update;
    const { test } = loop;
    const counter = init.name;
    if (init.kind !== 'let' || test?.kind !== 'binary' || test.op !== '<'
        || test.left.kind !== 'variable' || test.left.name !== counter
        || update.kind !== 'assign' || update.name !== counter || update.op !== '+='
        || integer(update.value) !== 1) return false;
    const start = integer(init.value);
    const end = integer(test.right);
    if (start === undefined || end === undefined || end <= start || end - start > budget) return false;
    const accesses = [];
    for (const stmt of loop.body) {
      const write = store(stmt, name);
      if (!write && !(['let', 'assign'].includes(stmt.kind) && stmt.name !== counter)) return false;
      walk(stmt, expr => {
        if (expr.kind === 'typedat' && load(expr.input, name)) accesses.push({ index: expr.index });
      });
      if (write) accesses.push({ index: stmt.value.args[0], write });
    }
    for (let i = start; i < end; i++) {
      for (const access of accesses) {
        if (--budget < 0) return false;
        const index = subscript(access.index, counter, i);
        if (!(index >= 0 && index < length)) return false;
        if (access.write) written.add(index);
        else if (!written.has(index)) return false;
      }
    }
    if (written.size === length) return true;
  }
  return false;
}

// Reject aliases, escaping references, control transfers and calls that could
// re-enter the owner while the buffer is live. Arbitrary code after its last
// use is harmless because the next invocation initializes it from scratch.
const localKinds = new Set(['for', 'if', 'let', 'declare', 'assign', 'literal', 'variable',
  'group', 'binary', 'unary', 'math', 'mathcall', 'unwrap', 'typedat', 'byteat', 'dataviewread',
  'typedset', 'expr', 'return', 'textop', 'textliteral', 'textconcat', 'textlength']);

function localize(item, owner, helpers) {
  const { name, type, value } = item;
  const length = integer(value.length);
  let last = -1;
  const reads = [];
  const writes = [];
  for (const [i, stmt] of owner.body.entries()) {
    walk(stmt, expr => {
      if (expr.kind === 'static' && expr.name === name) last = i;
    });
  }
  const prefix = owner.body.slice(0, last + 1);
  let safe = true;
  function check(expr) {
    if (expr.kind === 'typedat' && load(expr.input, name)) {
      reads.push(expr);
      walk(expr.index, check);
      return false;
    }
    if (store(expr, name)) {
      writes.push(expr);
      walk(expr.value.args, check);
      return false;
    }
    if (expr.kind === 'call' && helpers.has(expr.name)) return;
    if (!localKinds.has(expr.kind)) safe = false;
  }
  walk(prefix, check);
  if (!safe || !writes.length || !initialized(prefix, name, length)) return false;
  for (const read of reads) read.input = { kind: 'variable', name };
  for (const stmt of writes) {
    const [index, value] = stmt.value.args;
    Object.assign(stmt, { kind: 'typedset', name, op: '=', index, value });
  }
  owner.body.unshift({ kind: 'let', name, type, mutable: true, value });
  return true;
}

// A local writer such as (i, hi, lo) => { ...; words[i] = ... } often
// receives constant offsets and bounded integer values. Keep those facts
// when all uses are consecutive direct calls with scalar arguments. The
// only possible mutations are typed stores, so re-reading an argument
// cannot observe a change to the scalar or cause an extra call.
function inlineWriters(owner) {
  const { body } = owner;
  let names;
  let serial = 0;
  for (let i = 0; i < body.length; i++) {
    const decl = body[i];
    if (decl.kind !== 'let' || decl.value.kind !== 'closure'
        || !/^fn<void(?:;f64)+>$/u.test(decl.type)) continue;
    const writer = decl.value;
    if (writer.params.some(p => p.default) || !writer.body.some(s => s.kind === 'typedset')
        || !writer.body.every(s => (s.kind === 'typedset' && s.op === '=')
          || (s.kind === 'let' && !s.mutable && s.type === 'f64'))) continue;
    const calls = [];
    const allowed = new Set([decl]);
    for (const stmt of body.slice(i + 1)) {
      const op = stmt.kind === 'expr' && stmt.value;
      if (op?.kind !== 'invoke' || op.callee.kind !== 'variable' || op.callee.name !== decl.name
          || op.args.length !== writer.params.length
          || !op.args.every(a => a.kind === 'variable' || a.kind === 'literal')) break;
      calls.push(op.args);
      allowed.add(op.callee);
    }
    if (!calls.length || calls.length > 16) continue;
    let cost = 0;
    let safe = true;
    walk(writer.body, node => {
      cost++;
      if (!['let', 'typedset', 'variable', 'literal', 'group', 'binary', 'unary', 'math',
        'typedat', 'byteat', 'unwrap'].includes(node.kind)) safe = false;
    });
    if (!safe || cost * calls.length > 512) continue;
    // A reference anywhere else (including a capture) needs the closure.
    names ??= new Set();
    walk(owner, node => {
      if (node.name) names.add(node.name);
      if (node.name === decl.name && !allowed.has(node)) safe = false;
    });
    if (!safe) continue;
    const statements = [];
    for (const args of calls) {
      const bindings = new Map(writer.params.map((p, j) => [p.name, args[j]]));
      function copy(expr) {
        if (!expr || typeof expr !== 'object') return expr;
        if (Array.isArray(expr)) return expr.map(copy);
        if (expr.kind === 'variable' && bindings.has(expr.name)) return { ...bindings.get(expr.name) };
        return Object.fromEntries(Object.entries(expr).map(([key, value]) => [key, copy(value)]));
      }
      for (const stmt of writer.body) {
        const out = copy(stmt);
        if (stmt.kind === 'let') {
          do { out.name = '__tsr_word' + serial++; } while (names.has(out.name));
          bindings.set(stmt.name, { kind: 'variable', name: out.name });
        }
        statements.push(out);
      }
    }
    body.splice(i, calls.length + 1, ...statements);
    i += statements.length - 1;
  }
}

// Fusing array callbacks changes when they run relative to one another.
// Accept only arithmetic on the current arguments, with no calls, free
// variables, indexing, mutations or array-position parameters.
function scalarCallback(callback, args) {
  const [stmt] = callback.body;
  if (callback.body.length !== 1 || stmt.kind !== 'return' || callback.index) return;
  const used = new Set();
  function copy(expr) {
    if (expr.kind === 'variable' && args.has(expr.name)) {
      const arg = args.get(expr.name);
      if (used.has(expr.name) && arg.kind !== 'variable') return;
      used.add(expr.name);
      return { ...arg };
    }
    if (expr.kind === 'literal' && expr.type === 'f64') return expr;
    if (expr.kind === 'group' || expr.kind === 'unary') {
      const value = copy(expr.value);
      if (value) return { ...expr, value };
    }
    if (expr.kind === 'binary') {
      const left = copy(expr.left);
      const right = copy(expr.right);
      if (left && right) return { ...expr, left, right };
    }
  }
  const result = copy(stmt.value);
  if (used.size === args.size) return result;
}

// Turn an optional filter and map followed by a numeric reduction into one
// loop. Also remove a preceding, otherwise unused copy from a byte slice.
function fuseReduction(owner) {
  const { body, params } = owner;
  const last = body.at(-1);
  const reduce = last?.kind === 'return' && last.value;
  if (reduce?.kind !== 'arraycallback' || reduce.op !== 'reduce'
      || reduce.callback.type !== 'f64' || reduce.initial?.kind !== 'literal') return;
  const map = reduce.input.kind === 'arraycallback' && reduce.input.op === 'map' && reduce.input;
  const before = map ? map.input : reduce.input;
  const filter = before.kind === 'arraycallback' && before.op === 'filter' && before;
  const source = filter ? filter.input : before;
  if (source.kind !== 'variable' || (map && map.callback.type !== 'f64')) return;
  const name = source.name;
  const init = body.at(-3);
  const loop = body.at(-2);
  const push = loop?.kind === 'forof' && loop.body[0];
  const bytes = init?.kind === 'let' && init.name === name && init.type === 'array<f64>'
    && init.value.kind === 'arrayliteral' && !init.value.items.length
    && push?.kind === 'push' && push.name === name && push.value.kind === 'variable'
    && push.value.name === loop.name && loop.body.length === 1 && loop.input.kind === 'variable'
    && params.some(p => p.name === loop.input.name && p.type === 'bytes');
  if (!bytes && ((!map && !filter) || !params.some(p => p.name === name && p.type === 'array<f64>'))) return;

  const names = new Set();
  walk(owner, node => { if (node.name) names.add(node.name); });
  const variable = name => ({ kind: 'variable', name });
  const number = value => ({ kind: 'literal', type: 'f64', value });
  const fresh = base => {
    while (names.has(base)) base += '_';
    return base;
  };
  const acc = fresh('__tsr_total');
  const x = fresh('__tsr_element');
  const element = variable(x);
  const unary = op => scalarCallback(op.callback, new Map([[op.callback.element, element]]));
  const test = filter && unary(filter);
  const mapped = map && unary(map);
  if ((filter && !test) || (map && !mapped)) return;
  const { callback } = reduce;
  const value = scalarCallback(callback, new Map([[callback.accumulator, variable(acc)],
    [callback.element, map ? { kind: 'group', value: mapped } : element]]));
  if (value?.kind !== 'binary' || !['+', '-', '*', '/', '%'].includes(value.op)
      || value.left.kind !== 'variable' || value.left.name !== acc) return;
  const step = { kind: 'assign', name: acc, op: value.op + '=', value: value.right };
  const each = test ? [{ kind: 'if', test, yes: [step] }] : [step];
  let replacement;
  if (bytes) {
    const i = fresh('__tsr_i');
    const input = loop.input;
    const read = { kind: 'byteat', input, index: variable(i) };
    replacement = {
      kind: 'for',
      init: [{ kind: 'let', name: i, type: 'f64', mutable: true, value: number('0') }],
      test: { kind: 'binary', op: '<', left: variable(i), right: { kind: 'bytelength', input } },
      update: [{ kind: 'assign', name: i, op: '+=', value: number('1') }],
      body: [{ kind: 'let', name: x, type: 'f64', mutable: false, value: { kind: 'unwrap', value: read } }, ...each],
    };
  } else {
    replacement = { kind: 'forof', name: x, mutable: false, input: source, body: each };
  }
  body.splice(bytes ? -3 : -1, bytes ? 3 : 1,
    { kind: 'let', name: acc, type: 'f64', mutable: true, value: reduce.initial },
    replacement, { kind: 'return', value: variable(acc) });
}

export function optimizeNumericLoops(ir) {
  const helpers = new Map();
  const buffers = new Map();
  const constants = new Map();
  for (const item of ir.items) {
    if (item.kind === 'function') {
      inlineWriters(item);
      fuseReduction(item);
    }
    if (bitHelper(item)) helpers.set(item.name, item);
    if (item.kind === 'static' && !item.exported && item.value.kind === 'literal'
        && (item.type === 'f64' || item.type === 'bool')) constants.set(item.name, new Set());
    if (item.kind === 'static' && !item.exported && item.value.kind === 'typednew'
        && !item.value.fill && !item.value.buffer
        && integer(item.value.length) > 0 && integer(item.value.length) <= 1024) {
      buffers.set(item.name, item);
    }
  }
  if (!helpers.size && !buffers.size && !constants.size) return;
  const owners = new Map();
  const calls = new Map();
  const blocked = new Set();
  function references(value, owner) {
    walk(value, node => {
      const { name } = node;
      if (node.kind === 'load' && node.target.kind === 'static' && constants.has(node.target.name)) {
        constants.get(node.target.name).add(node);
        return false;
      }
      if (constants.has(name)) blocked.add(name);
      if (buffers.has(name)) {
        if (node.kind !== 'static' || !owner || (owners.has(name) && owners.get(name) !== owner)) blocked.add(name);
        else owners.set(name, owner);
      }
      if (helpers.has(name)) {
        if (node.kind !== 'call' || node.args.length !== helpers.get(name).params.length) blocked.add(name);
        else {
          if (!calls.has(name)) calls.set(name, new Set());
          calls.get(name).add(node);
        }
      }
    });
  }
  for (const item of ir.items) {
    if (item.kind === 'function') {
      references(item.params);
      references(item.body, item);
    } else references(item.value);
  }
  references(ir.classes);
  references(ir.interop);
  // Private, literal-initialized fields used exclusively through loads cannot
  // change. Keep a named constant so the emitter can share it across modules.
  for (const item of ir.items) {
    const sites = constants.get(item.name);
    if (!sites?.size || blocked.has(item.name)) continue;
    item.kind = 'constant';
    for (const site of sites) {
      delete site.target;
      Object.assign(site, { kind: 'variable', name: item.name });
    }
  }
  const removed = new Set();
  for (const [name, owner] of owners) {
    if (!blocked.has(name) && localize(buffers.get(name), owner, helpers)) removed.add(name);
  }
  for (const [name, sites] of calls) {
    if (blocked.has(name) || ![...sites].every(site => simpleArgs(site.args))) continue;
    for (const site of sites) inline(site, helpers.get(name));
    removed.add(name);
  }
  ir.items = ir.items.filter(item => !removed.has(item.name));
}
