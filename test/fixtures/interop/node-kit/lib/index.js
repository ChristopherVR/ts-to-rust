'use strict';
const util = require('util');

class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
}
class Custom {
  [util.inspect.custom](depth, options) {
    return 'Custom<' + depth + ',' + options.compact + '>';
  }
}

exports.inspected = () => {
  const circular = { name: 'loop' };
  circular.self = circular;
  const values = [
    1, -0, 1.5, 12345678901234567890n, 'text', "it's", 'line\nbreak', true, null, undefined, Symbol('s'), Symbol.iterator,
    [1, 2, 3], [], new Array(3), [1, , 3], { a: 1, b: 'two', c: [3, { d: 4 }] }, {}, Object.create(null),
    { 'needs quotes': 1, valid_id: 2, 3: 'three' }, new Point(1, 2), new Map([['k', 1], [{ o: 1 }, [2]]]), new Set([1, 'a']),
    new Date(0), new Date(NaN), /a+b/gi, function named() {}, () => {}, class Klass {}, class Sub extends Point {},
    circular, new Custom(), Buffer.from('hi'), new Uint8Array([1, 2]), new Float64Array([0.5]), new ArrayBuffer(3),
    new Number(3), new String('boxed'), Array.from({ length: 30 }, (_, i) => i * 3),
    Array.from({ length: 120 }, (_, i) => i), { deep: { deeper: { deepest: { gone: 1 } } } },
    'x'.repeat(30) + 'y'.repeat(30) + 'z'.repeat(30), ['aaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbb', 'ccccccccccccccccccccc', 'dddd'],
    { long1: 'aaaaaaaaaaaaaaaaaaaaaaaaa', long2: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbb', long3: 'ccccccccccccccccccccccccccccccc' },
    new TypeError('bad').name, Object.assign([1, 2], { extra: true }), [undefined, null], { [Symbol('k')]: 1 },
    Object.defineProperty({}, 'hidden', { value: 1, enumerable: false }), { get g() { return 1; }, set s(v) {} },
  ];
  const lines = values.map(value => util.inspect(value));
  lines.push(util.inspect({ a: { b: { c: { d: 1 } } } }, { depth: 0 }));
  lines.push(util.inspect({ a: [1, 2, 3] }, { compact: false }));
  lines.push(util.inspect('str', { colors: true }));
  lines.push(util.inspect(new Map([[1, 2]]), { showHidden: true }));
  lines.push(util.inspect([1, 2, 3, 4], { maxArrayLength: 2 }));
  lines.push(util.inspect('abcdefghij', { maxStringLength: 4 }));
  lines.push(util.inspect({ b: 1, a: 2 }, { sorted: true }));
  lines.push(util.inspect({ a: 1, b: 2 }, { breakLength: 3 }));
  return lines.join('\n');
};

exports.formatted = () => [
  util.format('%s|%d|%i|%f|%j|%o|%O|%%|%c', 'str', '42', '3.9', '1.5', { j: 1 }, [1, { o: 2 }], { O: [3] }, 'css'),
  util.format('%s %s', { a: 1 }, [1, [2, [3, [4]]]]),
  util.format('no args %s'),
  util.format(1, 'two', { three: 3 }, null),
  util.format('%d %d', 12n, {}),
  util.format('%s', Symbol('sym')),
  util.formatWithOptions({ compact: false }, '%O', { a: 1 }),
  util.format('%s', new Error('in format').message),
].join('\n');

exports.logObjects = () => {
  console.log({ logged: [1, 'two', { three: 3 }] });
  console.log('%s and %o', 'text', { a: 1 });
  console.log(new Map([['m', new Set([1])]]), [undefined]);
  console.error('to stderr', { e: 1 });
};

exports.decoded = () => {
  const bytes = Uint8Array.from([0x41, 0x80, 0x9f, 0xe9, 0xff]);
  const out = [];
  for (const label of ['latin1', 'windows-1252', 'iso-8859-2', 'koi8-r', 'ibm866', 'x-user-defined', 'macintosh', ' ASCII ']) {
    const decoder = new TextDecoder(label);
    out.push(decoder.encoding + ' ' + JSON.stringify(decoder.decode(bytes)));
  }
  const utf16 = new TextDecoder('utf-16le');
  out.push(utf16.encoding + ' ' + JSON.stringify(utf16.decode(Uint8Array.from([0xff, 0xfe, 0x41, 0, 0x3d, 0xd8, 0x00, 0xde]))));
  out.push(JSON.stringify(new TextDecoder('utf-16be').decode(Uint8Array.from([0xd8, 0x3d, 0xde, 0x00, 0, 0x42, 0x41]))));
  const stream = new TextDecoder();
  const chunks = [[0xef, 0xbb], [0xbf, 0xe2, 0x82], [0xac, 0xf0, 0x9f], [0x98], [0x80, 0xe2]];
  out.push(JSON.stringify(chunks.map(chunk => stream.decode(Uint8Array.from(chunk), { stream: true })).join('|') + '|' + stream.decode()));
  const halves = new TextDecoder('utf-16le');
  out.push(JSON.stringify(halves.decode(Uint8Array.from([0x3d]), { stream: true }) + '|'
    + halves.decode(Uint8Array.from([0xd8, 0x00]), { stream: true }) + '|' + halves.decode(Uint8Array.from([0xde]))));
  for (const [label, data] of [['utf-8', [0xc3]], ['utf-16le', [0x00, 0xdc]], ['windows-1253', [0xaa]]]) {
    try {
      new TextDecoder(label, { fatal: true }).decode(Uint8Array.from(data));
      out.push(label + ' fatal: no error');
    } catch (error) {
      out.push(label + ' fatal: ' + error.name + ' ' + error.code + ' ' + error.message);
    }
  }
  for (const label of ['nope', 'iso-2022-kr']) {
    try {
      new TextDecoder(label);
    } catch (error) {
      out.push(error.name + ' ' + error.code + ' ' + error.message);
    }
  }
  return out.join('\n');
};

exports.processEvents = () => new Promise(resolve => {
  const seen = [];
  const onWarning = warning => seen.push('warning ' + warning.name + ' ' + warning.message + ' ' + warning.code);
  process.on('warning', onWarning);
  seen.push('listeners ' + process.listenerCount('warning'));
  process.emitWarning('careful', 'CustomWarning', 'W1');
  seen.push('after emit');
  const onUncaught = (error, origin) => seen.push('uncaught ' + error.message + ' ' + origin);
  process.on('uncaughtException', onUncaught);
  setTimeout(() => {
    throw new Error('from timer');
  }, 1);
  const onRejection = reason => seen.push('rejection ' + reason.message);
  process.on('unhandledRejection', onRejection);
  Promise.reject(new Error('nobody'));
  setTimeout(() => {
    process.off('warning', onWarning);
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onRejection);
    seen.push('emitter ' + (process instanceof require('events')) + ' ' + typeof process.on);
    resolve(seen.join('; '));
  }, 5);
});

