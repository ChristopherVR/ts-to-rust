'use strict';
const { EventEmitter } = require('events');
const util = require('util');
const { setTimeout: later } = require('timers');

const log = [];
exports.record = entry => { log.push(entry); };
exports.trace = () => log.splice(0);

exports.delay = (ms, value) => new Promise(resolve => later(() => resolve(value), ms));
exports.resolved = value => Promise.resolve(value);
exports.failing = async message => {
  await null;
  throw new RangeError(message);
};
exports.nothing = async () => { log.push('nothing'); };

exports.schedule = report => new Promise(resolve => {
  setImmediate(() => {
    report('immediate');
    // Start both timers in this turn. If the 5 ms timer starts before the
    // immediate, an OS scheduling delay can reverse their deadlines.
    setTimeout(() => report('timeout 0 from immediate'), 0);
    setTimeout(() => {
      report('timeout 5');
      setImmediate(() => { report('immediate after timeout'); resolve(); });
      process.nextTick(() => report('tick in timeout'));
    }, 5);
  });
  process.nextTick(() => report('tick 1'));
  Promise.resolve().then(() => {
    report('job 1');
    process.nextTick(() => report('tick from job'));
  }).then(() => report('job 2'));
  queueMicrotask(() => report('microtask'));
  process.nextTick(() => report('tick 2'));
  report('sync');
});

exports.sumAsync = async (values, f) => {
  let total = 0;
  for (const value of values) total += await f(value);
  return total;
};

exports.settleWith = async promise => 'got ' + await promise;

exports.chain = async () => {
  log.push('chain start');
  await null;
  log.push('chain after 1');
  await null;
  log.push('chain after 2');
  return 'chained';
};

class Emitter extends EventEmitter {
  emitNow(event, value) { return this.emit(event, value); }
  emitLater(event, value) {
    return new Promise(resolve => setImmediate(() => { this.emit(event, value); resolve(); }));
  }
  count(event) { return this.listenerCount(event); }
}
exports.Emitter = Emitter;

exports.encode = (text, encoding) => Buffer.from(text).toString(encoding);
exports.bytes = text => Buffer.from(text, 'utf8');
exports.total = data => data.reduce((a, b) => a + b, 0);
exports.inherits = () => {
  function Base() {}
  Base.prototype.hello = function () { return 'hello from ' + this.name; };
  function Child(name) { this.name = name; }
  util.inherits(Child, Base);
  return new Child('child').hello() + ' ' + String(Child.super_ === Base);
};
exports.formatted = () => util.format('%s=%d %i%% %j', 'x', 4.5, 7.9, { a: [1] }) + ' ' + util.format('a', 1, null);
