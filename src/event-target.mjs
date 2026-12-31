// Web/Node.js `Event`, `CustomEvent` and `EventTarget` (WHATWG DOM Events semantics),
// written as plain TypeScript before the program is lowered.
import ts from 'typescript';

const K = ts.SyntaxKind;

const EVENT_API = new Map([
  ['Event', '__TsrEvent'],
  ['CustomEvent', '__TsrCustomEvent'],
  ['EventTarget', '__TsrEventTarget'],
  ['EventInit', '__TsrEventInit'],
  ['CustomEventInit', '__TsrCustomEventInit'],
  ['EventListener', '__TsrEventListener'],
  ['EventListenerObject', '__TsrEventListenerObject'],
  ['EventListenerOrEventListenerObject', '__TsrEventListenerOrObject'],
  ['EventListenerOptions', '__TsrEventListenerOptions'],
  ['AddEventListenerOptions', '__TsrAddEventListenerOptions'],
]);

const VALUE_NAMES = new Set(['Event', 'CustomEvent', 'EventTarget']);

export const EVENT_TARGET_RE = /\b(?:EventTarget|CustomEvent|Event|EventInit|CustomEventInit|EventListener|EventListenerObject|EventListenerOrEventListenerObject|EventListenerOptions|AddEventListenerOptions)\b/u;

function isLibrarySymbol(symbol, name) {
  if (!symbol || symbol.name !== name) return false;
  const declarations = symbol.declarations ?? [];
  return declarations.length > 0 && declarations.every(decl => decl.getSourceFile().isDeclarationFile);
}

function isDeclarationName(node) {
  const p = node.parent;
  if (!p) return false;
  if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p)
      || ts.isClassDeclaration(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p)
      || ts.isEnumDeclaration(p) || ts.isModuleDeclaration(p) || ts.isPropertyDeclaration(p)
      || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isMethodSignature(p)
      || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)
      || ts.isPropertyAssignment(p) || ts.isEnumMember(p) || ts.isTypeParameterDeclaration(p))
      && p.name === node) return true;
  if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p)
      || ts.isNamespaceImport(p) || ts.isBindingElement(p) && p.propertyName === node) return true;
  return false;
}

function isEventTargetType(checker, type, seen = new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  if (type.isUnion?.()) return type.types.some(t => isEventTargetType(checker, t, seen));
  const sym = type.symbol ?? type.aliasSymbol;
  if (!sym) return false;
  if (sym.name === 'AbortSignal') return false;
  if (isLibrarySymbol(sym, 'EventTarget')) return true;
  for (const base of checker.getBaseTypes(type) ?? []) {
    if (isEventTargetType(checker, base, seen)) return true;
  }
  return false;
}

// Whether `node` is a parameter of a function given to an AbortSignal (`signal.onabort = (e: Event) => ...`,
// `signal.addEventListener('abort', (e: Event) => ...)`). An AbortSignal is not one of the
// classes written here, so its events keep their library type.
function abortListenerParameter(checker, node) {
  if (!ts.isParameter(node) || !(ts.isArrowFunction(node.parent) || ts.isFunctionExpression(node.parent))) return false;
  let listener = node.parent;
  while (ts.isParenthesizedExpression(listener.parent)) listener = listener.parent;
  const host = listener.parent;
  const member = ts.isBinaryExpression(host) && host.operatorToken.kind === K.EqualsToken && host.right === listener ? host.left
    : ts.isCallExpression(host) && host.arguments.includes(listener) ? host.expression : undefined;
  if (!member || !ts.isPropertyAccessExpression(member)) return false;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(member.expression));
  return isLibrarySymbol(type.symbol, 'AbortSignal');
}

function isListenerObjectType(checker, type) {
  if (!type) return false;
  if (type.getCallSignatures?.().length) return false;
  return Boolean(type.getProperty?.('handleEvent'));
}

function isInstanceofRight(node) {
  const p = node.parent;
  return Boolean(p && ts.isBinaryExpression(p) && p.operatorToken.kind === K.InstanceOfKeyword && p.right === node);
}

