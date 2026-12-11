(function (host, native) {
  'use strict';
  // Node.js built-ins for interop packages: small shims written to behave as Node.js 24's do
  // for the members they provide. Every other export of a module is still there (so feature
  // tests and namespace copies see Node's names) and throws, naming the module, when used.
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const unavailable = (name, what) => {
    throw new Error("Node.js built-in module '" + name + "' is not available in interop mode (" + what + ')');
  };
  const stub = (name, what) => {
    const fn = function () { return unavailable(name, what + '()'); };
    Object.defineProperty(fn, 'name', { value: what.slice(what.lastIndexOf('.') + 1) });
    return fn;
  };
  const getter = (target, key, name, what) => Object.defineProperty(target, key, {
    enumerable: true, configurable: true, get() { return unavailable(name, what); },
  });
  // Node's exports of `name` in order: provided members, then throwing stubs for functions and
  // throwing getters for other values.
  function fill(target, name, keys, provided, values = new Set()) {
    for (const key of keys) {
      if (own(provided, key)) target[key] = provided[key];
      else if (values.has(key)) getter(target, key, name, name + '.' + key);
      else if (!own(target, key)) target[key] = stub(name, name + '.' + key);
    }
    return target;
  }

  // Node's error messages (lib/internal/errors.js) for the checks the shims make.
  function describeValue(value) {
    if (typeof value === 'string') {
      const shown = value.length > 28 ? value.slice(0, 25) + '...' : value;
      return "'" + shown.replace(/'/g, "\\'") + "'";
    }
    if (typeof value === 'bigint') return String(value) + 'n';
    if (Object.is(value, -0)) return '-0';
    return String(value);
  }
  function received(value) {
    if (value == null) return ' Received ' + value;
    if (typeof value === 'function') return ' Received function ' + (value.name || '<anonymous>');
    if (typeof value === 'object') {
      const name = value.constructor && value.constructor.name;
      if (name) return ' Received an instance of ' + name;
      return ' Received [Object: null prototype]';
    }
    return ' Received type ' + typeof value + ' (' + describeValue(value) + ')';
  }
  function codeError(Base, code, message) {
    const error = new Base(message);
    Object.defineProperty(error, 'code', { value: code, enumerable: true, writable: true, configurable: true });
    Object.defineProperty(error, 'name', { value: Base.name + ' [' + code + ']', enumerable: false, writable: true, configurable: true });
    error.stack;
    delete error.name;
    return error;
  }
  const argType = (name, expected, value) => codeError(TypeError, 'ERR_INVALID_ARG_TYPE',
    'The ' + (name.includes('.') ? '"' + name + '" property' : '"' + name + '" argument') + ' must be ' + expected + '.' + received(value));
  const outOfRange = (name, range, value) => codeError(RangeError, 'ERR_OUT_OF_RANGE',
    'The value of "' + name + '" is out of range. It must be ' + range + '. Received ' + describeNumber(value));
  function describeNumber(value) {
    if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) > 2 ** 32) {
      return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '_');
    }
    return typeof value === 'string' ? describeValue(value) : String(value);
  }
  const checkFunction = (value, name) => {
    if (typeof value !== 'function') throw argType(name, 'of type function', value);
  };

  // ---- events -------------------------------------------------------------------------------
  let defaultMaxListeners = 10;
  const kCapture = Symbol('kCapture');
  function EventEmitter(opts) {
    EventEmitter.init.call(this, opts);
  }
  EventEmitter.prototype._events = undefined;
  EventEmitter.prototype._eventsCount = 0;
  EventEmitter.prototype._maxListeners = undefined;
  EventEmitter.init = function (opts) {
    if (this._events === undefined || this._events === Object.getPrototypeOf(this)._events) {
      this._events = { __proto__: null };
      this._eventsCount = 0;
    }
    this._maxListeners = this._maxListeners || undefined;
    if (opts && opts.captureRejections) unavailable('events', 'captureRejections');
    this[kCapture] = false;
  };
  Object.defineProperty(EventEmitter, 'defaultMaxListeners', {
    enumerable: true,
    get() { return defaultMaxListeners; },
    set(value) {
      if (typeof value !== 'number' || value < 0 || Number.isNaN(value)) {
        throw outOfRange('defaultMaxListeners', 'a non-negative number', value);
      }
      defaultMaxListeners = value;
    },
  });
  EventEmitter.prototype.setMaxListeners = function setMaxListeners(n) {
    if (typeof n !== 'number' || n < 0 || Number.isNaN(n)) throw outOfRange('n', 'a non-negative number', n);
    this._maxListeners = n;
    return this;
  };
  const maxListeners = that => that._maxListeners === undefined ? defaultMaxListeners : that._maxListeners;
  EventEmitter.prototype.getMaxListeners = function getMaxListeners() {
    return maxListeners(this);
  };
  EventEmitter.prototype.emit = function emit(type, ...args) {
    let doError = type === 'error';
    const events = this._events;
    if (events !== undefined) {
      if (doError && events[errorMonitor] !== undefined) this.emit(errorMonitor, ...args);
      doError = doError && events.error === undefined;
    } else if (!doError) {
      return false;
    }
    if (doError) {
      const er = args.length > 0 ? args[0] : undefined;
      if (er instanceof Error) throw er;
      let shown;
      try {
        shown = inspectShallow(er);
      } catch {
        shown = '[object]';
      }
      const error = codeError(Error, 'ERR_UNHANDLED_ERROR', 'Unhandled error. (' + shown + ')');
      error.context = er;
      throw error;
    }
    const handler = events[type];
    if (handler === undefined) return false;
    if (typeof handler === 'function') {
      Reflect.apply(handler, this, args);
    } else {
      const listeners = handler.slice();
      for (let i = 0; i < listeners.length; ++i) Reflect.apply(listeners[i], this, args);
    }
    return true;
  };
  function addListener(target, type, listener, prepend) {
    checkFunction(listener, 'listener');
    let events = target._events;
    if (events === undefined) {
      events = target._events = { __proto__: null };
      target._eventsCount = 0;
    } else {
      if (events.newListener !== undefined) {
        target.emit('newListener', type, listener.listener ? listener.listener : listener);
        events = target._events;
      }
    }
    let existing = events[type];
    if (existing === undefined) {
      events[type] = listener;
      ++target._eventsCount;
    } else {
      if (typeof existing === 'function') {
        existing = events[type] = prepend ? [listener, existing] : [existing, listener];
      } else if (prepend) {
        existing.unshift(listener);
      } else {
        existing.push(listener);
      }
      const m = maxListeners(target);
      if (m > 0 && existing.length > m && !existing.warned) {
        existing.warned = true;
        const name = target.constructor && target.constructor.name || 'EventEmitter';
        const warning = new Error('Possible EventEmitter memory leak detected. ' + existing.length + ' '
          + String(type) + ' listeners added to [' + name + ']. MaxListeners is ' + m
          + '. Use emitter.setMaxListeners() to increase limit');
        warning.name = 'MaxListenersExceededWarning';
        warning.emitter = target;
        warning.type = type;
        warning.count = existing.length;
        process.emitWarning(warning);
      }
    }
    return target;
  }
  EventEmitter.prototype.addListener = function addListener_(type, listener) {
    return addListener(this, type, listener, false);
  };
  EventEmitter.prototype.on = EventEmitter.prototype.addListener;
  EventEmitter.prototype.prependListener = function prependListener(type, listener) {
    return addListener(this, type, listener, true);
  };
  function onceWrapper() {
    if (!this.fired) {
      this.target.removeListener(this.type, this.wrapFn);
      this.fired = true;
      if (arguments.length === 0) return this.listener.call(this.target);
      return this.listener.apply(this.target, arguments);
    }
  }
  function onceWrap(target, type, listener) {
    const state = { fired: false, wrapFn: undefined, target, type, listener };
    const wrapped = onceWrapper.bind(state);
    wrapped.listener = listener;
    state.wrapFn = wrapped;
    return wrapped;
  }
  EventEmitter.prototype.once = function once(type, listener) {
    checkFunction(listener, 'listener');
    this.on(type, onceWrap(this, type, listener));
    return this;
  };
  EventEmitter.prototype.prependOnceListener = function prependOnceListener(type, listener) {
    checkFunction(listener, 'listener');
    this.prependListener(type, onceWrap(this, type, listener));
    return this;
  };
  EventEmitter.prototype.removeListener = function removeListener(type, listener) {
    checkFunction(listener, 'listener');
    const events = this._events;
    if (events === undefined) return this;
    const list = events[type];
    if (list === undefined) return this;
    if (list === listener || list.listener === listener) {
      this._eventsCount -= 1;
      if (this[kShapeMode]) {
        events[type] = undefined;
      } else if (this._eventsCount === 0) {
        this._events = { __proto__: null };
      } else {
        delete events[type];
        if (events.removeListener) this.emit('removeListener', type, list.listener || listener);
      }
    } else if (typeof list !== 'function') {
      let position = -1;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i] === listener || list[i].listener === listener) {
          position = i;
          break;
        }
      }
      if (position < 0) return this;
      if (position === 0) list.shift();
      else list.splice(position, 1);
      if (list.length === 1) events[type] = list[0];
      if (events.removeListener !== undefined) this.emit('removeListener', type, listener);
    }
    return this;
  };
  const kShapeMode = Symbol('shapeMode');
  EventEmitter.prototype.off = EventEmitter.prototype.removeListener;
  EventEmitter.prototype.removeAllListeners = function removeAllListeners(type) {
    const events = this._events;
    if (events === undefined) return this;
    if (events.removeListener === undefined) {
      if (arguments.length === 0) {
        this._events = { __proto__: null };
        this._eventsCount = 0;
      } else if (events[type] !== undefined) {
        if (--this._eventsCount === 0) this._events = { __proto__: null };
        else delete events[type];
      }
      this[kShapeMode] = false;
      return this;
    }
    if (arguments.length === 0) {
      for (const key of Reflect.ownKeys(events)) {
        if (key === 'removeListener') continue;
        this.removeAllListeners(key);
      }
      this.removeAllListeners('removeListener');
      this._events = { __proto__: null };
      this._eventsCount = 0;
      this[kShapeMode] = false;
      return this;
    }
    const listeners = events[type];
    if (typeof listeners === 'function') {
      this.removeListener(type, listeners);
    } else if (listeners !== undefined) {
      for (let i = listeners.length - 1; i >= 0; i--) this.removeListener(type, listeners[i]);
    }
    return this;
  };
  function listenersOf(target, type, unwrap) {
    const events = target._events;
    if (events === undefined) return [];
    const listener = events[type];
    if (listener === undefined) return [];
    if (typeof listener === 'function') return unwrap ? [listener.listener || listener] : [listener];
    return unwrap ? listener.map(item => item.listener || item) : listener.slice();
  }
  EventEmitter.prototype.listeners = function listeners(type) {
    return listenersOf(this, type, true);
  };
  EventEmitter.prototype.rawListeners = function rawListeners(type) {
    return listenersOf(this, type, false);
  };
  EventEmitter.prototype.listenerCount = function listenerCount(type, listener) {
    const events = this._events;
    if (events === undefined) return 0;
    const value = events[type];
    if (typeof value === 'function') {
      return listener != null ? (listener === value || listener === value.listener ? 1 : 0) : 1;
    }
    if (value === undefined) return 0;
    if (listener == null) return value.length;
    return value.filter(item => item === listener || item.listener === listener).length;
  };
  EventEmitter.prototype.eventNames = function eventNames() {
    return this._eventsCount > 0 ? Reflect.ownKeys(this._events) : [];
  };
  const errorMonitor = Symbol('events.errorMonitor');
  EventEmitter.EventEmitter = EventEmitter;
  EventEmitter.usingDomains = false;
  EventEmitter.captureRejectionSymbol = Symbol.for('nodejs.rejection');
  EventEmitter.errorMonitor = errorMonitor;
  EventEmitter.listenerCount = (emitter, type) => emitter.listenerCount(type);
  Object.defineProperty(EventEmitter, 'captureRejections', {
    enumerable: true, get: () => false, set: () => unavailable('events', 'events.captureRejections'),
  });
  fill(EventEmitter, 'events', ['addAbortListener', 'once', 'on', 'getEventListeners', 'getMaxListeners',
    'listenerCount', 'EventEmitter', 'usingDomains', 'captureRejectionSymbol', 'captureRejections',
    'EventEmitterAsyncResource', 'errorMonitor', 'defaultMaxListeners', 'setMaxListeners', 'init'], {});

  // A one-level description of a value (Node prints the value with util.inspect).
  function inspectShallow(value) {
    if (value === null || typeof value !== 'object' && typeof value !== 'function') return describeValue(value);
    return unavailable('util', 'util.inspect of an object');
  }

  // ---- util ---------------------------------------------------------------------------------
  function inherits(ctor, superCtor) {
    if (ctor === undefined || ctor === null) throw argType('ctor', 'of type function', ctor);
    if (superCtor === undefined || superCtor === null) throw argType('superCtor', 'of type function', superCtor);
    if (superCtor.prototype === undefined) {
      throw argType('superCtor.prototype', 'of type object', superCtor.prototype);
    }
    Object.defineProperty(ctor, 'super_', { value: superCtor, writable: true, configurable: true });
    Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
  }
  const deprecated = new Set();
  function deprecate(fn, msg, code) {
    checkFunction(fn, 'fn');
    let warned = false;
    function deprecated_(...args) {
      if (!warned) {
        warned = true;
        if (code === undefined || !deprecated.has(code)) {
          if (code !== undefined) deprecated.add(code);
          process.emitWarning(msg, 'DeprecationWarning', code);
        }
      }
      return new.target ? Reflect.construct(fn, args, new.target) : Reflect.apply(fn, this, args);
    }
    Object.setPrototypeOf(deprecated_, fn);
    if (fn.prototype) deprecated_.prototype = fn.prototype;
    return deprecated_;
  }
  // Debug logging is enabled by NODE_DEBUG, which interop mode leaves unset.
  function debuglog(set, cb) {
    if (debugEnabled(set)) return unavailable('util', 'util.debuglog with NODE_DEBUG set');
    const logger = function () {};
    Object.defineProperty(logger, 'enabled', { get: () => false, configurable: true, enumerable: true });
    return logger;
  }
  const debugEnabled = set => {
    const flags = process.env.NODE_DEBUG;
    return typeof flags === 'string' && flags.split(/[\s,]+/).some(flag => flag.toUpperCase() === String(set).toUpperCase());
  };
  function formatValue(value, spec) {
    switch (spec) {
      case 's':
        if (typeof value === 'bigint') return String(value) + 'n';
        if (typeof value === 'symbol') return String(value);
        if (value !== null && typeof value === 'object') return unavailable('util', 'util.format of an object');
        return Object.is(value, -0) ? '-0' : String(value);
      case 'd':
      case 'i':
        if (typeof value === 'bigint') return String(value) + 'n';
        if (typeof value === 'symbol') return 'NaN';
        if (value !== null && typeof value === 'object') return unavailable('util', 'util.format of an object');
        {
          const number = spec === 'i' ? parseInt(value) : Number(value);
          return Object.is(number, -0) ? '-0' : String(number);
        }
      case 'f':
        if (typeof value === 'symbol') return 'NaN';
        return String(parseFloat(value));
      case 'j':
        try {
          return JSON.stringify(value);
        } catch (error) {
          if (error instanceof TypeError && /circular/i.test(error.message)) return '[Circular]';
          throw error;
        }
      default:
        return unavailable('util', 'util.format %' + spec);
    }
  }
  const plain = value => {
    if (typeof value === 'string') return value;
    if (value === null || typeof value !== 'object' && typeof value !== 'function') {
      if (typeof value === 'bigint') return String(value) + 'n';
      return Object.is(value, -0) ? '-0' : String(value);
    }
    if (value instanceof Error && host.errorText) return host.errorText(value);
    return unavailable('util', 'util.format of an object');
  };
  // util.format for primitives (objects need util.inspect, which interop mode does not have).
  function format(...args) {
    const first = args[0];
    let start = 1;
    let out = '';
    if (typeof first === 'string') {
      if (args.length === 1) return first;
      let last = 0;
      for (let i = 0; i < first.length - 1; i++) {
        if (first.charCodeAt(i) !== 37) continue;
        const spec = first[i + 1];
        if (start !== args.length && 'sdifjoOc'.includes(spec)) {
          if (spec === 'o' || spec === 'O') out += first.slice(last, i) + inspectShallow(args[start++]);
          else if (spec === 'c') { out += first.slice(last, i); start++; }
          else out += first.slice(last, i) + formatValue(args[start++], spec);
          last = i + 2;
          i++;
        } else if (spec === '%') {
          out += first.slice(last, i) + '%';
          last = i + 2;
          i++;
        }
      }
      out += first.slice(last);
    } else {
      start = 0;
    }
    for (let i = start; i < args.length; i++) out += (i > 0 ? ' ' : '') + plain(args[i]);
    return out;
  }
  const kCustomPromisify = Symbol.for('nodejs.util.promisify.custom');
  function promisify(original) {
    checkFunction(original, 'original');
    if (original[kCustomPromisify]) {
      const fn = original[kCustomPromisify];
      checkFunction(fn, 'util.promisify.custom');
      return Object.defineProperty(fn, kCustomPromisify, { value: fn, enumerable: false, writable: false, configurable: true });
    }
    function fn(...args) {
      return new Promise((resolve, reject) => {
        Reflect.apply(original, this, [...args, (err, ...values) => {
          if (err) return reject(err);
          resolve(values[0]);
        }]);
      });
    }
    Object.setPrototypeOf(fn, Object.getPrototypeOf(original));
    Object.defineProperty(fn, kCustomPromisify, { value: fn, enumerable: false, writable: false, configurable: true });
    return Object.defineProperties(fn, Object.getOwnPropertyDescriptors(original));
  }
  promisify.custom = kCustomPromisify;
  const util = fill({}, 'util', ['_errnoException', '_exceptionWithHostPort', '_extend', 'callbackify',
    'convertProcessSignalToExitCode', 'debug', 'debuglog', 'deprecate', 'format', 'styleText', 'formatWithOptions',
    'getCallSites', 'getSystemErrorMap', 'getSystemErrorName', 'getSystemErrorMessage', 'inherits', 'inspect', 'isArray',
    'isDeepStrictEqual', 'promisify', 'stripVTControlCharacters', 'toUSVString', 'transferableAbortSignal',
    'transferableAbortController', 'aborted', 'types', 'parseEnv', 'parseArgs', 'TextDecoder', 'TextEncoder', 'MIMEType',
    'MIMEParams', 'diff', 'setTraceSigInt'], {
    debug: debuglog, debuglog, deprecate, format, inherits, isArray: Array.isArray, promisify,
    _extend(target, source) {
      if (source === null || typeof source !== 'object') return target;
      const keys = Object.keys(source);
      let i = keys.length;
      while (i--) target[keys[i]] = source[keys[i]];
      return target;
    },
  }, new Set(['types']));
  util.inspect.custom = Symbol.for('nodejs.util.inspect.custom');

  // ---- buffer -------------------------------------------------------------------------------
  const kMaxLength = 2 ** 53 - 1;
  class FastBuffer extends Uint8Array {}
  const encodings = ['utf8', 'utf-8', 'ucs2', 'ucs-2', 'utf16le', 'utf-16le', 'latin1', 'binary', 'base64', 'base64url', 'hex', 'ascii'];
  function normalizeEncoding(encoding) {
    if (encoding === undefined || encoding === null || encoding === '') return 'utf8';
    const lower = String(encoding).toLowerCase();
    switch (lower) {
      case 'utf8': case 'utf-8': return 'utf8';
      case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': return 'utf16le';
      case 'latin1': case 'binary': return 'latin1';
      case 'base64': case 'base64url': case 'hex': case 'ascii': return lower;
      default: return undefined;
    }
  }
  function encodingOf(encoding) {
    const normalized = normalizeEncoding(encoding);
    if (normalized === undefined) throw codeError(TypeError, 'ERR_UNKNOWN_ENCODING', 'Unknown encoding: ' + encoding);
    return normalized;
  }
  function utf8Bytes(string) {
    const out = [];
    for (let i = 0; i < string.length; i++) {
      let code = string.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < string.length) {
        const next = string.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i++;
        } else {
          code = 0xfffd;
        }
      } else if (code >= 0xd800 && code <= 0xdfff) {
        code = 0xfffd;
      }
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xc0 | code >> 6, 0x80 | code & 63);
      else if (code < 0x10000) out.push(0xe0 | code >> 12, 0x80 | code >> 6 & 63, 0x80 | code & 63);
      else out.push(0xf0 | code >> 18, 0x80 | code >> 12 & 63, 0x80 | code >> 6 & 63, 0x80 | code & 63);
    }
    return out;
  }
  // WHATWG UTF-8 decoding: each maximal invalid subpart becomes U+FFFD.
  function utf8Text(bytes, start, end, fatal) {
    let out = '';
    let chunk = [];
    const flush = () => {
      out += String.fromCharCode.apply(undefined, chunk);
      chunk = [];
    };
    let i = start;
    while (i < end) {
      const byte = bytes[i];
      let code = 0xfffd;
      let size = 1;
      if (byte < 0x80) {
        code = byte;
      } else if (byte >= 0xc2 && byte <= 0xf4) {
        const need = byte < 0xe0 ? 1 : byte < 0xf0 ? 2 : 3;
        let value = byte & (need === 1 ? 0x1f : need === 2 ? 0x0f : 0x07);
        let lower = 0x80;
        let upper = 0xbf;
        if (byte === 0xe0) lower = 0xa0;
        else if (byte === 0xed) upper = 0x9f;
        else if (byte === 0xf0) lower = 0x90;
        else if (byte === 0xf4) upper = 0x8f;
        let seen = 0;
        for (; seen < need && i + 1 + seen < end; seen++) {
          const next = bytes[i + 1 + seen];
          if (next < lower || next > upper) break;
          lower = 0x80;
          upper = 0xbf;
          value = value << 6 | next & 63;
        }
        if (seen === need) code = value;
        size = 1 + seen;
      }
      if (fatal && code === 0xfffd && !(byte === 0xef && size === 3)) {
        throw codeError(TypeError, 'ERR_ENCODING_INVALID_ENCODED_DATA', 'The encoded data was not valid for encoding utf-8');
      }
      if (code >= 0x10000) {
        code -= 0x10000;
        chunk.push(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      } else {
        chunk.push(code);
      }
      if (chunk.length > 8000) flush();
      i += size;
    }
    flush();
    return out;
  }
  const base64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const base64Values = new Map();
  for (let i = 0; i < 64; i++) base64Values.set(base64Chars[i], i);
  base64Values.set('-', 62);
  base64Values.set('_', 63);
  function base64Bytes(string) {
    const out = [];
    let bits = 0;
    let count = 0;
    for (let i = 0; i < string.length; i++) {
      const char = string[i];
      if (char === '=') break;
      const value = base64Values.get(char);
      if (value === undefined) continue;
      bits = bits << 6 | value;
      count += 6;
      if (count >= 8) {
        count -= 8;
        out.push(bits >> count & 255);
      }
    }
    return out;
  }
  function base64Text(bytes, start, end, url) {
    const chars = url ? base64Chars.slice(0, 62) + '-_' : base64Chars;
    let out = '';
    let i = start;
    for (; i + 2 < end; i += 3) {
      const n = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2];
      out += chars[n >> 18] + chars[n >> 12 & 63] + chars[n >> 6 & 63] + chars[n & 63];
    }
    if (end - i === 1) {
      const n = bytes[i] << 16;
      out += chars[n >> 18] + chars[n >> 12 & 63] + (url ? '' : '==');
    } else if (end - i === 2) {
      const n = bytes[i] << 16 | bytes[i + 1] << 8;
      out += chars[n >> 18] + chars[n >> 12 & 63] + chars[n >> 6 & 63] + (url ? '' : '=');
    }
    return out;
  }
  function hexBytes(string) {
    const out = [];
    for (let i = 0; i + 1 < string.length; i += 2) {
      const pair = string.slice(i, i + 2);
      if (!/^[0-9a-fA-F]{2}$/.test(pair)) break;
      out.push(parseInt(pair, 16));
    }
    return out;
  }
  function stringBytes(string, encoding) {
    switch (encoding) {
      case 'utf8': return utf8Bytes(string);
      case 'utf16le': {
        const out = [];
        for (let i = 0; i < string.length; i++) {
          const code = string.charCodeAt(i);
          out.push(code & 255, code >> 8);
        }
        return out;
      }
      case 'latin1':
      case 'ascii': {
        const out = new Array(string.length);
        for (let i = 0; i < string.length; i++) out[i] = string.charCodeAt(i) & 255;
        return out;
      }
      case 'base64':
      case 'base64url': return base64Bytes(string);
      case 'hex': return hexBytes(string);
    }
    return undefined;
  }
  function bytesText(bytes, encoding, start, end) {
    switch (encoding) {
      case 'utf8': return utf8Text(bytes, start, end);
      case 'utf16le': {
        let out = '';
        for (let i = start; i + 1 < end; i += 2) out += String.fromCharCode(bytes[i] | bytes[i + 1] << 8);
        return out;
      }
      case 'latin1':
      case 'ascii': {
        let out = '';
        const mask = encoding === 'ascii' ? 0x7f : 0xff;
        for (let i = start; i < end; i += 4096) {
          const part = [];
          for (let j = i; j < Math.min(end, i + 4096); j++) part.push(bytes[j] & mask);
          out += String.fromCharCode.apply(undefined, part);
        }
        return out;
      }
      case 'base64': return base64Text(bytes, start, end, false);
      case 'base64url': return base64Text(bytes, start, end, true);
      case 'hex': {
        let out = '';
        for (let i = start; i < end; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        return out;
      }
    }
    return undefined;
  }
  const fromBytes = array => {
    const buffer = new FastBuffer(array.length);
    buffer.set(array);
    return buffer;
  };
  function Buffer(arg, encodingOrOffset, length) {
    process.emitWarning('Buffer() is deprecated due to security and usability issues. Please use the '
      + 'Buffer.alloc(), Buffer.allocUnsafe(), or Buffer.from() methods instead.', 'DeprecationWarning', 'DEP0005');
    if (typeof arg === 'number') {
      if (typeof encodingOrOffset === 'string') {
        throw argType('string', 'of type string', arg);
      }
      return Buffer.alloc(arg);
    }
    return Buffer.from(arg, encodingOrOffset, length);
  }
  Object.defineProperty(Buffer, 'name', { value: 'Buffer' });
  Buffer.prototype = FastBuffer.prototype;
  Object.defineProperty(FastBuffer.prototype, 'constructor', { value: Buffer, writable: true, configurable: true });
  Object.setPrototypeOf(Buffer, Uint8Array);
  Buffer.poolSize = 8 * 1024;
  const checkSize = size => {
    if (typeof size !== 'number') throw argType('size', 'of type number', size);
    if (!(size >= 0 && size <= kMaxLength)) throw outOfRange('size', '>= 0 && <= ' + kMaxLength, size);
  };
  Buffer.from = function from(value, encodingOrOffset, length) {
    if (typeof value === 'string') {
      const encoding = encodingOf(encodingOrOffset);
      return fromBytes(stringBytes(value, encoding));
    }
    if (typeof value === 'object' && value !== null) {
      if (value instanceof ArrayBuffer || typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) {
        const offset = encodingOrOffset === undefined ? 0 : +encodingOrOffset || 0;
        if (offset > value.byteLength) throw codeError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"offset" is outside of buffer bounds');
        const max = value.byteLength - offset;
        let size = length === undefined ? max : +length || 0;
        if (size > max) throw codeError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', '"length" is outside of buffer bounds');
        if (size < 0) size = 0;
        return new FastBuffer(value, offset, size);
      }
      const valueOf = value.valueOf && value.valueOf();
      if (valueOf != null && valueOf !== value && (typeof valueOf === 'string' || typeof valueOf === 'object')) {
        return Buffer.from(valueOf, encodingOrOffset, length);
      }
      if (ArrayBuffer.isView(value) || typeof value.length === 'number' || Array.isArray(value)) {
        if (ArrayBuffer.isView(value) && !(value instanceof Uint8Array)) {
          const array = new FastBuffer(value.length);
          for (let i = 0; i < value.length; i++) array[i] = value[i];
          return array;
        }
        if (typeof value.length !== 'number') return new FastBuffer(0);
        const array = new FastBuffer(value.length);
        for (let i = 0; i < value.length; i++) array[i] = value[i];
        return array;
      }
      if (value.type === 'Buffer' && Array.isArray(value.data)) return Buffer.from(value.data);
      if (typeof value[Symbol.toPrimitive] === 'function') {
        const primitive = value[Symbol.toPrimitive]('string');
        if (typeof primitive === 'string') return Buffer.from(primitive, encodingOrOffset);
      }
    }
    throw codeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The first argument must be of type string or an instance of'
      + ' Buffer, ArrayBuffer, or Array or an Array-like Object.' + received(value));
  };
  Buffer.of = function of(...items) {
    return fromBytes(items);
  };
  Buffer.alloc = function alloc(size, fill, encoding) {
    checkSize(size);
    const buffer = new FastBuffer(size);
    if (fill !== undefined && fill !== 0 && size > 0) buffer.fill(fill, 0, buffer.length, encoding);
    return buffer;
  };
  Buffer.allocUnsafe = function allocUnsafe(size) {
    checkSize(size);
    return new FastBuffer(size);
  };
  Buffer.allocUnsafeSlow = function allocUnsafeSlow(size) {
    checkSize(size);
    return new FastBuffer(size);
  };
  Buffer.isBuffer = function isBuffer(b) {
    return b instanceof Buffer;
  };
  Buffer.isEncoding = function isEncoding(encoding) {
    return typeof encoding === 'string' && encoding.length !== 0 && normalizeEncoding(encoding) !== undefined;
  };
  Buffer.byteLength = function byteLength(string, encoding) {
    if (typeof string !== 'string') {
      if (ArrayBuffer.isView(string) || string instanceof ArrayBuffer) return string.byteLength;
      throw argType('string', 'of type string or an instance of Buffer or ArrayBuffer', string);
    }
    const normalized = normalizeEncoding(encoding) || 'utf8';
    if (normalized === 'base64' || normalized === 'base64url') {
      let n = string.length;
      if (n > 0 && string.charCodeAt(n - 1) === 0x3d) n--;
      if (n > 1 && string.charCodeAt(n - 1) === 0x3d) n--;
      return (n * 3) >>> 2;
    }
    if (normalized === 'hex') return string.length >>> 1;
    if (normalized === 'latin1' || normalized === 'ascii') return string.length;
    if (normalized === 'utf16le') return string.length * 2;
    return utf8Bytes(string).length;
  };
  const isUint8 = value => value instanceof Uint8Array;
  Buffer.compare = function compare(buf1, buf2) {
    if (!isUint8(buf1)) throw argType('buf1', 'an instance of Buffer or Uint8Array', buf1);
    if (!isUint8(buf2)) throw argType('buf2', 'an instance of Buffer or Uint8Array', buf2);
    return compareBytes(buf1, 0, buf1.length, buf2, 0, buf2.length);
  };
  function compareBytes(a, aStart, aEnd, b, bStart, bEnd) {
    const n = Math.min(aEnd - aStart, bEnd - bStart);
    for (let i = 0; i < n; i++) {
      if (a[aStart + i] !== b[bStart + i]) return a[aStart + i] < b[bStart + i] ? -1 : 1;
    }
    const left = aEnd - aStart;
    const right = bEnd - bStart;
    return left < right ? -1 : left > right ? 1 : 0;
  }
  Buffer.concat = function concat(list, length) {
    if (!Array.isArray(list)) throw argType('list', 'an instance of Array', list);
    if (list.length === 0) return new FastBuffer(0);
    if (length === undefined) {
      length = 0;
      for (let i = 0; i < list.length; i++) {
        if (list[i].length) length += list[i].length;
      }
    } else if (typeof length !== 'number') {
      throw argType('length', 'of type number', length);
    }
    const buffer = Buffer.allocUnsafe(length);
    let pos = 0;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!isUint8(item)) throw argType('list[' + i + ']', 'an instance of Buffer or Uint8Array', item);
      const take = Math.min(item.length, length - pos);
      buffer.set(take === item.length ? item : item.subarray(0, take), pos);
      pos += take;
      if (pos >= length) break;
    }
    if (pos < length) buffer.fill(0, pos, length);
    return buffer;
  };
  const proto = Buffer.prototype;
  proto.toString = function toString(encoding, start, end) {
    if (arguments.length === 0) return utf8Text(this, 0, this.length);
    const len = this.length;
    if (start <= 0) start = 0;
    else if (start >= len) return '';
    else start = Math.trunc(start) || 0;
    if (end === undefined || end > len) end = len;
    else end = Math.trunc(end) || 0;
    if (end <= start) return '';
    return bytesText(this, encodingOf(encoding), start, end);
  };
  proto.toLocaleString = proto.toString;
  proto.equals = function equals(otherBuffer) {
    if (!isUint8(otherBuffer)) throw argType('otherBuffer', 'an instance of Buffer or Uint8Array', otherBuffer);
    if (this === otherBuffer) return true;
    return this.byteLength === otherBuffer.byteLength && compareBytes(this, 0, this.length, otherBuffer, 0, otherBuffer.length) === 0;
  };
  proto.compare = function compare(target, targetStart = 0, targetEnd = target.length, sourceStart = 0, sourceEnd = this.length) {
    if (!isUint8(target)) throw argType('target', 'an instance of Buffer or Uint8Array', target);
    return compareBytes(this, sourceStart, sourceEnd, target, targetStart, targetEnd);
  };
  proto.copy = function copy(target, targetStart, sourceStart, sourceEnd) {
    if (!isUint8(target)) throw argType('target', 'an instance of Buffer or Uint8Array', target);
    targetStart = targetStart === undefined ? 0 : Math.trunc(+targetStart) || 0;
    sourceStart = sourceStart === undefined ? 0 : Math.trunc(+sourceStart) || 0;
    sourceEnd = sourceEnd === undefined ? this.length : Math.trunc(+sourceEnd) || 0;
    if (targetStart < 0) throw outOfRange('targetStart', '>= 0', targetStart);
    if (sourceStart < 0 || sourceStart > this.length) throw outOfRange('sourceStart', '>= 0 && <= ' + this.length, sourceStart);
    if (sourceEnd < 0) throw outOfRange('sourceEnd', '>= 0', sourceEnd);
    if (targetStart >= target.length || sourceStart >= sourceEnd) return 0;
    if (sourceEnd > this.length) sourceEnd = this.length;
    const n = Math.min(sourceEnd - sourceStart, target.length - targetStart);
    target.set(this.subarray(sourceStart, sourceStart + n), targetStart);
    return n;
  };
  proto.slice = function slice(start, end) {
    const len = this.length;
    start = start === undefined ? 0 : Math.trunc(+start) || 0;
    end = end === undefined ? len : Math.trunc(+end) || 0;
    if (start < 0) start = Math.max(len + start, 0);
    else if (start > len) start = len;
    if (end < 0) end = Math.max(len + end, 0);
    else if (end > len) end = len;
    if (end < start) end = start;
    return new FastBuffer(this.buffer, this.byteOffset + start, end - start);
  };
  proto.subarray = proto.slice;
  proto.toJSON = function toJSON() {
    return { type: 'Buffer', data: Array.from(this) };
  };
  proto.write = function write(string, offset, length, encoding) {
    if (typeof string !== 'string') throw argType('argument', 'of type string', string);
    if (offset === undefined) return writeString(this, string, 0, this.length, 'utf8');
    if (length === undefined && typeof offset === 'string') return writeString(this, string, 0, this.length, offset);
    offset = +offset || 0;
    if (offset < 0 || offset > this.length) throw outOfRange('offset', '>= 0 && <= ' + this.length, offset);
    const remaining = this.length - offset;
    if (length === undefined) return writeString(this, string, offset, remaining, 'utf8');
    if (typeof length === 'string') return writeString(this, string, offset, remaining, length);
    length = Math.min(+length || 0, remaining);
    return writeString(this, string, offset, length, encoding);
  };
  function writeString(buffer, string, offset, length, encoding) {
    const normalized = encodingOf(encoding);
    let bytes = stringBytes(string, normalized);
    if (normalized === 'utf8' && bytes.length > length) {
      // Only whole characters are written.
      let end = length;
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
      bytes = bytes.slice(0, end);
    } else if (normalized === 'utf16le') {
      bytes = bytes.slice(0, length - length % 2);
    } else {
      bytes = bytes.slice(0, length);
    }
    buffer.set(bytes, offset);
    return bytes.length;
  }
  proto.fill = function fill(value, offset, end, encoding) {
    if (typeof offset === 'string') {
      encoding = offset;
      offset = 0;
      end = this.length;
    } else if (typeof end === 'string') {
      encoding = end;
      end = this.length;
    }
    offset = offset === undefined ? 0 : offset;
    end = end === undefined ? this.length : end;
    if (offset < 0 || offset > this.length) throw outOfRange('offset', '>= 0 && <= ' + this.length, offset);
    if (end < 0 || end > this.length) throw outOfRange('end', '>= 0 && <= ' + this.length, end);
    if (end <= offset) return this;
    let bytes;
    if (typeof value === 'number') {
      Uint8Array.prototype.fill.call(this, value & 255, offset, end);
      return this;
    } else if (typeof value === 'boolean') {
      Uint8Array.prototype.fill.call(this, +value, offset, end);
      return this;
    } else if (typeof value === 'string') {
      bytes = stringBytes(value, encodingOf(encoding));
      if (bytes.length === 0) {
        if (value.length === 0) {
          Uint8Array.prototype.fill.call(this, 0, offset, end);
          return this;
        }
        throw codeError(TypeError, 'ERR_INVALID_ARG_VALUE', "The argument 'value' is invalid. Received '" + value + "'");
      }
    } else if (isUint8(value)) {
      bytes = value;
    } else {
      Uint8Array.prototype.fill.call(this, 0, offset, end);
      return this;
    }
    for (let i = offset, j = 0; i < end; i++, j = (j + 1) % bytes.length) this[i] = bytes[j];
    return this;
  };
  function search(buffer, value, byteOffset, encoding, last) {
    if (typeof byteOffset === 'string') {
      encoding = byteOffset;
      byteOffset = undefined;
    }
    let needle;
    if (typeof value === 'number') needle = [value & 255];
    else if (typeof value === 'string') needle = stringBytes(value, encodingOf(encoding));
    else if (isUint8(value)) needle = value;
    else throw argType('value', 'one of type number or string or an instance of Buffer or Uint8Array', value);
    const len = buffer.length;
    let from = byteOffset === undefined ? (last ? len : 0) : +byteOffset;
    if (Number.isNaN(from)) from = last ? len : 0;
    from = Math.trunc(from);
    if (from < 0) from += len;
    if (last) {
      if (from < 0) return -1;
      for (let i = Math.min(from, len - needle.length); i >= 0; i--) {
        let found = true;
        for (let j = 0; j < needle.length; j++) if (buffer[i + j] !== needle[j]) { found = false; break; }
        if (found) return i;
      }
      return -1;
    }
    if (from < 0) from = 0;
    if (needle.length === 0) return from <= len ? from : len;
    for (let i = from; i + needle.length <= len; i++) {
      let found = true;
      for (let j = 0; j < needle.length; j++) if (buffer[i + j] !== needle[j]) { found = false; break; }
      if (found) return i;
    }
    return -1;
  }
  proto.indexOf = function indexOf(value, byteOffset, encoding) {
    return search(this, value, byteOffset, encoding, false);
  };
  proto.lastIndexOf = function lastIndexOf(value, byteOffset, encoding) {
    return search(this, value, byteOffset, encoding, true);
  };
  proto.includes = function includes(value, byteOffset, encoding) {
    return this.indexOf(value, byteOffset, encoding) !== -1;
  };
  function checkOffset(buffer, offset, size) {
    if (offset === undefined) offset = 0;
    if (typeof offset !== 'number') throw argType('offset', 'of type number', offset);
    if (!Number.isInteger(offset)) throw outOfRange('offset', 'an integer', offset);
    const max = buffer.length - size;
    if (max < 0) throw codeError(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', 'Attempt to access memory outside buffer bounds');
    if (offset < 0 || offset > max) throw outOfRange('offset', '>= 0 and <= ' + max, offset);
    return offset;
  }
  const view = buffer => new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const numeric = [
    ['UInt8', 1, 'getUint8', 'setUint8', 0, 255], ['UInt16', 2, 'getUint16', 'setUint16', 0, 65535],
    ['UInt32', 4, 'getUint32', 'setUint32', 0, 4294967295], ['Int8', 1, 'getInt8', 'setInt8', -128, 127],
    ['Int16', 2, 'getInt16', 'setInt16', -32768, 32767], ['Int32', 4, 'getInt32', 'setInt32', -2147483648, 2147483647],
    ['Float', 4, 'getFloat32', 'setFloat32'], ['Double', 8, 'getFloat64', 'setFloat64'],
  ];
  for (const [name, size, get, set, min, max] of numeric) {
    for (const endian of size === 1 ? [''] : ['LE', 'BE']) {
      const little = endian === 'LE';
      const read = function (offset) {
        offset = checkOffset(this, offset, size);
        return view(this)[get](offset, little);
      };
      const write = function (value, offset) {
        offset = checkOffset(this, offset, size);
        if (min !== undefined) {
          if (typeof value !== 'number') value = +value;
          if (value > max || value < min) throw outOfRange('value', '>= ' + min + ' and <= ' + max, value);
        }
        view(this)[set](offset, value, little);
        return offset + size;
      };
      proto['read' + name + endian] = read;
      proto['write' + name + endian] = write;
      if (name.startsWith('UInt')) {
        proto['readUint' + name.slice(4) + endian] = read;
        proto['writeUint' + name.slice(4) + endian] = write;
      }
    }
  }
  for (const [size, method] of [[2, 'swap16'], [4, 'swap32'], [8, 'swap64']]) {
    proto[method] = function () {
      if (this.length % size !== 0) {
        throw codeError(RangeError, 'ERR_INVALID_BUFFER_SIZE', 'Buffer size must be a multiple of ' + size * 8 + '-bits');
      }
      for (let i = 0; i < this.length; i += size) {
        for (let j = 0; j < size / 2; j++) {
          const t = this[i + j];
          this[i + j] = this[i + size - 1 - j];
          this[i + size - 1 - j] = t;
        }
      }
      return this;
    };
  }
  Object.defineProperty(proto, 'parent', { enumerable: true, configurable: true, get() { return this.buffer; } });
  Object.defineProperty(proto, 'offset', { enumerable: true, configurable: true, get() { return this.byteOffset; } });
  for (const encoding of ['ascii', 'base64', 'base64url', 'latin1', 'hex', 'ucs2', 'utf8']) {
    proto[encoding + 'Slice'] = function (start = 0, end = this.length) {
      return bytesText(this, encodingOf(encoding), start, end);
    };
    proto[encoding + 'Write'] = function (string, offset = 0, length = this.length - offset) {
      return writeString(this, string, offset, length, encoding);
    };
  }
  fill(proto, 'buffer', ['readBigUInt64LE', 'readBigUInt64BE', 'readBigUint64LE', 'readBigUint64BE', 'readBigInt64LE',
    'readBigInt64BE', 'writeBigUInt64LE', 'writeBigUInt64BE', 'writeBigUint64LE', 'writeBigUint64BE', 'writeBigInt64LE',
    'writeBigInt64BE', 'readUIntLE', 'readUIntBE', 'readUintLE', 'readUintBE', 'readIntLE', 'readIntBE', 'writeUIntLE',
    'writeUIntBE', 'writeUintLE', 'writeUintBE', 'writeIntLE', 'writeIntBE', 'inspect'], {});
  fill(Buffer, 'buffer', ['copyBytesFrom'], {});
  const bufferModule = fill({}, 'buffer', ['Buffer', 'SlowBuffer', 'transcode', 'isUtf8', 'isAscii', 'kMaxLength',
    'kStringMaxLength', 'btoa', 'atob', 'constants', 'INSPECT_MAX_BYTES', 'Blob', 'resolveObjectURL', 'File'], {
    Buffer, kMaxLength, kStringMaxLength: 536870888, INSPECT_MAX_BYTES: 50,
    constants: { MAX_LENGTH: kMaxLength, MAX_STRING_LENGTH: 536870888 },
  });

  // ---- timers, process.nextTick -------------------------------------------------------------
  // Timers and immediates run on the event loop of the Rust program (its virtual clock); the
  // next-tick queue runs before the promise jobs at every microtask checkpoint, as in Node.js.
  const tasks = new Map();
  let nextTask = 1;
  class Timeout {
    constructor(callback, delay, args, repeat) {
      delay *= 1;
      if (!(delay >= 1 && delay <= 2147483647)) delay = 1;
      this._idleTimeout = delay;
      this._onTimeout = callback;
      this._timerArgs = args;
      this._repeat = repeat ? delay : null;
      this._destroyed = false;
      this._id = nextTask++;
      this._ref = true;
      this._rust = undefined;
      tasks.set(this._id, this);
      this._arm();
    }
    _arm() {
      this._rust = native.timer(this._id, this._idleTimeout, !this._ref);
    }
    _run() {
      if (this._destroyed) return;
      if (!this._repeat) {
        this._destroyed = true;
        tasks.delete(this._id);
      }
      try {
        Reflect.apply(this._onTimeout, this, this._timerArgs);
      } finally {
        if (this._repeat && !this._destroyed) this._arm();
      }
    }
    refresh() {
      if (!this._destroyed) {
        native.clearTimer(this._rust);
        this._arm();
      }
      return this;
    }
    unref() {
      this._ref = false;
      if (!this._destroyed) native.timerRef(this._rust, false);
      return this;
    }
    ref() {
      this._ref = true;
      if (!this._destroyed) native.timerRef(this._rust, true);
      return this;
    }
    hasRef() {
      return this._ref;
    }
    close() {
      clearTimeout(this);
      return this;
    }
    [Symbol.toPrimitive]() {
      return this._id;
    }
  }
  class Immediate {
    constructor(callback, args) {
      this._onImmediate = callback;
      this._argv = args;
      this._destroyed = false;
      this._id = nextTask++;
      tasks.set(this._id, this);
      this._rust = native.immediate(this._id);
    }
    _run() {
      if (this._destroyed) return;
      this._destroyed = true;
      tasks.delete(this._id);
      Reflect.apply(this._onImmediate, this, this._argv);
    }
    ref() { return this; }
    unref() { return unavailable('timers', 'immediate.unref'); }
    hasRef() { return true; }
  }
  function setTimeout(callback, after, ...args) {
    checkFunction(callback, 'callback');
    return new Timeout(callback, after, args, false);
  }
  function setInterval(callback, repeat, ...args) {
    checkFunction(callback, 'callback');
    return new Timeout(callback, repeat, args, true);
  }
  function clearTimeout(timer) {
    if (timer && timer._onTimeout) {
      if (!timer._destroyed) {
        timer._destroyed = true;
        tasks.delete(timer._id);
        native.clearTimer(timer._rust);
      }
      return;
    }
    if (typeof timer === 'number' || typeof timer === 'string') {
      const found = tasks.get(+timer);
      if (found instanceof Timeout) clearTimeout(found);
    }
  }
  function setImmediate(callback, ...args) {
    checkFunction(callback, 'callback');
    return new Immediate(callback, args);
  }
  function clearImmediate(immediate) {
    if (!immediate || immediate._destroyed || !(immediate instanceof Immediate)) return;
    immediate._destroyed = true;
    tasks.delete(immediate._id);
    native.clearImmediate(immediate._rust);
  }
  host.runTask = id => {
    const task = tasks.get(id);
    if (task) task._run();
  };
  const ticks = [];
  function nextTick(callback, ...args) {
    checkFunction(callback, 'callback');
    if (process._exiting) return;
    ticks.push({ callback, args });
  }
  host.runTicks = () => {
    while (ticks.length) {
      const tock = ticks.shift();
      Reflect.apply(tock.callback, undefined, tock.args);
    }
  };
  host.hasTicks = () => ticks.length > 0;
  const timers = fill({}, 'timers', ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval',
    'clearInterval', 'promises'], { setTimeout, clearTimeout, setImmediate, clearImmediate, setInterval,
    clearInterval: clearTimeout }, new Set(['promises']));

  // ---- process ------------------------------------------------------------------------------
  const warned = new Set();
  let traceHint = false;
  const process = {};
  const processProvided = {
    version: 'v24.14.1',
    versions: { node: '24.14.1' },
    arch: native.arch,
    platform: native.platform,
    env: native.env(),
    pid: native.pid,
    exitCode: undefined,
    _exiting: false,
    nextTick,
    cwd: () => native.cwd(),
    emitWarning(warning, type, code) {
      let name = 'Warning';
      if (type !== null && typeof type === 'object' && !Array.isArray(type)) {
        code = type.code;
        type = type.type;
      }
      if (typeof type === 'string') name = type;
      if (typeof warning === 'string') {
        warning = new Error(warning);
        warning.name = name;
        if (code !== undefined) warning.code = code;
      } else if (!(warning instanceof Error)) {
        throw argType('warning', 'of type string or an instance of Error', warning);
      }
      if (warning.name === 'DeprecationWarning' && process.noDeprecation) return;
      const key = warning.name + ':' + warning.message + ':' + warning.code;
      if (warning.name === 'DeprecationWarning' && warned.has(key)) return;
      warned.add(key);
      let text = '(node:' + native.pid + ') ' + (warning.code ? '[' + warning.code + '] ' : '') + warning.name + ': '
        + warning.message;
      if (!traceHint) {
        traceHint = true;
        text += '\n(Use `node --trace-' + (warning.name === 'DeprecationWarning' ? 'deprecation' : 'warnings')
          + ' ...` to show where the warning was created)';
      }
      native.write(2, text + '\n');
    },
    stdout: { fd: 1, write(chunk) { native.write(1, String(chunk)); return true; } },
    stderr: { fd: 2, write(chunk) { native.write(2, String(chunk)); return true; } },
  };
  fill(process, 'process', ['version', 'versions', 'arch', 'platform', 'release', '_rawDebug', 'moduleLoadList', 'binding',
    '_linkedBinding', '_events', '_eventsCount', '_maxListeners', 'domain', '_exiting', 'exitCode', 'config', 'dlopen',
    'uptime', '_getActiveRequests', '_getActiveHandles', 'getActiveResourcesInfo', 'reallyExit', '_kill', 'loadEnvFile',
    'cpuUsage', 'threadCpuUsage', 'resourceUsage', 'memoryUsage', 'constrainedMemory', 'availableMemory', 'kill', 'exit',
    'execve', 'ref', 'unref', 'finalization', 'hrtime', 'openStdin', 'allowedNodeEnvironmentFlags', 'features',
    '_fatalException', 'setUncaughtExceptionCaptureCallback', 'hasUncaughtExceptionCaptureCallback', 'emitWarning',
    'nextTick', '_tickCallback', 'sourceMapsEnabled', 'setSourceMapsEnabled', 'getBuiltinModule', '_debugProcess',
    '_debugEnd', '_startProfilerIdleNotifier', '_stopProfilerIdleNotifier', 'stdout', 'stdin', 'stderr', 'abort', 'umask',
    'chdir', 'cwd', 'env', 'title', 'argv', 'execArgv', 'pid', 'ppid', 'execPath', 'debugPort', 'argv0', '_eval',
    '_preload_modules', 'report'], processProvided, new Set(['release', 'moduleLoadList', '_events', '_eventsCount',
    '_maxListeners', 'domain', 'config', 'finalization', 'allowedNodeEnvironmentFlags', 'features', 'sourceMapsEnabled',
    'stdin', 'title', 'argv', 'execArgv', 'ppid', 'execPath', 'debugPort', 'argv0', '_preload_modules', 'report']));
  for (const key of ['on', 'once', 'addListener', 'prependListener', 'off', 'removeListener', 'emit', 'listeners']) {
    process[key] = stub('process', 'process.' + key);
  }
  Object.defineProperty(process, Symbol.toStringTag, { value: 'process', writable: false, enumerable: false, configurable: true });

  // ---- stream (the legacy Stream base class; the stream classes are not provided) ------------
  function Stream(opts) {
    EventEmitter.call(this, opts);
  }
  inherits(Stream, EventEmitter);
  Stream.prototype.pipe = stub('stream', 'stream.Stream.prototype.pipe');
  Stream.Stream = Stream;
  fill(Stream, 'stream', ['isDestroyed', 'isDisturbed', 'isErrored', 'isReadable', 'isWritable', 'Readable', 'Writable',
    'Duplex', 'Transform', 'PassThrough', 'duplexPair', 'pipeline', 'addAbortSignal', 'finished', 'destroy', 'compose',
    'setDefaultHighWaterMark', 'getDefaultHighWaterMark', 'promises', 'Stream', '_isArrayBufferView', '_isUint8Array',
    '_uint8ArrayToBuffer'], {}, new Set(['promises']));

  const modules = new Map([
    ['events', EventEmitter], ['util', util], ['buffer', bufferModule], ['timers', timers], ['process', process],
    ['stream', Stream],
  ]);
  host.nodeModule = name => modules.get(name);

  // ---- TextEncoder / TextDecoder (UTF-8; other encodings fail closed) ------------------------
  class TextEncoder {
    get encoding() {
      return 'utf-8';
    }
    encode(input = '') {
      return new Uint8Array(utf8Bytes(String(input)));
    }
    encodeInto(source, destination) {
      if (!(destination instanceof Uint8Array)) throw argType('dest', 'an instance of Uint8Array', destination);
      const text = String(source);
      let read = 0;
      let written = 0;
      for (const char of text) {
        const bytes = utf8Bytes(char);
        if (written + bytes.length > destination.length) break;
        destination.set(bytes, written);
        written += bytes.length;
        read += char.length;
      }
      return { read, written };
    }
  }
  const UTF8_LABELS = ['unicode-1-1-utf-8', 'unicode11utf8', 'unicode20utf8', 'utf-8', 'utf8', 'x-unicode20utf8'];
  class TextDecoder {
    #fatal;
    #ignoreBOM;
    constructor(label = 'utf-8', options = {}) {
      const name = String(label).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase();
      if (!UTF8_LABELS.includes(name)) {
        throw new Error(`TextDecoder for the ${JSON.stringify(String(label))} encoding is not available to interop packages (only utf-8 is)`);
      }
      this.#fatal = Boolean(options?.fatal);
      this.#ignoreBOM = Boolean(options?.ignoreBOM);
    }
    get encoding() {
      return 'utf-8';
    }
    get fatal() {
      return this.#fatal;
    }
    get ignoreBOM() {
      return this.#ignoreBOM;
    }
    decode(input, options = {}) {
      if (options?.stream) throw new Error('TextDecoder streaming is not available to interop packages');
      let bytes;
      if (input === undefined) bytes = new Uint8Array(0);
      else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
      else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      else throw argType('input', 'an instance of ArrayBuffer or ArrayBufferView', input);
      const start = !this.#ignoreBOM && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
      return utf8Text(bytes, start, bytes.length, this.#fatal);
    }
  }

  // ---- globals ------------------------------------------------------------------------------
  const globals = {
    global: globalThis, process, Buffer, setTimeout, clearTimeout, setInterval, clearInterval: clearTimeout,
    setImmediate, clearImmediate, TextEncoder, TextDecoder,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, enumerable: false, configurable: true });
  }
  host.formatArgs = format;
})
