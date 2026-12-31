import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesNode, workspace } from './support/packages.mjs';

// A package of one module, whose `run` a program calls.
function sameAsNode(t, code) {
  return matchesNode(t, [{ workers: {
    'package.json': JSON.stringify({ name: 'workers', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export function run(): string;',
    'index.js': code,
  } }], `import { run } from 'workers'; export function trace(): string { return run(); }`, ['--compile-package', 'workers']);
}

test('a callback assigned to an instance held by a field that can be null', t => sameAsNode(t, `
  function Codec(base) { this.base = base; }
  Codec.prototype.onData = function(data) { return this.base + data; };
  Codec.prototype.push = function(n) { return this.onData(n); };
  function Holder() { this.codec = null; }
  Holder.prototype.make = function() {
    this.codec = new Codec(3);
    this.codec.onData = function(d) { return d * 2; };
  };
  Holder.prototype.hook = function() { this.codec.onData = function(d) { return d * 5; }; };
  exports.run = function() {
    var h = new Holder(), out = '';
    try { h.hook(); } catch (e) { out += e.message + '|'; }
    h.make();
    out += h.codec.push(4);
    h.hook();
    return out + '|' + h.codec.push(4);
  };`));

test('methods call the method they override with Base.prototype.m.call(this)', t => sameAsNode(t, `
  function Base(name) { this.name = name; this.log = []; }
  Base.prototype.flush = function() { this.log.push('flush ' + this.label()); };
  Base.prototype.push = function(chunk) { this.log.push(this.name + '<' + chunk); return this.log.length > 1; };
  Base.prototype.label = function() { return this.name; };
  function Middle(name) { Base.call(this, name); }
  Middle.prototype = Object.create(Base.prototype);
  Middle.prototype.constructor = Middle;
  Middle.prototype.flush = function() { Base.prototype.flush.call(this); this.log.push('middle'); };
  function Leaf(name) { Middle.call(this, name + '!'); }
  Leaf.prototype = Object.create(Middle.prototype);
  Leaf.prototype.constructor = Leaf;
  Leaf.prototype.label = function() { return 'leaf ' + Base.prototype.label.call(this); };
  Leaf.prototype.flush = function() { if (!Middle.prototype.push.call(this, 'x' + this.log.length)) Middle.prototype.flush.call(this); };
  Leaf.prototype.push = function(chunk) { return !Base.prototype.push.call(this, chunk + chunk); };
  exports.run = function() {
    var leaf = new Leaf('a'), middle = new Middle('b');
    leaf.flush(); leaf.flush(); middle.flush();
    return leaf.push('q') + '/' + middle.push('r') + '/' + leaf.log.join() + '/' + middle.log.join();
  };`));

test('listener tables hold the functions of each event', t => sameAsNode(t, `
  function Worker(name) {
    this.name = name;
    this.previous = null;
    this.isFinished = false;
    this._listeners = { "data": [], "end": [], "error": [] };
  }
  Worker.prototype = {
    push: function(chunk) { this.emit("data", chunk); },
    end: function() {
      if (this.isFinished) return false;
      try { this.emit("end"); this.cleanUp(); this.isFinished = true; } catch (e) { this.emit("error", e); }
      return true;
    },
    on: function(name, listener) { this._listeners[name].push(listener); return this; },
    cleanUp: function() { this._listeners = []; },
    emit: function(name, arg) {
      if (this._listeners[name]) {
        for (var i = 0; i < this._listeners[name].length; i++) this._listeners[name][i].call(this, arg);
      }
    },
    pipe: function(next) { return next.follow(this); },
    follow: function(previous) {
      this.previous = previous;
      var self = this;
      previous.on('data', function(chunk) { self.process(chunk); });
      previous.on('end', function() { self.end(); });
      previous.on('error', function(e) { self.emit('error', e); });
      return this;
    },
    process: function(chunk) { this.push(chunk); },
    toString: function() { var me = 'Worker ' + this.name; return this.previous ? this.previous + ' -> ' + me : me; }
  };
  exports.run = function() {
    var log = [], first = new Worker('a'), last = first.pipe(new Worker('b'));
    last.on('data', function(chunk) { log.push(this.name + chunk.data + chunk.meta.percent); });
    last.on('error', function(e) { log.push('error ' + e); });
    last.on('end', function() { log.push('end'); if (log.length > 3) throw new Error('late'); });
    first.push({ data: 'x', meta: { percent: 10 } });
    first.push({ data: 'y', meta: { percent: 20 } });
    first.push({ data: 'z', meta: { percent: 30 } });
    log.push(String(first.end()), String(first.end()), last + '');
    first.push({ data: 'after', meta: { percent: 0 } });
    return log.join('|');
  };`));

test('tags and Array.isArray of values that may be shared arrays or bytes', t => sameAsNode(t, `
  function Box(list) { this.list = list; }
  Box.prototype.add = function(x) { this.list.push(x); return this.list; };
  function tagOf(v) { return Object.prototype.toString.call(v); }
  function isList(v) { return Array.isArray(v) ? 'list' : 'other'; }
  function at(list, i) { return list[i] + '/' + list.length; }
  function run(n) {
    var b = new Box([1]); var alias = b.add(n); alias.push(5);
    var held = { v: n > 2 ? alias : 'text' };
    var u = { v: n > 1 ? new Uint8Array(2) : alias };
    return [tagOf(alias), isList(alias), tagOf(held.v), isList(held.v), tagOf(u.v), isList(u.v), b.list.length,
      at(alias, 1), at(new Uint8Array([7, 8]), 1), at(Buffer.from('ab'), 0), at(alias, 9)].join();
  }
  exports.run = function() { return run(1) + run(2) + run(3); };`));

test('values module data has once the package is loaded', t => sameAsNode(t, `
  var support = { u: typeof Uint8Array !== 'undefined' };
  var helper = {
    show: function(list) { return String.fromCharCode.apply(null, list); },
    can: { u: (function () { try { return support.u && String.fromCharCode.apply(null, new Uint8Array(1)).length === 1; } catch (e) { return false; } })() },
    not: (function () { return !support.u; })()
  };
  exports.run = function() { return helper.can.u + helper.show([65]) + helper.show(new Uint8Array([66])) + helper.not; };`));

test('property chains tested or filled before they are read', t => sameAsNode(t, `
  function State() { this.head = null; this.wrap = 1; }
  function Stream() { this.state = null; this.msg = ''; }
  function open(strm, extra) {
    strm.state = new State();
    if (extra !== null) strm.state.head = { extra: extra, name: '' };
  }
  function size(strm) {
    var state = strm.state;
    if (state.head && state.head.extra) return state.head.extra.length;
    if (state.head) state.head.name += 'none';
    return state.head ? state.head.name.length : -1;
  }
  function table(strm, key, value) {
    if (!strm.cache) strm.cache = {};
    strm.cache[key] = value;
    return Object.keys(strm.cache).join('+');
  }
  exports.run = function() {
    var a = new Stream(), b = new Stream(), c = new Stream(), t = { cache: null };
    open(a, 'abc'); open(b, null); open(c, '');
    return [size(a), size(b), size(c), size(c), table(t, 'x', 1), table(t, 'y', 2)].join();
  };`));

test('a program converting an instance whose toString() it never names is refused', t => {
  const { write, compile } = workspace(t, [{ tagged: {
    'package.json': JSON.stringify({ name: 'tagged', main: 'index.js', types: 'index.d.ts' }),
    'index.d.ts': 'export class Tag { constructor(name: string); name: string }',
    'index.js': 'function Tag(name) { this.name = name; } Tag.prototype.toString = function () { return "<" + this.name + ">"; }; exports.Tag = Tag;',
  } }]);
  write('entry.ts', "import { Tag } from 'tagged'; export function main(): string { return `${new Tag('a')}`; }");
  const result = compile('--compile-package', 'tagged');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /call it by name \(value\.toString\(\)\)/u);
});