const log = [];
exports.later = () => {
  setTimeout(() => log.push('timer from a synchronous call'), 0);
  process.nextTick(() => log.push('tick from a synchronous call'));
  return 'scheduled';
};
exports.trace = () => log.slice();

exports.streamed = () => new Promise((resolve, reject) => {
  const { Readable, Writable, Transform, PassThrough, pipeline } = require('stream');
  const { StringDecoder } = require('string_decoder');
  const events = [];
  const source = Readable.from(['alpha', 'beta', 'gamma']);
  const upper = new Transform({
    transform(chunk, encoding, callback) {
      events.push('transform ' + typeof chunk + ' ' + encoding);
      callback(null, String(chunk).toUpperCase() + '\n');
    },
    flush(callback) {
      events.push('flush');
      callback(null, 'END\n');
    },
  });
  const chunks = [];
  const sink = new Writable({
    write(chunk, encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? 'buffer:' + chunk.toString() : 'string:' + chunk);
      callback();
    },
  });
  sink.on('finish', () => events.push('finish'));
  pipeline(source, upper, new PassThrough(), sink, error => {
    if (error) return reject(error);
    const decoder = new StringDecoder('utf8');
    const euro = Buffer.from('€');
    const decoded = decoder.write(euro.subarray(0, 1)) + '|' + decoder.write(euro.subarray(1)) + '|' + decoder.end();
    const paused = new Readable({ read() {} });
    paused.push('x');
    paused.push(null);
    paused.setEncoding('utf8');
    let read = '';
    paused.on('data', data => { read += data; });
    paused.on('end', () => {
      events.push('read ' + read + ' ' + paused.readableEnded);
      resolve(events.join(', ') + ' / ' + chunks.join('').replace(/\n/g, '\\n') + ' / ' + decoded + ' / '
        + (sink instanceof require('events')) + ' ' + (require('stream').Stream === require('stream')));
    });
  });
});