function runtimeSource(hasAbortSignal, hasCustomEvent) {
  const signalField = hasAbortSignal ? '\n  signal?: AbortSignal;' : '';
  const signalLogic = hasAbortSignal ? `
    const signal = typeof options === 'object' && options !== null ? options.signal : undefined;
    if (signal !== undefined && signal.aborted) return;` : '';
  const signalHook = hasAbortSignal ? `
    if (signal !== undefined) {
      signal.addEventListener('abort', () => {
        entry.removed = true;
        this.__tsrDropId(eventType, entry.id);
      });
    }` : '';
  const customEventClasses = hasCustomEvent ? `
export class __TsrCustomEventBase extends __TsrEvent {}
export class __TsrEmptyCustomEvent extends __TsrCustomEventBase {
  readonly detail: null = null;
  constructor(eventType: string, options?: __TsrEventInit) {
    super(eventType, options);
  }
}
export class __TsrCustomEvent<T = unknown> extends __TsrCustomEventBase {
  readonly detail: T;
  constructor(eventType: string, options?: __TsrCustomEventInit<T>) {
    super(eventType, options);
    this.detail = options!.detail as T;
  }
}` : '';

  return `export interface __TsrEventInit {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
}
export interface __TsrCustomEventInit<T = unknown> extends __TsrEventInit {
  detail?: T;
}
export interface __TsrEventListenerOptions {
  capture?: boolean;
}
export interface __TsrAddEventListenerOptions extends __TsrEventListenerOptions {
  once?: boolean;
  passive?: boolean;${signalField}
}
export type __TsrEventListener = (evt: __TsrEvent) => void;
export interface __TsrEventListenerObject {
  handleEvent(object: __TsrEvent): void;
}
export type __TsrEventListenerOrObject = __TsrEventListener | __TsrEventListenerObject;
class __TsrEventListenerEntry {
  fn: __TsrEventListener;
  capture: boolean;
  once: boolean;
  removed: boolean = false;
  id: number;
  constructor(fn: __TsrEventListener, capture: boolean, once: boolean, id: number) {
    this.fn = fn;
    this.capture = capture;
    this.once = once;
    this.id = id;
  }
}
export class __TsrEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted: boolean = false;
  readonly timeStamp: number;
  target: __TsrEventTarget | null = null;
  currentTarget: __TsrEventTarget | null = null;
  eventPhase: number = 0;
  defaultPrevented: boolean = false;
  __tsrStopPropagation: boolean = false;
  __tsrStopImmediate: boolean = false;
  __tsrDispatching: boolean = false;
  static readonly NONE: number = 0;
  static readonly CAPTURING_PHASE: number = 1;
  static readonly AT_TARGET: number = 2;
  static readonly BUBBLING_PHASE: number = 3;
  readonly NONE: number = 0;
  readonly CAPTURING_PHASE: number = 1;
  readonly AT_TARGET: number = 2;
  readonly BUBBLING_PHASE: number = 3;
  constructor(eventType: string, options?: __TsrEventInit) {
    this.type = eventType;
    this.bubbles = Boolean(options?.bubbles);
    this.cancelable = Boolean(options?.cancelable);
    this.composed = Boolean(options?.composed);
    this.timeStamp = performance.now();
  }
  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.__tsrStopPropagation = true;
  }
  stopImmediatePropagation(): void {
    this.__tsrStopPropagation = true;
    this.__tsrStopImmediate = true;
  }
  composedPath(): __TsrEventTarget[] {
    return this.currentTarget !== null ? [this.currentTarget] : [];
  }
  get srcElement(): __TsrEventTarget | null {
    return this.target;
  }
  get returnValue(): boolean {
    return !this.defaultPrevented;
  }
  set returnValue(value: boolean) {
    if (!value) this.preventDefault();
  }
  get cancelBubble(): boolean {
    return this.__tsrStopPropagation;
  }
  set cancelBubble(value: boolean) {
    if (value) this.__tsrStopPropagation = true;
  }
}${customEventClasses}
export class __TsrEventTarget {
  __tsrListeners: Map<string, __TsrEventListenerEntry[]> = new Map();
  __tsrNextId: number = 0;
  __tsrDropId(eventType: string, id: number): void {
    const cur = this.__tsrListeners.get(eventType);
    if (cur === undefined) return;
    for (let i = 0; i < cur.length; i++) {
      if (cur[i]!.id === id) {
        cur.splice(i, 1);
        return;
      }
    }
  }
  addEventListener(
    eventType: string,
    listener: __TsrEventListener | null,
    options?: boolean | __TsrAddEventListenerOptions,
  ): void {
    if (listener === null) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const once = typeof options === 'object' && options !== null ? Boolean(options.once) : false;${signalLogic}
    let list = this.__tsrListeners.get(eventType);
    if (list === undefined) {
      list = [];
      this.__tsrListeners.set(eventType, list);
    }
    for (const item of list) {
      if (!item.removed && item.capture === capture && item.fn === listener) return;
    }
    const entry = new __TsrEventListenerEntry(listener, capture, once, this.__tsrNextId++);
    list.push(entry);${signalHook}
  }
  removeEventListener(
    eventType: string,
    listener: __TsrEventListener | null,
    options?: boolean | __TsrEventListenerOptions,
  ): void {
    if (listener === null) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this.__tsrListeners.get(eventType);
    if (list === undefined) return;
    for (let i = 0; i < list.length; i++) {
      const item = list[i]!;
      if (!item.removed && item.capture === capture && item.fn === listener) {
        item.removed = true;
        list.splice(i, 1);
        return;
      }
    }
  }
  dispatchEvent(event: __TsrEvent): boolean {
    if (event.__tsrDispatching) {
      throw new Error('The event is already being dispatched.');
    }
    event.__tsrDispatching = true;
    event.__tsrStopPropagation = false;
    event.__tsrStopImmediate = false;
    event.target = this;
    event.currentTarget = this;
    event.eventPhase = 2;
    try {
      const list = this.__tsrListeners.get(event.type);
      if (list !== undefined) {
        const snapshot = list.slice();
        for (const entry of snapshot) {
          if (entry.removed) continue;
          if (entry.once) {
            entry.removed = true;
            this.__tsrDropId(event.type, entry.id);
          }
          entry.fn(event);
          if (event.__tsrStopImmediate) break;
        }
      }
    } finally {
      event.currentTarget = null;
      event.eventPhase = 0;
      event.__tsrDispatching = false;
    }
    return !event.defaultPrevented;
  }
}`;
}

