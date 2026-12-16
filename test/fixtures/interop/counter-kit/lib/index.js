'use strict';
const math = require('./math');
const data = require('./data.json');

exports.VERSION = data.version;
exports.add = (a, b) => a + b;
exports.greet = (name, excited) => 'Hello, ' + name + (excited ? '!' : '.');
exports.sum = values => values.reduce(math.plus, 0);
exports.range = n => Array.from({ length: n }, (_, i) => i * i);
exports.midpoint = (a, b) => {
  const point = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (a.label && b.label) point.label = a.label + '-' + b.label;
  return point;
};
exports.labels = points => points.map(point => point.label === undefined ? '(none)' : point.label);
exports.parse = text => {
  const value = Number(text);
  if (text.trim() === '' || Number.isNaN(value)) throw new RangeError('not a number: ' + JSON.stringify(text));
  return value;
};
exports.find = (items, wanted) => items.includes(wanted) ? wanted.toUpperCase() : null;
exports.maybe = flag => flag ? 42 : undefined;

class Counter {
  constructor(start) {
    this._count = start;
    this.step = 1;
  }
  get count() {
    return this._count;
  }
  increment() {
    this._count += this.step;
    return this._count;
  }
  same(other) {
    return this === other;
  }
  static zero() {
    return new Counter(0);
  }
}
Counter.kind = 'counter';
exports.Counter = Counter;
exports.keep = counter => counter;
exports.fresh = () => new Counter(100);

exports.twice = (f, x) => f(f(x));
exports.mapNames = (names, f) => names.map(name => f(name));
exports.each = (points, visit) => {
  const counter = new Counter(points.length);
  for (const point of points) visit(point, counter);
};

exports.later = async () => 1;
exports.loose = value => value;
exports.readConfig = () => require('fs').readFileSync('config.json', 'utf8');
exports.lie = () => 'not a number';
let held;
exports.hold = f => { held = f; };
exports.callHeld = () => held();

// A thrown object with a custom prototype, an accessor and a symbol key, and a check that the
// error passed back through a callback is that object.
class Fault {
  constructor(code) { this.code = code; this[Symbol.for('counter-kit.tag')] = 'tagged'; }
  get loud() { return 'FAULT ' + this.code; }
}
let lastFault;
exports.throwFault = () => { throw (lastFault = new Fault(7)); };
exports.checkFault = f => {
  try {
    f();
    return 'no error';
  } catch (error) {
    return [error === lastFault, error instanceof Fault, error.loud, error[Symbol.for('counter-kit.tag')]].join(',');
  }
};
