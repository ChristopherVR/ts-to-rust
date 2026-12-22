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
        shown = inspector().inspect(er);
      } catch {
        shown = er;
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
    if (debugEnabled(set)) {
      const name = String(set).toUpperCase();
      const logger = (...args) => native.write(2, name + ' ' + native.pid + ': ' + formatWithOptions({ colors: false }, ...args) + '\n');
      Object.defineProperty(logger, 'enabled', { get: () => true, configurable: true, enumerable: true });
      if (typeof cb === 'function') cb(logger);
      return logger;
    }
    const logger = function () {};
    Object.defineProperty(logger, 'enabled', { get: () => false, configurable: true, enumerable: true });
    return logger;
  }
  const debugEnabled = set => {
    const flags = process.env.NODE_DEBUG;
    return typeof flags === 'string' && flags.split(/[\s,]+/).some(flag => flag.toUpperCase() === String(set).toUpperCase());
  };
  // util.inspect, util.format and util.formatWithOptions are Node.js's own
  // (lib/internal/util/inspect.js, node/inspect.js), loaded on first use.
  let nodeInspect;
  const inspector = () => nodeInspect ??= loadNodeInspect();
  const format = (...args) => inspector().format(...args);
  const formatWithOptions = (...args) => inspector().formatWithOptions(...args);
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
    debug: debuglog, debuglog, deprecate, format, formatWithOptions, inherits, isArray: Array.isArray, promisify,
    stripVTControlCharacters: text => inspector().stripVTControlCharacters(text),
    _extend(target, source) {
      if (source === null || typeof source !== 'object') return target;
      const keys = Object.keys(source);
      let i = keys.length;
      while (i--) target[keys[i]] = source[keys[i]];
      return target;
    },
  }, new Set(['types']));
  let utilTypesMemo;
  Object.defineProperty(util, 'types', { get: () => utilTypesMemo ??= utilTypes(), enumerable: true, configurable: true });
  Object.defineProperty(util, 'inspect', { get: () => inspector().inspect, enumerable: true, configurable: true });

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
        throw invalidData('utf-8');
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
  proto.hexSlice = function hexSlice(start = 0, end = this.length) {
    return bytesText(this, 'hex', start, end);
  };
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
    'writeUIntBE', 'writeUintLE', 'writeUintBE', 'writeIntLE', 'writeIntBE'], {});
  // How util.inspect shows a Buffer (lib/buffer.js).
  let INSPECT_MAX_BYTES = 50;
  proto[Symbol.for('nodejs.util.inspect.custom')] = function inspect(recurseTimes, ctx) {
    const max = INSPECT_MAX_BYTES;
    const actualMax = Math.min(max, this.length);
    const remaining = this.length - max;
    let str = this.hexSlice(0, actualMax).replace(/(.{2})/g, '$1 ').trim();
    if (remaining > 0) str += ` ... ${remaining} more byte${remaining > 1 ? 's' : ''}`;
    if (ctx) {
      let extras = false;
      const obj = { __proto__: null };
      for (const key of Reflect.ownKeys(this)) {
        if (typeof key === 'string' && /^(?:0|[1-9][0-9]*)$/.test(key)) continue;
        if (!ctx.showHidden && !Object.prototype.propertyIsEnumerable.call(this, key)) continue;
        extras = true;
        obj[key] = this[key];
      }
      if (extras) {
        if (this.length !== 0) str += ', ';
        str += inspector().inspect(obj, { ...ctx, breakLength: Infinity, compact: true }).slice(27, -2);
      }
    }
    let constructorName = 'Buffer';
    try {
      const { constructor } = this;
      if (typeof constructor === 'function' && Object.prototype.hasOwnProperty.call(constructor, 'name')) {
        constructorName = constructor.name;
      }
    } catch { /* as Node.js */ }
    return `<${constructorName} ${str}>`;
  };
  proto.inspect = proto[Symbol.for('nodejs.util.inspect.custom')];
  fill(Buffer, 'buffer', ['copyBytesFrom'], {});
  const bufferModule = fill({}, 'buffer', ['Buffer', 'SlowBuffer', 'transcode', 'isUtf8', 'isAscii', 'kMaxLength',
    'kStringMaxLength', 'btoa', 'atob', 'constants', 'INSPECT_MAX_BYTES', 'Blob', 'resolveObjectURL', 'File'], {
    Buffer, kMaxLength, kStringMaxLength: 536870888,
    constants: { MAX_LENGTH: kMaxLength, MAX_STRING_LENGTH: 536870888 },
  }, new Set(['INSPECT_MAX_BYTES']));
  Object.defineProperty(bufferModule, 'INSPECT_MAX_BYTES', {
    get: () => INSPECT_MAX_BYTES,
    set(value) {
      if (typeof value !== 'number') throw argType('INSPECT_MAX_BYTES', 'of type number', value);
      if (!(value >= 0)) throw codeError(RangeError, 'ERR_OUT_OF_RANGE',
        `The value of "INSPECT_MAX_BYTES" is out of range. It must be >= 0. Received ${value}`);
      INSPECT_MAX_BYTES = value;
    },
    enumerable: true,
    configurable: true,
  });

  // ---- timers, process.nextTick -------------------------------------------------------------
  // Timers and immediates run on the event loop of the Rust program, in its timer lists; the
  // next-tick queue runs before the promise jobs at every microtask checkpoint, as in Node.js.
  const tasks = new Map();
  let nextTask = 1;
  class Timeout {
    constructor(callback, delay, args, repeat) {
      // The program's timers coerce a delay outside 1 to 2^31 - 1 to 1 and warn as Node.js
      // does: the first arming passes the delay as it was given.
      delay *= 1;
      this._idleTimeout = delay >= 1 && delay <= 2147483647 ? delay : 1;
      this._onTimeout = callback;
      this._timerArgs = args;
      this._repeat = repeat ? delay : null;
      this._destroyed = false;
      this._id = nextTask++;
      this._ref = true;
      this._rust = undefined;
      tasks.set(this._id, this);
      this._arm(delay);
    }
    _arm(delay = this._idleTimeout, again = false) {
      this._rust = native.timer(this._id, delay, !this._ref, again);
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
        // Counted from when this run started; a `refresh()` during the run armed it already.
        if (this._repeat && !this._destroyed) {
          native.clearTimer(this._rust);
          this._arm(this._idleTimeout, true);
        }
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
    if (!task) return;
    try {
      task._run();
    } catch (error) {
      if (!host.uncaught(error, 'uncaughtException')) throw error;
    }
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
      if (warning.name === 'DeprecationWarning') {
        if (process.noDeprecation) return;
        if (process.throwDeprecation) throw warning;
      }
      // As Node.js: the 'warning' event is emitted on the next tick.
      nextTick(() => process.emit('warning', warning));
    },
    stdout: { fd: 1, write(chunk) { native.write(1, String(chunk)); return true; } },
    stderr: { fd: 2, write(chunk) { native.write(2, String(chunk)); return true; } },
  };
  fill(process, 'process', ['version', 'versions', 'arch', 'platform', 'release', '_rawDebug', 'moduleLoadList', 'binding',
    '_linkedBinding', 'domain', '_exiting', 'exitCode', 'config', 'dlopen',
    'uptime', '_getActiveRequests', '_getActiveHandles', 'getActiveResourcesInfo', 'reallyExit', '_kill', 'loadEnvFile',
    'cpuUsage', 'threadCpuUsage', 'resourceUsage', 'memoryUsage', 'constrainedMemory', 'availableMemory', 'kill', 'exit',
    'execve', 'ref', 'unref', 'finalization', 'hrtime', 'openStdin', 'allowedNodeEnvironmentFlags', 'features',
    '_fatalException', 'setUncaughtExceptionCaptureCallback', 'hasUncaughtExceptionCaptureCallback', 'emitWarning',
    'nextTick', '_tickCallback', 'sourceMapsEnabled', 'setSourceMapsEnabled', 'getBuiltinModule', '_debugProcess',
    '_debugEnd', '_startProfilerIdleNotifier', '_stopProfilerIdleNotifier', 'stdout', 'stdin', 'stderr', 'abort', 'umask',
    'chdir', 'cwd', 'env', 'title', 'argv', 'execArgv', 'pid', 'ppid', 'execPath', 'debugPort', 'argv0', '_eval',
    '_preload_modules', 'report'], processProvided, new Set(['release', 'moduleLoadList', 'domain', 'config', 'finalization', 'allowedNodeEnvironmentFlags', 'features', 'sourceMapsEnabled',
    'stdin', 'title', 'argv', 'execArgv', 'ppid', 'execPath', 'debugPort', 'argv0', '_preload_modules', 'report']));
  // process is an EventEmitter. Node.js's own 'warning' listener prints warnings; a listener
  // for 'uncaughtException' or 'unhandledRejection' is called instead of ending the program.
  // 'exit' and 'beforeExit' are not emitted (the program, not the package, decides when it ends).
  Object.setPrototypeOf(process, EventEmitter.prototype);
  EventEmitter.call(process);
  process.on('warning', warning => {
    if (!(warning instanceof Error)) return;
    const deprecation = warning.name === 'DeprecationWarning';
    if (deprecation && process.noDeprecation) return;
    let text = '(node:' + native.pid + ') ' + (warning.code ? '[' + warning.code + '] ' : '') + warning.toString();
    if (!traceHint) {
      traceHint = true;
      text += '\n(Use `node --trace-' + (deprecation ? 'deprecation' : 'warnings') + ' ...` to show where the warning was created)';
    }
    native.write(2, text + '\n');
  });
  // The program's end ('beforeExit' and 'exit', with process.exitCode). The engine serves the
  // program's later calls, so process._exiting is cleared again after 'exit'.
  host.lifecycle = event => {
    const code = process.exitCode ?? 0;
    if (event === 'exit') {
      process._exiting = true;
      try {
        process.emit('exit', code);
      } finally {
        process._exiting = false;
      }
    } else {
      process.emit(event, code);
    }
  };
  host.uncaught = (error, origin) => process.emit('uncaughtException', error, origin);
  host.unhandledRejection = (reason, promise) => process.emit('unhandledRejection', reason, promise);
  Object.defineProperty(process, Symbol.toStringTag, { value: 'process', writable: false, enumerable: false, configurable: true });

  // ---- string_decoder: Node.js 24's (lib/string_decoder.js and src/string_decoder.cc, the
  // native decoder written in JavaScript on Buffer#toString; MIT, see THIRD_PARTY_NOTICES.md) ---
  const stringDecoder = (() => {
  const kSize = 7; // 4 incomplete bytes, missing, buffered, encoding
  const kMissing = 4, kBuffered = 5;
  const state = Symbol('kNativeDecoder');
  const make = (bytes, encoding) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString(encoding);
  function StringDecoder(encoding) {
    this.encoding = normalizeEncoding(encoding);
    if (this.encoding === undefined) throw codeError(TypeError, 'ERR_UNKNOWN_ENCODING', 'Unknown encoding: ' + encoding);
    this[state] = Buffer.alloc(kSize);
  }
  function decode(self, data) {
    const s = self[state];
    const enc = self.encoding;
    if (enc !== 'utf8' && enc !== 'utf16le' && enc !== 'base64' && enc !== 'base64url') return make(data, enc);
    let prepend;
    let body;
    let nread = data.length;
    if (s[kMissing] > 0) {
      if (enc === 'utf8') {
        for (let i = 0; i < nread && i < s[kMissing]; ++i) {
          if ((data[i] & 0xc0) !== 0x80) {
            s[kMissing] = 0;
            s.set(data.subarray(0, i), s[kBuffered]);
            s[kBuffered] += i;
            data = data.subarray(i);
            nread -= i;
            break;
          }
        }
      }
      const found = Math.min(nread, s[kMissing]);
      s.set(data.subarray(0, found), s[kBuffered]);
      data = data.subarray(found);
      nread -= found;
      s[kMissing] -= found;
      s[kBuffered] += found;
      if (s[kMissing] === 0) {
        prepend = make(s.subarray(0, s[kBuffered]), enc);
        s[kBuffered] = 0;
      }
    }
    if (nread === 0) {
      body = prepend ?? '';
      prepend = undefined;
    } else {
      if (enc === 'utf8' && data[nread - 1] & 0x80) {
        for (let i = nread - 1; ; --i) {
          s[kBuffered]++;
          if ((data[i] & 0xc0) === 0x80) {
            if (s[kBuffered] >= 4 || i === 0) {
              s[kBuffered] = 0;
              break;
            }
          } else {
            if ((data[i] & 0xe0) === 0xc0) s[kMissing] = 2;
            else if ((data[i] & 0xf0) === 0xe0) s[kMissing] = 3;
            else if ((data[i] & 0xf8) === 0xf0) s[kMissing] = 4;
            else {
              s[kBuffered] = 0;
              break;
            }
            if (s[kBuffered] >= s[kMissing]) {
              s[kMissing] = 0;
              s[kBuffered] = 0;
            }
            s[kMissing] -= s[kBuffered];
            break;
          }
        }
      } else if (enc === 'utf16le') {
        if (nread % 2 === 1) {
          s[kBuffered] = 1;
          s[kMissing] = 1;
        } else if ((data[nread - 1] & 0xfc) === 0xd8) {
          s[kBuffered] = 2;
          s[kMissing] = 2;
        }
      } else if (enc === 'base64' || enc === 'base64url') {
        s[kBuffered] = nread % 3;
        if (s[kBuffered] > 0) s[kMissing] = 3 - s[kBuffered];
      }
      if (s[kBuffered] > 0) {
        nread -= s[kBuffered];
        s.set(data.subarray(nread, nread + s[kBuffered]), 0);
      }
      body = nread > 0 ? make(data.subarray(0, nread), enc) : '';
    }
    return prepend === undefined ? body : prepend + body;
  }
  function flush(self) {
    const s = self[state];
    const enc = self.encoding;
    if (enc === 'utf16le' && s[kBuffered] % 2 === 1) {
      s[kMissing]--;
      s[kBuffered]--;
    }
    if (s[kBuffered] === 0) return '';
    const ret = make(s.subarray(0, s[kBuffered]), enc);
    s[kMissing] = 0;
    s[kBuffered] = 0;
    return ret;
  }
  StringDecoder.prototype.write = function write(buf) {
    if (typeof buf === 'string') return buf;
    if (!ArrayBuffer.isView(buf)) throw argType('buf', 'an instance of Buffer, TypedArray, or DataView', buf);
    if (!this[state]) throw codeError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type StringDecoder');
    return decode(this, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  };
  StringDecoder.prototype.end = function end(buf) {
    const ret = buf === undefined ? '' : this.write(buf);
    if (this[state][kBuffered] > 0) return ret + flush(this);
    return ret;
  };
  StringDecoder.prototype.text = function text(buf, offset) {
    this[state][kMissing] = 0;
    this[state][kBuffered] = 0;
    return this.write(buf.slice(offset));
  };
  Object.defineProperties(StringDecoder.prototype, {
    lastChar: { configurable: true, enumerable: true, get() { return this[state].subarray(0, 4); } },
    lastNeed: { configurable: true, enumerable: true, get() { return this[state][kMissing]; } },
    lastTotal: { configurable: true, enumerable: true, get() { return this[state][kBuffered] + this[state][kMissing]; } },
  });
    return { StringDecoder };
  })();

  // ---- stream: the readable-stream package ---------------------------------------------------
  // (Node.js's own stream code, published for use outside Node.js; node/streams.js is built by
  // scripts/bundle-node-streams.mjs), loaded on first use.
  function loadStreamPackages(require, module, exports) {
/*__TSR_NODE_STREAMS__*/
  }
  let streamPackages;
  const streams = () => {
    if (streamPackages === undefined) {
      const module = { exports: {} };
      const shimmed = new Map([['buffer', bufferModule], ['events', EventEmitter], ['process', process], ['process/', process],
        ['string_decoder/', stringDecoder]]);
      loadStreamPackages(name => shimmed.get(name), module, module.exports);
      streamPackages = module.exports;
    }
    return streamPackages;
  };

  const modules = new Map([
    ['events', () => EventEmitter], ['util', () => util], ['buffer', () => bufferModule], ['timers', () => timers],
    ['process', () => process], ['stream', () => streams().stream], ['stream/promises', () => streams().stream.promises],
    ['string_decoder', () => stringDecoder],
  ]);
  host.nodeModule = name => modules.get(name)?.();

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
  // WHATWG encoding labels (as Node.js 24 resolves them) and the single-byte encodings' bytes
  // 0x80-0xFF, as Node.js 24 decodes them.
  const ENCODING_LABELS = {
    'utf-8': ['unicode-1-1-utf-8', 'unicode11utf8', 'unicode20utf8', 'utf8', 'utf-8', 'x-unicode20utf8'],
    'ibm866': ['866', 'cp866', 'csibm866', 'ibm866'],
    'iso-8859-2': ['csisolatin2', 'iso-8859-2', 'iso-ir-101', 'iso8859-2', 'iso88592', 'iso_8859-2', 'iso_8859-2:1987', 'l2', 'latin2'],
    'iso-8859-3': ['csisolatin3', 'iso-8859-3', 'iso-ir-109', 'iso8859-3', 'iso88593', 'iso_8859-3', 'iso_8859-3:1988', 'l3', 'latin3'],
    'iso-8859-4': ['csisolatin4', 'iso-8859-4', 'iso-ir-110', 'iso8859-4', 'iso88594', 'iso_8859-4', 'iso_8859-4:1988', 'l4', 'latin4'],
    'iso-8859-5': ['csisolatincyrillic', 'cyrillic', 'iso-8859-5', 'iso-ir-144', 'iso8859-5', 'iso88595', 'iso_8859-5', 'iso_8859-5:1988'],
    'iso-8859-6': ['arabic', 'asmo-708', 'csiso88596e', 'csiso88596i', 'csisolatinarabic', 'ecma-114', 'iso-8859-6', 'iso-8859-6-e', 'iso-8859-6-i', 'iso-ir-127', 'iso8859-6', 'iso88596', 'iso_8859-6', 'iso_8859-6:1987'],
    'iso-8859-7': ['csisolatingreek', 'ecma-118', 'elot_928', 'greek', 'greek8', 'iso-8859-7', 'iso-ir-126', 'iso8859-7', 'iso88597', 'iso_8859-7', 'iso_8859-7:1987', 'sun_eu_greek'],
    'iso-8859-8': ['csiso88598e', 'csisolatinhebrew', 'hebrew', 'iso-8859-8', 'iso-8859-8-e', 'iso-ir-138', 'iso8859-8', 'iso88598', 'iso_8859-8', 'iso_8859-8:1988', 'visual'],
    'iso-8859-8-i': ['csiso88598i', 'iso-8859-8-i', 'logical'],
    'iso-8859-10': ['csisolatin6', 'iso-8859-10', 'iso-ir-157', 'iso8859-10', 'iso885910', 'l6', 'latin6'],
    'iso-8859-13': ['iso-8859-13', 'iso8859-13', 'iso885913'],
    'iso-8859-14': ['iso-8859-14', 'iso8859-14', 'iso885914'],
    'iso-8859-15': ['csisolatin9', 'iso-8859-15', 'iso8859-15', 'iso885915', 'iso_8859-15', 'l9'],
    'iso-8859-16': ['iso-8859-16'],
    'koi8-r': ['cskoi8r', 'koi', 'koi8', 'koi8-r', 'koi8_r'],
    'koi8-u': ['koi8-ru', 'koi8-u'],
    'macintosh': ['csmacintosh', 'mac', 'macintosh', 'x-mac-roman'],
    'windows-874': ['dos-874', 'iso-8859-11', 'iso8859-11', 'iso885911', 'tis-620', 'windows-874'],
    'windows-1250': ['cp1250', 'windows-1250', 'x-cp1250'],
    'windows-1251': ['cp1251', 'windows-1251', 'x-cp1251'],
    'windows-1252': ['ansi_x3.4-1968', 'ascii', 'cp1252', 'cp819', 'csisolatin1', 'ibm819', 'iso-8859-1', 'iso-ir-100', 'iso8859-1', 'iso88591', 'iso_8859-1', 'iso_8859-1:1987', 'l1', 'latin1', 'us-ascii', 'windows-1252', 'x-cp1252'],
    'windows-1253': ['cp1253', 'windows-1253', 'x-cp1253'],
    'windows-1254': ['cp1254', 'csisolatin5', 'iso-8859-9', 'iso-ir-148', 'iso8859-9', 'iso88599', 'iso_8859-9', 'iso_8859-9:1989', 'l5', 'latin5', 'windows-1254', 'x-cp1254'],
    'windows-1255': ['cp1255', 'windows-1255', 'x-cp1255'],
    'windows-1256': ['cp1256', 'windows-1256', 'x-cp1256'],
    'windows-1257': ['cp1257', 'windows-1257', 'x-cp1257'],
    'windows-1258': ['cp1258', 'windows-1258', 'x-cp1258'],
    'x-mac-cyrillic': ['x-mac-cyrillic', 'x-mac-ukrainian'],
    'gbk': ['chinese', 'csgb2312', 'csiso58gb231280', 'gb2312', 'gb_2312', 'gb_2312-80', 'gbk', 'iso-ir-58', 'x-gbk'],
    'gb18030': ['gb18030'],
    'big5': ['big5', 'big5-hkscs', 'cn-big5', 'csbig5', 'x-x-big5'],
    'euc-jp': ['cseucpkdfmtjapanese', 'euc-jp', 'x-euc-jp'],
    'iso-2022-jp': ['csiso2022jp', 'iso-2022-jp'],
    'shift_jis': ['csshiftjis', 'ms932', 'ms_kanji', 'shift-jis', 'shift_jis', 'sjis', 'windows-31j', 'x-sjis'],
    'euc-kr': ['cseuckr', 'csksc56011987', 'euc-kr', 'iso-ir-149', 'korean', 'ks_c_5601-1987', 'ks_c_5601-1989', 'ksc5601', 'ksc_5601', 'windows-949'],
    'replacement': ['csiso2022kr', 'hz-gb-2312', 'iso-2022-cn', 'iso-2022-cn-ext', 'iso-2022-kr', 'replacement'],
    'utf-16be': ['unicodefffe', 'utf-16be'],
    'utf-16le': ['csunicode', 'iso-10646-ucs-2', 'ucs-2', 'unicode', 'unicodefeff', 'utf-16le', 'utf-16'],
    'x-user-defined': ['x-user-defined'],
  };
  const SINGLE_BYTE = {
    'ibm866':
      '\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u0420\u0421\u0422\u0423\u0424\u0425\u0426\u0427\u0428\u0429\u042a\u042b\u042c\u042d\u042e\u042f\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580\u0440\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044a\u044b\u044c\u044d\u044e\u044f\u0401\u0451\u0404\u0454\u0407\u0457\u040e\u045e\u00b0\u2219\u00b7\u221a\u2116\u00a4\u25a0\u00a0',
    'iso-8859-2':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0104\u02d8\u0141\u00a4\u013d\u015a\u00a7\u00a8\u0160\u015e\u0164\u0179\u00ad\u017d\u017b\u00b0\u0105\u02db\u0142\u00b4\u013e\u015b\u02c7\u00b8\u0161\u015f\u0165\u017a\u02dd\u017e\u017c\u0154\u00c1\u00c2\u0102\u00c4\u0139\u0106\u00c7\u010c\u00c9\u0118\u00cb\u011a\u00cd\u00ce\u010e\u0110\u0143\u0147\u00d3\u00d4\u0150\u00d6\u00d7\u0158\u016e\u00da\u0170\u00dc\u00dd\u0162\u00df\u0155\u00e1\u00e2\u0103\u00e4\u013a\u0107\u00e7\u010d\u00e9\u0119\u00eb\u011b\u00ed\u00ee\u010f\u0111\u0144\u0148\u00f3\u00f4\u0151\u00f6\u00f7\u0159\u016f\u00fa\u0171\u00fc\u00fd\u0163\u02d9',
    'iso-8859-3':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0126\u02d8\u00a3\u00a4\ufffd\u0124\u00a7\u00a8\u0130\u015e\u011e\u0134\u00ad\ufffd\u017b\u00b0\u0127\u00b2\u00b3\u00b4\u00b5\u0125\u00b7\u00b8\u0131\u015f\u011f\u0135\u00bd\ufffd\u017c\u00c0\u00c1\u00c2\ufffd\u00c4\u010a\u0108\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\ufffd\u00d1\u00d2\u00d3\u00d4\u0120\u00d6\u00d7\u011c\u00d9\u00da\u00db\u00dc\u016c\u015c\u00df\u00e0\u00e1\u00e2\ufffd\u00e4\u010b\u0109\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\ufffd\u00f1\u00f2\u00f3\u00f4\u0121\u00f6\u00f7\u011d\u00f9\u00fa\u00fb\u00fc\u016d\u015d\u02d9',
    'iso-8859-4':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0104\u0138\u0156\u00a4\u0128\u013b\u00a7\u00a8\u0160\u0112\u0122\u0166\u00ad\u017d\u00af\u00b0\u0105\u02db\u0157\u00b4\u0129\u013c\u02c7\u00b8\u0161\u0113\u0123\u0167\u014a\u017e\u014b\u0100\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u012e\u010c\u00c9\u0118\u00cb\u0116\u00cd\u00ce\u012a\u0110\u0145\u014c\u0136\u00d4\u00d5\u00d6\u00d7\u00d8\u0172\u00da\u00db\u00dc\u0168\u016a\u00df\u0101\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u012f\u010d\u00e9\u0119\u00eb\u0117\u00ed\u00ee\u012b\u0111\u0146\u014d\u0137\u00f4\u00f5\u00f6\u00f7\u00f8\u0173\u00fa\u00fb\u00fc\u0169\u016b\u02d9',
    'iso-8859-5':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0401\u0402\u0403\u0404\u0405\u0406\u0407\u0408\u0409\u040a\u040b\u040c\u00ad\u040e\u040f\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u0420\u0421\u0422\u0423\u0424\u0425\u0426\u0427\u0428\u0429\u042a\u042b\u042c\u042d\u042e\u042f\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u0440\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044a\u044b\u044c\u044d\u044e\u044f\u2116\u0451\u0452\u0453\u0454\u0455\u0456\u0457\u0458\u0459\u045a\u045b\u045c\u00a7\u045e\u045f',
    'iso-8859-6':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\ufffd\ufffd\ufffd\u00a4\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\u060c\u00ad\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\u061b\ufffd\ufffd\ufffd\u061f\ufffd\u0621\u0622\u0623\u0624\u0625\u0626\u0627\u0628\u0629\u062a\u062b\u062c\u062d\u062e\u062f\u0630\u0631\u0632\u0633\u0634\u0635\u0636\u0637\u0638\u0639\u063a\ufffd\ufffd\ufffd\ufffd\ufffd\u0640\u0641\u0642\u0643\u0644\u0645\u0646\u0647\u0648\u0649\u064a\u064b\u064c\u064d\u064e\u064f\u0650\u0651\u0652\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd',
    'iso-8859-7':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u2018\u2019\u00a3\u20ac\u20af\u00a6\u00a7\u00a8\u00a9\u037a\u00ab\u00ac\u00ad\ufffd\u2015\u00b0\u00b1\u00b2\u00b3\u0384\u0385\u0386\u00b7\u0388\u0389\u038a\u00bb\u038c\u00bd\u038e\u038f\u0390\u0391\u0392\u0393\u0394\u0395\u0396\u0397\u0398\u0399\u039a\u039b\u039c\u039d\u039e\u039f\u03a0\u03a1\ufffd\u03a3\u03a4\u03a5\u03a6\u03a7\u03a8\u03a9\u03aa\u03ab\u03ac\u03ad\u03ae\u03af\u03b0\u03b1\u03b2\u03b3\u03b4\u03b5\u03b6\u03b7\u03b8\u03b9\u03ba\u03bb\u03bc\u03bd\u03be\u03bf\u03c0\u03c1\u03c2\u03c3\u03c4\u03c5\u03c6\u03c7\u03c8\u03c9\u03ca\u03cb\u03cc\u03cd\u03ce\ufffd',
    'iso-8859-8':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\ufffd\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00d7\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00f7\u00bb\u00bc\u00bd\u00be\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\u2017\u05d0\u05d1\u05d2\u05d3\u05d4\u05d5\u05d6\u05d7\u05d8\u05d9\u05da\u05db\u05dc\u05dd\u05de\u05df\u05e0\u05e1\u05e2\u05e3\u05e4\u05e5\u05e6\u05e7\u05e8\u05e9\u05ea\ufffd\ufffd\u200e\u200f\ufffd',
    'iso-8859-8-i':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\ufffd\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00d7\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00f7\u00bb\u00bc\u00bd\u00be\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\u2017\u05d0\u05d1\u05d2\u05d3\u05d4\u05d5\u05d6\u05d7\u05d8\u05d9\u05da\u05db\u05dc\u05dd\u05de\u05df\u05e0\u05e1\u05e2\u05e3\u05e4\u05e5\u05e6\u05e7\u05e8\u05e9\u05ea\ufffd\ufffd\u200e\u200f\ufffd',
    'iso-8859-10':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0104\u0112\u0122\u012a\u0128\u0136\u00a7\u013b\u0110\u0160\u0166\u017d\u00ad\u016a\u014a\u00b0\u0105\u0113\u0123\u012b\u0129\u0137\u00b7\u013c\u0111\u0161\u0167\u017e\u2015\u016b\u014b\u0100\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u012e\u010c\u00c9\u0118\u00cb\u0116\u00cd\u00ce\u00cf\u00d0\u0145\u014c\u00d3\u00d4\u00d5\u00d6\u0168\u00d8\u0172\u00da\u00db\u00dc\u00dd\u00de\u00df\u0101\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u012f\u010d\u00e9\u0119\u00eb\u0117\u00ed\u00ee\u00ef\u00f0\u0146\u014d\u00f3\u00f4\u00f5\u00f6\u0169\u00f8\u0173\u00fa\u00fb\u00fc\u00fd\u00fe\u0138',
    'iso-8859-13':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u201d\u00a2\u00a3\u00a4\u201e\u00a6\u00a7\u00d8\u00a9\u0156\u00ab\u00ac\u00ad\u00ae\u00c6\u00b0\u00b1\u00b2\u00b3\u201c\u00b5\u00b6\u00b7\u00f8\u00b9\u0157\u00bb\u00bc\u00bd\u00be\u00e6\u0104\u012e\u0100\u0106\u00c4\u00c5\u0118\u0112\u010c\u00c9\u0179\u0116\u0122\u0136\u012a\u013b\u0160\u0143\u0145\u00d3\u014c\u00d5\u00d6\u00d7\u0172\u0141\u015a\u016a\u00dc\u017b\u017d\u00df\u0105\u012f\u0101\u0107\u00e4\u00e5\u0119\u0113\u010d\u00e9\u017a\u0117\u0123\u0137\u012b\u013c\u0161\u0144\u0146\u00f3\u014d\u00f5\u00f6\u00f7\u0173\u0142\u015b\u016b\u00fc\u017c\u017e\u2019',
    'iso-8859-14':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u1e02\u1e03\u00a3\u010a\u010b\u1e0a\u00a7\u1e80\u00a9\u1e82\u1e0b\u1ef2\u00ad\u00ae\u0178\u1e1e\u1e1f\u0120\u0121\u1e40\u1e41\u00b6\u1e56\u1e81\u1e57\u1e83\u1e60\u1ef3\u1e84\u1e85\u1e61\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u0174\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u1e6a\u00d8\u00d9\u00da\u00db\u00dc\u00dd\u0176\u00df\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u0175\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u1e6b\u00f8\u00f9\u00fa\u00fb\u00fc\u00fd\u0177\u00ff',
    'iso-8859-15':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u00a1\u00a2\u00a3\u20ac\u00a5\u0160\u00a7\u0161\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u017d\u00b5\u00b6\u00b7\u017e\u00b9\u00ba\u00bb\u0152\u0153\u0178\u00bf\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u00d0\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u00dd\u00de\u00df\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u00f0\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u00fd\u00fe\u00ff',
    'iso-8859-16':
      '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0104\u0105\u0141\u20ac\u201e\u0160\u00a7\u0161\u00a9\u0218\u00ab\u0179\u00ad\u017a\u017b\u00b0\u00b1\u010c\u0142\u017d\u201d\u00b6\u00b7\u017e\u010d\u0219\u00bb\u0152\u0153\u0178\u017c\u00c0\u00c1\u00c2\u0102\u00c4\u0106\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u0110\u0143\u00d2\u00d3\u00d4\u0150\u00d6\u015a\u0170\u00d9\u00da\u00db\u00dc\u0118\u021a\u00df\u00e0\u00e1\u00e2\u0103\u00e4\u0107\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u0111\u0144\u00f2\u00f3\u00f4\u0151\u00f6\u015b\u0171\u00f9\u00fa\u00fb\u00fc\u0119\u021b\u00ff',
    'koi8-r':
      '\u2500\u2502\u250c\u2510\u2514\u2518\u251c\u2524\u252c\u2534\u253c\u2580\u2584\u2588\u258c\u2590\u2591\u2592\u2593\u2320\u25a0\u2219\u221a\u2248\u2264\u2265\u00a0\u2321\u00b0\u00b2\u00b7\u00f7\u2550\u2551\u2552\u0451\u2553\u2554\u2555\u2556\u2557\u2558\u2559\u255a\u255b\u255c\u255d\u255e\u255f\u2560\u2561\u0401\u2562\u2563\u2564\u2565\u2566\u2567\u2568\u2569\u256a\u256b\u256c\u00a9\u044e\u0430\u0431\u0446\u0434\u0435\u0444\u0433\u0445\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u044f\u0440\u0441\u0442\u0443\u0436\u0432\u044c\u044b\u0437\u0448\u044d\u0449\u0447\u044a\u042e\u0410\u0411\u0426\u0414\u0415\u0424\u0413\u0425\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u042f\u0420\u0421\u0422\u0423\u0416\u0412\u042c\u042b\u0417\u0428\u042d\u0429\u0427\u042a',
    'koi8-u':
      '\u2500\u2502\u250c\u2510\u2514\u2518\u251c\u2524\u252c\u2534\u253c\u2580\u2584\u2588\u258c\u2590\u2591\u2592\u2593\u2320\u25a0\u2219\u221a\u2248\u2264\u2265\u00a0\u2321\u00b0\u00b2\u00b7\u00f7\u2550\u2551\u2552\u0451\u0454\u2554\u0456\u0457\u2557\u2558\u2559\u255a\u255b\u0491\u045e\u255e\u255f\u2560\u2561\u0401\u0404\u2563\u0406\u0407\u2566\u2567\u2568\u2569\u256a\u0490\u040e\u00a9\u044e\u0430\u0431\u0446\u0434\u0435\u0444\u0433\u0445\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u044f\u0440\u0441\u0442\u0443\u0436\u0432\u044c\u044b\u0437\u0448\u044d\u0449\u0447\u044a\u042e\u0410\u0411\u0426\u0414\u0415\u0424\u0413\u0425\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u042f\u0420\u0421\u0422\u0423\u0416\u0412\u042c\u042b\u0417\u0428\u042d\u0429\u0427\u042a',
    'macintosh':
      '\u00c4\u00c5\u00c7\u00c9\u00d1\u00d6\u00dc\u00e1\u00e0\u00e2\u00e4\u00e3\u00e5\u00e7\u00e9\u00e8\u00ea\u00eb\u00ed\u00ec\u00ee\u00ef\u00f1\u00f3\u00f2\u00f4\u00f6\u00f5\u00fa\u00f9\u00fb\u00fc\u2020\u00b0\u00a2\u00a3\u00a7\u2022\u00b6\u00df\u00ae\u00a9\u2122\u00b4\u00a8\u2260\u00c6\u00d8\u221e\u00b1\u2264\u2265\u00a5\u00b5\u2202\u2211\u220f\u03c0\u222b\u00aa\u00ba\u03a9\u00e6\u00f8\u00bf\u00a1\u00ac\u221a\u0192\u2248\u2206\u00ab\u00bb\u2026\u00a0\u00c0\u00c3\u00d5\u0152\u0153\u2013\u2014\u201c\u201d\u2018\u2019\u00f7\u25ca\u00ff\u0178\u2044\u20ac\u2039\u203a\ufb01\ufb02\u2021\u00b7\u201a\u201e\u2030\u00c2\u00ca\u00c1\u00cb\u00c8\u00cd\u00ce\u00cf\u00cc\u00d3\u00d4\uf8ff\u00d2\u00da\u00db\u00d9\u0131\u02c6\u02dc\u00af\u02d8\u02d9\u02da\u00b8\u02dd\u02db\u02c7',
    'windows-874':
      '\u20ac\u0081\u0082\u0083\u0084\u2026\u0086\u0087\u0088\u0089\u008a\u008b\u008c\u008d\u008e\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u0098\u0099\u009a\u009b\u009c\u009d\u009e\u009f\u00a0\u0e01\u0e02\u0e03\u0e04\u0e05\u0e06\u0e07\u0e08\u0e09\u0e0a\u0e0b\u0e0c\u0e0d\u0e0e\u0e0f\u0e10\u0e11\u0e12\u0e13\u0e14\u0e15\u0e16\u0e17\u0e18\u0e19\u0e1a\u0e1b\u0e1c\u0e1d\u0e1e\u0e1f\u0e20\u0e21\u0e22\u0e23\u0e24\u0e25\u0e26\u0e27\u0e28\u0e29\u0e2a\u0e2b\u0e2c\u0e2d\u0e2e\u0e2f\u0e30\u0e31\u0e32\u0e33\u0e34\u0e35\u0e36\u0e37\u0e38\u0e39\u0e3a\ufffd\ufffd\ufffd\ufffd\u0e3f\u0e40\u0e41\u0e42\u0e43\u0e44\u0e45\u0e46\u0e47\u0e48\u0e49\u0e4a\u0e4b\u0e4c\u0e4d\u0e4e\u0e4f\u0e50\u0e51\u0e52\u0e53\u0e54\u0e55\u0e56\u0e57\u0e58\u0e59\u0e5a\u0e5b\ufffd\ufffd\ufffd\ufffd',
    'windows-1250':
      '\u20ac\u0081\u201a\u0083\u201e\u2026\u2020\u2021\u0088\u2030\u0160\u2039\u015a\u0164\u017d\u0179\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u0098\u2122\u0161\u203a\u015b\u0165\u017e\u017a\u00a0\u02c7\u02d8\u0141\u00a4\u0104\u00a6\u00a7\u00a8\u00a9\u015e\u00ab\u00ac\u00ad\u00ae\u017b\u00b0\u00b1\u02db\u0142\u00b4\u00b5\u00b6\u00b7\u00b8\u0105\u015f\u00bb\u013d\u02dd\u013e\u017c\u0154\u00c1\u00c2\u0102\u00c4\u0139\u0106\u00c7\u010c\u00c9\u0118\u00cb\u011a\u00cd\u00ce\u010e\u0110\u0143\u0147\u00d3\u00d4\u0150\u00d6\u00d7\u0158\u016e\u00da\u0170\u00dc\u00dd\u0162\u00df\u0155\u00e1\u00e2\u0103\u00e4\u013a\u0107\u00e7\u010d\u00e9\u0119\u00eb\u011b\u00ed\u00ee\u010f\u0111\u0144\u0148\u00f3\u00f4\u0151\u00f6\u00f7\u0159\u016f\u00fa\u0171\u00fc\u00fd\u0163\u02d9',
    'windows-1251':
      '\u0402\u0403\u201a\u0453\u201e\u2026\u2020\u2021\u20ac\u2030\u0409\u2039\u040a\u040c\u040b\u040f\u0452\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u0098\u2122\u0459\u203a\u045a\u045c\u045b\u045f\u00a0\u040e\u045e\u0408\u00a4\u0490\u00a6\u00a7\u0401\u00a9\u0404\u00ab\u00ac\u00ad\u00ae\u0407\u00b0\u00b1\u0406\u0456\u0491\u00b5\u00b6\u00b7\u0451\u2116\u0454\u00bb\u0458\u0405\u0455\u0457\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u0420\u0421\u0422\u0423\u0424\u0425\u0426\u0427\u0428\u0429\u042a\u042b\u042c\u042d\u042e\u042f\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u0440\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044a\u044b\u044c\u044d\u044e\u044f',
    'windows-1252':
      '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178\u00a0\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u00d0\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u00dd\u00de\u00df\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u00f0\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u00fd\u00fe\u00ff',
    'windows-1253':
      '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u0088\u2030\u008a\u2039\u008c\u008d\u008e\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u0098\u2122\u009a\u203a\u009c\u009d\u009e\u009f\u00a0\u0385\u0386\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\ufffd\u00ab\u00ac\u00ad\u00ae\u2015\u00b0\u00b1\u00b2\u00b3\u0384\u00b5\u00b6\u00b7\u0388\u0389\u038a\u00bb\u038c\u00bd\u038e\u038f\u0390\u0391\u0392\u0393\u0394\u0395\u0396\u0397\u0398\u0399\u039a\u039b\u039c\u039d\u039e\u039f\u03a0\u03a1\ufffd\u03a3\u03a4\u03a5\u03a6\u03a7\u03a8\u03a9\u03aa\u03ab\u03ac\u03ad\u03ae\u03af\u03b0\u03b1\u03b2\u03b3\u03b4\u03b5\u03b6\u03b7\u03b8\u03b9\u03ba\u03bb\u03bc\u03bd\u03be\u03bf\u03c0\u03c1\u03c2\u03c3\u03c4\u03c5\u03c6\u03c7\u03c8\u03c9\u03ca\u03cb\u03cc\u03cd\u03ce\ufffd',
    'windows-1254':
      '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u008e\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u009e\u0178\u00a0\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf\u00c0\u00c1\u00c2\u00c3\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u00cc\u00cd\u00ce\u00cf\u011e\u00d1\u00d2\u00d3\u00d4\u00d5\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u0130\u015e\u00df\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u00ec\u00ed\u00ee\u00ef\u011f\u00f1\u00f2\u00f3\u00f4\u00f5\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u0131\u015f\u00ff',
    'windows-1255':
      '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u008a\u2039\u008c\u008d\u008e\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u009a\u203a\u009c\u009d\u009e\u009f\u00a0\u00a1\u00a2\u00a3\u20aa\u00a5\u00a6\u00a7\u00a8\u00a9\u00d7\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00f7\u00bb\u00bc\u00bd\u00be\u00bf\u05b0\u05b1\u05b2\u05b3\u05b4\u05b5\u05b6\u05b7\u05b8\u05b9\u05ba\u05bb\u05bc\u05bd\u05be\u05bf\u05c0\u05c1\u05c2\u05c3\u05f0\u05f1\u05f2\u05f3\u05f4\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\u05d0\u05d1\u05d2\u05d3\u05d4\u05d5\u05d6\u05d7\u05d8\u05d9\u05da\u05db\u05dc\u05dd\u05de\u05df\u05e0\u05e1\u05e2\u05e3\u05e4\u05e5\u05e6\u05e7\u05e8\u05e9\u05ea\ufffd\ufffd\u200e\u200f\ufffd',
    'windows-1256':
      '\u20ac\u067e\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0679\u2039\u0152\u0686\u0698\u0688\u06af\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u06a9\u2122\u0691\u203a\u0153\u200c\u200d\u06ba\u00a0\u060c\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u06be\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u061b\u00bb\u00bc\u00bd\u00be\u061f\u06c1\u0621\u0622\u0623\u0624\u0625\u0626\u0627\u0628\u0629\u062a\u062b\u062c\u062d\u062e\u062f\u0630\u0631\u0632\u0633\u0634\u0635\u0636\u00d7\u0637\u0638\u0639\u063a\u0640\u0641\u0642\u0643\u00e0\u0644\u00e2\u0645\u0646\u0647\u0648\u00e7\u00e8\u00e9\u00ea\u00eb\u0649\u064a\u00ee\u00ef\u064b\u064c\u064d\u064e\u00f4\u064f\u0650\u00f7\u0651\u00f9\u0652\u00fb\u00fc\u200e\u200f\u06d2',
    'windows-1257':
      '\u20ac\u0081\u201a\u0083\u201e\u2026\u2020\u2021\u0088\u2030\u008a\u2039\u008c\u00a8\u02c7\u00b8\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u0098\u2122\u009a\u203a\u009c\u00af\u02db\u009f\u00a0\ufffd\u00a2\u00a3\u00a4\ufffd\u00a6\u00a7\u00d8\u00a9\u0156\u00ab\u00ac\u00ad\u00ae\u00c6\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00f8\u00b9\u0157\u00bb\u00bc\u00bd\u00be\u00e6\u0104\u012e\u0100\u0106\u00c4\u00c5\u0118\u0112\u010c\u00c9\u0179\u0116\u0122\u0136\u012a\u013b\u0160\u0143\u0145\u00d3\u014c\u00d5\u00d6\u00d7\u0172\u0141\u015a\u016a\u00dc\u017b\u017d\u00df\u0105\u012f\u0101\u0107\u00e4\u00e5\u0119\u0113\u010d\u00e9\u017a\u0117\u0123\u0137\u012b\u013c\u0161\u0144\u0146\u00f3\u014d\u00f5\u00f6\u00f7\u0173\u0142\u015b\u016b\u00fc\u017c\u017e\u02d9',
    'windows-1258':
      '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u008a\u2039\u0152\u008d\u008e\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u009a\u203a\u0153\u009d\u009e\u0178\u00a0\u00a1\u00a2\u00a3\u00a4\u00a5\u00a6\u00a7\u00a8\u00a9\u00aa\u00ab\u00ac\u00ad\u00ae\u00af\u00b0\u00b1\u00b2\u00b3\u00b4\u00b5\u00b6\u00b7\u00b8\u00b9\u00ba\u00bb\u00bc\u00bd\u00be\u00bf\u00c0\u00c1\u00c2\u0102\u00c4\u00c5\u00c6\u00c7\u00c8\u00c9\u00ca\u00cb\u0300\u00cd\u00ce\u00cf\u0110\u00d1\u0309\u00d3\u00d4\u01a0\u00d6\u00d7\u00d8\u00d9\u00da\u00db\u00dc\u01af\u0303\u00df\u00e0\u00e1\u00e2\u0103\u00e4\u00e5\u00e6\u00e7\u00e8\u00e9\u00ea\u00eb\u0301\u00ed\u00ee\u00ef\u0111\u00f1\u0323\u00f3\u00f4\u01a1\u00f6\u00f7\u00f8\u00f9\u00fa\u00fb\u00fc\u01b0\u20ab\u00ff',
    'x-mac-cyrillic':
      '\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u0420\u0421\u0422\u0423\u0424\u0425\u0426\u0427\u0428\u0429\u042a\u042b\u042c\u042d\u042e\u042f\u2020\u00b0\u0490\u00a3\u00a7\u2022\u00b6\u0406\u00ae\u00a9\u2122\u0402\u0452\u2260\u0403\u0453\u221e\u00b1\u2264\u2265\u0456\u00b5\u0491\u0408\u0404\u0454\u0407\u0457\u0409\u0459\u040a\u045a\u0458\u0405\u00ac\u221a\u0192\u2248\u2206\u00ab\u00bb\u2026\u00a0\u040b\u045b\u040c\u045c\u0455\u2013\u2014\u201c\u201d\u2018\u2019\u00f7\u201e\u040e\u045e\u040f\u045f\u2116\u0401\u0451\u044f\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u0440\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044a\u044b\u044c\u044d\u044e\u20ac',
  };
  const CJK = new Set(['gbk', 'gb18030', 'big5', 'euc-jp', 'iso-2022-jp', 'shift_jis', 'euc-kr']);
  const whatwgEncoding = new Map();
  for (const [name, labels] of Object.entries(ENCODING_LABELS)) for (const label of labels) whatwgEncoding.set(label, name);
  const invalidData = name => codeError(TypeError, 'ERR_ENCODING_INVALID_ENCODED_DATA',
    'The encoded data was not valid for encoding ' + name);
  // The length of the incomplete UTF-8 sequence at the end of bytes (0 if none): bytes that
  // later input could still complete.
  function utf8Pending(bytes) {
    for (let back = 1; back <= Math.min(3, bytes.length); back++) {
      const byte = bytes[bytes.length - back];
      if (byte < 0x80) return 0;
      if (byte >= 0xc0) {
        const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
        if (need <= back || byte > 0xf4 || byte < 0xc2) return 0;
        // The continuation bytes seen so far must fit the lead byte (else the sequence is
        // already invalid and decodes now).
        const second = bytes[bytes.length - back + 1];
        if (second !== undefined) {
          const lower = byte === 0xe0 ? 0xa0 : byte === 0xf0 ? 0x90 : 0x80;
          const upper = byte === 0xed ? 0x9f : byte === 0xf4 ? 0x8f : 0xbf;
          if (second < lower || second > upper) return 0;
        }
        return back;
      }
    }
    return 0;
  }
  class TextDecoder {
    #encoding;
    #fatal;
    #ignoreBOM;
    #pending = new Uint8Array(0);
    #started = false;
    constructor(label = 'utf-8', options = {}) {
      const key = String(label).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase();
      const name = whatwgEncoding.get(key);
      if (name === undefined || name === 'replacement') {
        throw codeError(RangeError, 'ERR_ENCODING_NOT_SUPPORTED', `The "${name ?? label}" encoding is not supported`);
      }
      if (CJK.has(name)) {
        throw new Error(`TextDecoder for the ${name} encoding is not available to interop packages`);
      }
      this.#encoding = name;
      this.#fatal = Boolean(options?.fatal);
      this.#ignoreBOM = Boolean(options?.ignoreBOM);
    }
    get encoding() {
      return this.#encoding;
    }
    get fatal() {
      return this.#fatal;
    }
    get ignoreBOM() {
      return this.#ignoreBOM;
    }
    decode(input = new Uint8Array(0), options = {}) {
      let bytes;
      if (input instanceof ArrayBuffer || typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer) {
        bytes = new Uint8Array(input);
      } else if (ArrayBuffer.isView(input)) {
        bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      } else {
        throw codeError(TypeError, 'ERR_INVALID_ARG_TYPE',
          'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.');
      }
      const stream = Boolean(options?.stream);
      if (this.#pending.length) {
        const joined = new Uint8Array(this.#pending.length + bytes.length);
        joined.set(this.#pending);
        joined.set(bytes, this.#pending.length);
        bytes = joined;
        this.#pending = new Uint8Array(0);
      }
      const name = this.#encoding;
      let keep = 0;
      if (stream) {
        if (name === 'utf-8') keep = utf8Pending(bytes);
        else if (name === 'utf-16le' || name === 'utf-16be') {
          keep = bytes.length % 2;
          // A high surrogate at the end waits for its low surrogate.
          const at = bytes.length - keep - 2;
          if (at >= 0) {
            const unit = name === 'utf-16le' ? bytes[at] | bytes[at + 1] << 8 : bytes[at] << 8 | bytes[at + 1];
            if (unit >= 0xd800 && unit <= 0xdbff) keep += 2;
          }
        }
        if (keep) {
          this.#pending = bytes.slice(bytes.length - keep);
          bytes = bytes.subarray(0, bytes.length - keep);
        }
      }
      let text;
      if (name === 'utf-8') text = utf8Text(bytes, 0, bytes.length, this.#fatal);
      else if (name === 'utf-16le' || name === 'utf-16be') text = this.#utf16(bytes, name);
      else if (name === 'x-user-defined') {
        text = '';
        for (const byte of bytes) text += String.fromCharCode(byte < 0x80 ? byte : 0xf780 + byte - 0x80);
      } else {
        const table = SINGLE_BYTE[name];
        text = '';
        for (const byte of bytes) {
          const char = byte < 0x80 ? String.fromCharCode(byte) : table[byte - 0x80];
          if (char === '\ufffd' && this.#fatal) throw invalidData(name);
          text += char;
        }
      }
      // The byte order mark is removed once, at the start of the stream.
      const produced = text.length > 0;
      if (!this.#started && !this.#ignoreBOM && text.charCodeAt(0) === 0xfeff
          && (name === 'utf-8' || name === 'utf-16le' || name === 'utf-16be')) {
        text = text.slice(1);
      }
      this.#started = stream && (this.#started || produced);
      return text;
    }
    #utf16(bytes, name) {
      let text = '';
      const count = bytes.length >> 1;
      for (let i = 0; i < count; i++) {
        const unit = name === 'utf-16le' ? bytes[2 * i] | bytes[2 * i + 1] << 8 : bytes[2 * i] << 8 | bytes[2 * i + 1];
        if (unit >= 0xd800 && unit <= 0xdbff) {
          const next = i + 1 < count
            ? name === 'utf-16le' ? bytes[2 * i + 2] | bytes[2 * i + 3] << 8 : bytes[2 * i + 2] << 8 | bytes[2 * i + 3]
            : -1;
          if (next >= 0xdc00 && next <= 0xdfff) {
            text += String.fromCharCode(unit, next);
            i++;
            continue;
          }
        }
        if (unit >= 0xd800 && unit <= 0xdfff) {
          if (this.#fatal) throw invalidData(name);
          text += '\ufffd';
        } else {
          text += String.fromCharCode(unit);
        }
      }
      if (bytes.length % 2) {
        if (this.#fatal) throw invalidData(name);
        text += '\ufffd';
      }
      return text;
    }
  }

  // util.types (and inspect.js's internal/util/types): V8's checks, made with brand checks.
  let typesMemo;
  function nodeTypes() {
    if (typesMemo) return typesMemo;
    const toTag = value => Object.prototype.toString.call(value);
    const brand = (getter, value) => {
      try {
        getter.call(value);
        return true;
      } catch {
        return false;
      }
    };
    const getterOf = (prototype, key) => Object.getOwnPropertyDescriptor(prototype, key).get;
    const AsyncFunction = Object.getPrototypeOf(async function () {});
    const GeneratorFunction = Object.getPrototypeOf(function* () {});
    const AsyncGeneratorFunction = Object.getPrototypeOf(async function* () {});
    const typedArrayTag = getterOf(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
    const isNumberObject = value => typeof value === 'object' && value !== null && brand(Number.prototype.valueOf, value);
    const isStringObject = value => typeof value === 'object' && value !== null && brand(String.prototype.valueOf, value);
    const isBooleanObject = value => typeof value === 'object' && value !== null && brand(Boolean.prototype.valueOf, value);
    const isBigIntObject = value => typeof value === 'object' && value !== null && brand(BigInt.prototype.valueOf, value);
    const isSymbolObject = value => typeof value === 'object' && value !== null && brand(Symbol.prototype.valueOf, value);
    const types = typesMemo = {
      isExternal: () => false,
      isDate: value => typeof value === 'object' && value !== null && brand(Date.prototype.getTime, value),
      isArgumentsObject: value => toTag(value) === '[object Arguments]' && !Array.isArray(value),
      isBigIntObject,
      isBooleanObject,
      isNumberObject,
      isStringObject,
      isSymbolObject,
      isBoxedPrimitive: value => isNumberObject(value) || isStringObject(value) || isBooleanObject(value)
        || isBigIntObject(value) || isSymbolObject(value),
      isNativeError: value => value instanceof Error,
      isAsyncFunction: value => typeof value === 'function'
        && (Object.getPrototypeOf(value) === AsyncFunction || Object.getPrototypeOf(value) === AsyncGeneratorFunction),
      isGeneratorFunction: value => typeof value === 'function'
        && (Object.getPrototypeOf(value) === GeneratorFunction || Object.getPrototypeOf(value) === AsyncGeneratorFunction),
      isGeneratorObject: value => toTag(value) === '[object Generator]',
      isPromise: value => value instanceof Promise,
      isMap: value => typeof value === 'object' && value !== null && brand(getterOf(Map.prototype, 'size'), value),
      isSet: value => typeof value === 'object' && value !== null && brand(getterOf(Set.prototype, 'size'), value),
      isMapIterator: value => toTag(value) === '[object Map Iterator]',
      isSetIterator: value => toTag(value) === '[object Set Iterator]',
      isWeakMap: value => typeof value === 'object' && value !== null && brand(WeakMap.prototype.has, value),
      isWeakSet: value => typeof value === 'object' && value !== null && brand(WeakSet.prototype.has, value),
      isArrayBuffer: value => typeof value === 'object' && value !== null && brand(getterOf(ArrayBuffer.prototype, 'byteLength'), value),
      isDataView: value => typeof value === 'object' && value !== null && brand(getterOf(DataView.prototype, 'byteLength'), value),
      isSharedArrayBuffer: value => typeof SharedArrayBuffer === 'function' && typeof value === 'object' && value !== null
        && brand(getterOf(SharedArrayBuffer.prototype, 'byteLength'), value),
      isProxy: value => native.proxy(value) !== undefined,
      isModuleNamespaceObject: value => toTag(value) === '[object Module]' && Object.getPrototypeOf(value) === null,
      isArrayBufferView: ArrayBuffer.isView,
      isTypedArray: value => typedArrayTag.call(value) !== undefined,
    };
    // RegExp.prototype's source getter accepts RegExp.prototype itself, which is no RegExp.
    types.isRegExp = value => typeof value === 'object' && value !== null && value !== RegExp.prototype
      && brand(Object.getOwnPropertyDescriptor(RegExp.prototype, 'source').get, value);
    types.isAnyArrayBuffer = value => types.isArrayBuffer(value) || types.isSharedArrayBuffer(value);
    for (const name of ['Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array',
      'Int32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array']) {
      types['is' + name] = value => typedArrayTag.call(value) === name;
    }
    return types;
  }
  // util.types in Node.js's key order (no KeyObject or CryptoKey can exist in interop mode).
  function utilTypes() {
    const types = nodeTypes();
    const out = {};
    for (const name of ['isArgumentsObject', 'isArrayBuffer', 'isAsyncFunction', 'isBigIntObject', 'isBooleanObject',
      'isDataView', 'isDate', 'isExternal', 'isGeneratorFunction', 'isGeneratorObject', 'isMap', 'isMapIterator',
      'isModuleNamespaceObject', 'isNativeError', 'isNumberObject', 'isPromise', 'isProxy', 'isRegExp', 'isSet',
      'isSetIterator', 'isSharedArrayBuffer', 'isStringObject', 'isSymbolObject', 'isWeakMap', 'isWeakSet',
      'isAnyArrayBuffer', 'isBoxedPrimitive', 'isArrayBufferView', 'isTypedArray', 'isUint8Array',
      'isUint8ClampedArray', 'isUint16Array', 'isUint32Array', 'isInt8Array', 'isInt16Array', 'isInt32Array',
      'isFloat16Array', 'isFloat32Array', 'isFloat64Array', 'isBigInt64Array', 'isBigUint64Array']) {
      out[name] = types[name];
    }
    out.isKeyObject = () => false;
    out.isCryptoKey = () => false;
    return out;
  }

  // ---- util.inspect: Node.js's lib/internal/util/inspect.js on Node.js's primordials --------
  // The V8 and Node.js bindings it uses are written here in JavaScript. What JavaScript cannot
  // see (a promise's state, the entries of a Map iterator or a WeakMap) fails closed.
  function loadPrimordials(primordials, globalThis) {
/*__TSR_NODE_PRIMORDIALS__*/
  }
  function loadInspect(primordials, internalBinding, require, module, exports) {
/*__TSR_NODE_INSPECT__*/
  }
  function loadNodeInspect() {
    const primordials = {};
    // QuickJS is built without Atomics, which primordials.js copies (and inspect.js never uses).
    const globals = Object.create(globalThis);
    if (globalThis.Atomics === undefined) globals.Atomics = {};
    loadPrimordials(primordials, globals);
    const types = nodeTypes();
    const isIndex = key => typeof key === 'string' && /^(?:0|[1-9][0-9]*)$/.test(key) && Number(key) < 4294967295;
    const utilBinding = {
      constants: { ALL_PROPERTIES: 0, ONLY_ENUMERABLE: 2, kPending: 0, kFulfilled: 1, kRejected: 2 },
      getOwnNonIndexProperties(object, filter) {
        return Reflect.ownKeys(object).filter(key => !isIndex(key)
          && (!(filter & 2) || Object.prototype.propertyIsEnumerable.call(object, key)));
      },
      getPromiseDetails: () => unavailable('util', 'util.inspect of a Promise'),
      // As V8's: undefined for a non-proxy, else [target, handler] (or the target alone).
      getProxyDetails(value, full = true) {
        const pair = native.proxy(value);
        return pair === undefined || full ? pair : pair[0];
      },
      previewEntries: () => unavailable('util', 'util.inspect of an iterator, WeakMap or WeakSet'),
      getConstructorName(object) {
        for (let current = object; current !== null; current = Object.getPrototypeOf(current)) {
          const descriptor = Object.getOwnPropertyDescriptor(current, 'constructor');
          if (descriptor && typeof descriptor.value === 'function' && descriptor.value.name) return descriptor.value.name;
        }
        return 'Object';
      },
      getExternalValue: () => 0n,
    };
    const colorRegExp = /\u001b\[\d\d?m/g;
    const internal = {
      'internal/util': {
        customInspectSymbol: Symbol.for('nodejs.util.inspect.custom'),
        isError: value => value instanceof Error,
        join(output, separator) {
          let text = '';
          if (output.length !== 0) {
            const last = output.length - 1;
            for (let i = 0; i < last; i++) {
              text += output[i];
              text += separator;
            }
            text += output[last];
          }
          return text;
        },
        removeColors: text => String.prototype.replace.call(text, colorRegExp, ''),
      },
      'internal/errors': { isStackOverflowError: () => false },
      'internal/util/types': types,
      'internal/assert': Object.assign((value, message) => {
        if (!value) throw new Error(message ?? 'assertion failed');
      }, { fail: message => { throw new Error(message); } }),
      'internal/bootstrap/realm': { BuiltinModule: { exists: () => false } },
      'internal/validators': {
        kValidateObjectAllowArray: 1,
        kValidateObjectAllowNullable: 2,
        kValidateObjectAllowFunction: 4,
        validateObject(value, name, options = 0) {
          if (value === null && options & 2 || Array.isArray(value) && options & 1
              || typeof value === 'function' && options & 4) return;
          if (value === null || typeof value !== 'object' || Array.isArray(value)) throw argType(name, 'of type object', value);
        },
        validateString(value, name) {
          if (typeof value !== 'string') throw argType(name, 'of type string', value);
        },
      },
      buffer: bufferModule,
      // No URL class exists inside QuickJS, so no value is a URL.
      'internal/url': {
        URL: globalThis.URL ?? function URL() {},
        pathToFileURL: () => unavailable('util', 'util.inspect of a file path as a URL'),
      },
    };
    const require = name => {
      if (!(name in internal)) unavailable('util', 'util.inspect of a value that needs ' + name);
      return internal[name];
    };
    const internalBinding = name => name === 'util' ? utilBinding : name === 'config' ? { hasIntl: false }
      : unavailable('util', 'util.inspect (binding ' + name + ')');
    const module = { exports: {} };
    loadInspect(primordials, internalBinding, require, module, module.exports);
    return module.exports;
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