// Whether the events of the program all come from the browser: it only names the types, beside
// others of the DOM (`(area: HTMLElement) => area.addEventListener('click', (event: Event) => ...)`),
// and never makes, extends or tests for one. The types then stay the library's.
function browserEvents(checker, files) {
  let made = false, dom = false;
  for (const file of files) {
    if (!EVENT_TARGET_RE.test(file.text)) continue;
    (function visit(node) {
      if (made) return;
      if (ts.isIdentifier(node) && VALUE_NAMES.has(node.text)) {
        const parent = node.parent;
        const type = ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent) && !(ts.isHeritageClause(parent.parent)
          && parent.parent.token === K.ExtendsKeyword && ts.isClassLike(parent.parent.parent));
        if (!type && !isDeclarationName(node) && isLibrarySymbol(checker.getSymbolAtLocation(node), node.text)) made = true;
      } else if (ts.isTypeReferenceNode(node) && !dom) {
        const type = checker.getTypeAtLocation(node);
        dom = Boolean(type.isClassOrInterface?.()) && !EVENT_API.has(type.symbol?.name) && isEventTargetType(checker, type)
          && isLibrarySymbol(type.symbol, type.symbol.name);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  return dom && !made;
}

export function lowerEventTarget({ checker, files, context }) {
  if (browserEvents(checker, files)) return;
  const rewrites = new Map(); // file -> [{ node, replacement }]
  let hasAbortSignal = false;
  let hasCustomEvent = false;
  for (const file of files) {
    if (!EVENT_TARGET_RE.test(file.text)) continue;
    const fileRewrites = [];
    const visit = node => {
      if (abortListenerParameter(checker, node)) return;
      if (ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length >= 2
          && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
          && (node.expression.name.text === 'addEventListener' || node.expression.name.text === 'removeEventListener')) {
        const recvType = checker.getTypeAtLocation(node.expression.expression);
        if (isEventTargetType(checker, recvType)) {
          const arg = node.arguments[1];
          const listenerType = checker.getTypeAtLocation(arg);
          if (isListenerObjectType(checker, listenerType)) {
            const raw = arg.getText(file);
            fileRewrites.push({
              node: arg,
              replacement: () => `(${raw}).handleEvent`,
            });
          }
        }
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'CustomEvent') {
        const sym = checker.getSymbolAtLocation(node.expression);
        if (isLibrarySymbol(sym, 'CustomEvent')) {
          hasCustomEvent = true;
          const args = node.arguments ?? [];
          const opts = args[1];
          const hasDetail = opts && (!ts.isObjectLiteralExpression(opts)
            || opts.properties.some(p => ts.isSpreadAssignment(p)
              || (p.name && ts.isIdentifier(p.name) && p.name.text === 'detail')));
          if (!hasDetail) {
            const typeArg = args[0] ? args[0].getText(file) : "''";
            const optArg = opts ? `, ${opts.getText(file)}` : '';
            fileRewrites.push({ node, replacement: () => `new __TsrEmptyCustomEvent(${typeArg}${optArg})` });
            return;
          }
        }
      }
      if (ts.isPropertyAccessExpression(node) && !node.questionDotToken
          && ts.isIdentifier(node.expression) && node.expression.text === 'globalThis'
          && VALUE_NAMES.has(node.name.text)) {
        const sym = checker.getSymbolAtLocation(node.name);
        if (isLibrarySymbol(sym, node.name.text)) {
          if (node.name.text === 'CustomEvent') hasCustomEvent = true;
          const target = node.name.text === 'CustomEvent' && isInstanceofRight(node)
            ? '__TsrCustomEventBase' : EVENT_API.get(node.name.text);
          fileRewrites.push({ node, replacement: () => target });
          return;
        }
      }
      if (ts.isIdentifier(node) && EVENT_API.has(node.text)) {
        const name = node.text;
        const parent = node.parent;
        if (!isDeclarationName(node)
            && !(ts.isPropertyAccessExpression(parent) && parent.name === node)
            && !(ts.isQualifiedName(parent) && parent.right === node)) {
          const sym = checker.getSymbolAtLocation(node);
          if (isLibrarySymbol(sym, name)) {
            const isTypePos = (ts.isTypeReferenceNode(parent) && parent.typeName === node)
              || (ts.isExpressionWithTypeArguments(parent) && parent.expression === node);
            if (isTypePos || VALUE_NAMES.has(name)) {
              if (name === 'CustomEvent') hasCustomEvent = true;
              const target = name === 'CustomEvent' && isInstanceofRight(node)
                ? '__TsrCustomEventBase' : EVENT_API.get(name);
              fileRewrites.push({ node, replacement: () => target });
              return;
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    if (fileRewrites.length) {
      rewrites.set(file, fileRewrites);
      if (!hasAbortSignal) {
        const sym = checker.resolveName('AbortSignal', file, ts.SymbolFlags.Type | ts.SymbolFlags.Value, false);
        if (sym) hasAbortSignal = true;
      }
    }
  }
  if (!rewrites.size) return;

  const home = [...rewrites.keys()][0];
  context(home).helper('__TsrEventTargetRuntime', runtimeSource(hasAbortSignal, hasCustomEvent));

  const exportedNames = [...EVENT_API.values(), ...(hasCustomEvent ? ['__TsrCustomEventBase', '__TsrEmptyCustomEvent'] : [])].join(', ');
  for (const [file, list] of rewrites) {
    const ctx = context(file);
    if (file !== home) {
      const specifier = relativeSpecifier(file.fileName, home.fileName);
      ctx.helper('__TsrEventTargetImport', `import { ${exportedNames} } from ${JSON.stringify(specifier)};`);
    }
    for (const { node, replacement } of list) {
      ctx.override(node, () => replacement(ctx));
    }
  }
}

function relativeSpecifier(from, to) {
  const parts = from.split('/').slice(0, -1);
  const target = to.split('/');
  let shared = 0;
  while (shared < parts.length && shared < target.length - 1 && parts[shared] === target[shared]) shared++;
  const up = parts.length - shared;
  const path = (up ? '../'.repeat(up) : './') + target.slice(shared).join('/');
  return path.replace(/\.(m|c)?tsx?$/u, '');
}