exports.proxies = () => {
  const { proxy, revocable } = { proxy: new Proxy({ a: 1, b: [2] }, { get: () => 'trap', ownKeys: () => ['z'] }), revocable: Proxy.revocable({}, {}) };
  revocable.revoke();
  const fn = new Proxy(function named() {}, {});
  const nested = new Proxy(new Proxy([1, 2], {}), {});
  return [
    util.inspect(proxy),
    util.inspect(proxy, { showProxy: true }),
    util.inspect(revocable.proxy),
    util.inspect(revocable.proxy, { showProxy: true }),
    util.inspect(fn),
    util.inspect(nested, { showProxy: true }),
    util.inspect({ inner: proxy }),
    String(util.types.isProxy(proxy)) + ' ' + String(util.types.isProxy({})),
  ].join('\n');
};

exports.decodedStrings = () => {
  const { StringDecoder } = require('string_decoder');
  const out = [];
  const cases = [
    ['utf8', [[0x9f, 0x9f, 0x9f, 0xe0, 0xe0, 0x9f]]],
    ['utf8', [[0xe0, 0xe0, 0x9f]]],
    ['utf8', [[0xe2], [0x82], [0x41, 0xac]]],
    ['utf8', [[0xf0, 0x9f], [0x98, 0x80, 0xf0]]],
    ['utf16le', [[0x3d], [0xd8, 0x00], [0xde, 0x41]]],
    ['utf16le', [[0x3d, 0xd8], [0x41, 0x00]]],
    ['base64', [[1], [2, 3, 4], [5]]],
    ['base64url', [[0xfb, 0xff], [0xfe]]],
    ['hex', [[0xab], [0xcd]]],
    ['latin1', [[0xe9, 0xff]]],
  ];
  for (const [encoding, chunks] of cases) {
    const decoder = new StringDecoder(encoding);
    const parts = chunks.map(chunk => {
      const text = decoder.write(Buffer.from(chunk));
      return JSON.stringify(text) + '(' + decoder.lastNeed + '/' + decoder.lastTotal + ')';
    });
    parts.push(JSON.stringify(decoder.end()));
    out.push(encoding + ' ' + parts.join(' '));
  }
  out.push(JSON.stringify(new StringDecoder('utf8').text(Buffer.from('héllo'), 2)));
  for (const encoding of [undefined, null, 'UCS-2', 'Binary', 'nope', 0]) {
    try {
      out.push(String(encoding) + ' ' + new StringDecoder(encoding).encoding);
    } catch (error) {
      out.push(String(encoding) + ' ' + error.name + ' ' + error.code + ' ' + error.message);
    }
  }
  for (const value of [1, null, 'text']) {
    try {
      out.push(JSON.stringify(new StringDecoder().write(value)));
    } catch (error) {
      out.push(error.code + ' ' + error.message);
    }
  }
  try {
    StringDecoder.prototype.write.call({}, Buffer.from('a'));
  } catch (error) {
    out.push(error.code + ' ' + error.message);
  }
  return out.join('\n');
};

// 'beforeExit' (which may queue more work, so it comes again) and 'exit' at the program's end.
exports.atExit = () => {
  let rounds = 0;
  process.on('beforeExit', code => {
    rounds += 1;
    console.log('beforeExit ' + code + ' round ' + rounds);
    if (rounds < 3) setTimeout(() => console.log('timer from beforeExit ' + rounds), 5);
    if (rounds === 2) Promise.resolve().then(() => console.log('job from beforeExit'));
  });
  process.on('exit', code => {
    console.log('exit ' + code + ' ' + process._exiting);
    setTimeout(() => console.log('never'), 0);
    process.nextTick(() => console.log('never either'));
  });
  return 'registered';
};
