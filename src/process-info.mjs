// Information about the running process (see docs/language/host-apis.md#process-information):
// `process.memoryUsage()` and `memoryUsage.rss()`, `cpuUsage`, `resourceUsage`, `emitWarning`,
// `ppid`, `title`, `execPath` and `argv0`. Each is written as a plain function of the module
// over the host layer's readings (native/src/host/procinfo.rs), so the objects they return are
// ordinary records.
import ts from 'typescript';
import { isNodeProcess } from './process-imports.mjs';

// The host operations of the helpers' ambient functions.
export const PROCESS_INFO_OPS = [
  ['__tsrProcessRss', ['process.rss', [], 'f64']],
  ['__tsrProcessHeapUsed', ['process.heapUsed', [], 'f64']],
  ['__tsrProcessHeapTotal', ['process.heapTotal', [], 'f64']],
  ['__tsrProcessCpu', ['process.cpu', [], 'array<f64>']],
  ['__tsrProcessResources', ['process.resources', [], 'array<f64>']],
  ['__tsrProcessPpid', ['process.ppid', [], 'f64']],
  ['__tsrProcessTitle', ['process.title', [], 'text']],
  ['__tsrProcessSetTitle', ['process.setTitle', ['text'], 'void']],
  ['__tsrProcessExecPath', ['process.execPath', [], 'text']],
  ['__tsrProcessArgv0', ['process.argv0', [], 'text']],
  ['__tsrProcessWarningPid', ['process.pid', [], 'f64']],
  ['__tsrProcessWarningHint', ['process.warningHint', [], 'bool']],
];

// A warning is written from a `process.nextTick` callback, so a synchronous export that warns
// runs the event loop.
export const PROCESS_LOOP_OPS = new Set(['__tsrProcessWarningPid']);

export const PROCESS_INFO = /\bprocess\s*\??\.\s*(?:memoryUsage|cpuUsage|resourceUsage|emitWarning|ppid|title|execPath|argv0)\b/u;

const declared = (name, result, params = '') => `declare function ${name}(${params}): ${result};`;

const RESOURCES = ['userCPUTime', 'systemCPUTime', 'maxRSS', 'sharedMemorySize', 'unsharedDataSize', 'unsharedStackSize',
  'minorPageFault', 'majorPageFault', 'swappedOut', 'fsRead', 'fsWrite', 'ipcSent', 'ipcReceived', 'signalsCount',
  'voluntaryContextSwitches', 'involuntaryContextSwitches'];

// Node.js's `process.cpuUsage` checks the earlier reading it is given.
const checked = name => `if (!(previous.${name} >= 0 && previous.${name} <= 9007199254740991)) {
    throw new RangeError(\`The property 'prevValue.${name}' is invalid. Received \${previous.${name}}\`);
  }`;

const HELPERS = {
  __tsrProcessRss: declared('__tsrProcessRss', 'number'),
  __tsrProcessHeapUsed: declared('__tsrProcessHeapUsed', 'number'),
  __tsrProcessHeapTotal: declared('__tsrProcessHeapTotal', 'number'),
  // Memory outside the program's heap does not exist here, so `external` and `arrayBuffers`
  // are 0 and buffers count in `heapUsed`.
  __tsrMemoryUsage: `function __tsrMemoryUsage(): NodeJS.MemoryUsage {
  const heapUsed = __tsrProcessHeapUsed();
  const peak = __tsrProcessHeapTotal();
  return { rss: __tsrProcessRss(), heapTotal: peak < heapUsed ? heapUsed : peak, heapUsed: heapUsed, external: 0, arrayBuffers: 0 };
}`,
  __tsrProcessCpu: declared('__tsrProcessCpu', 'number[]'),
  __tsrCpuUsage: `function __tsrCpuUsage(previous?: NodeJS.CpuUsage): NodeJS.CpuUsage {
  if (previous !== undefined) {
    ${checked('user')}
    ${checked('system')}
  }
  const now = __tsrProcessCpu();
  const user = now[0]!;
  const system = now[1]!;
  if (previous === undefined) return { user: user, system: system };
  return { user: user - previous.user, system: system - previous.system };
}`,
  __tsrProcessResources: declared('__tsrProcessResources', 'number[]'),
  __tsrResourceUsage: `function __tsrResourceUsage(): NodeJS.ResourceUsage {
  const now = __tsrProcessResources();
  return { ${RESOURCES.map((name, index) => `${name}: now[${index}]!`).join(', ')} };
}`,
  __tsrProcessPpid: declared('__tsrProcessPpid', 'number'),
  __tsrProcessTitle: declared('__tsrProcessTitle', 'string'),
  __tsrProcessSetTitle: declared('__tsrProcessSetTitle', 'void', 'title: string'),
  __tsrProcessExecPath: declared('__tsrProcessExecPath', 'string'),
  __tsrProcessArgv0: declared('__tsrProcessArgv0', 'string'),
  __tsrProcessWarningPid: declared('__tsrProcessWarningPid', 'number'),
  __tsrProcessWarningHint: declared('__tsrProcessWarningHint', 'boolean'),
  // lib/internal/process/warning.js: the line Node.js's own 'warning' listener writes, from a
  // `process.nextTick` callback; only the first warning says how to trace it.
  __tsrShowWarning: `function __tsrShowWarning(name: string, shown: string, code: string | undefined, detail: string | undefined): void {
  if (process.env.NODE_NO_WARNINGS === '1') return;
  let text = '(node:' + String(__tsrProcessWarningPid()) + ') ';
  if (code !== undefined && code !== '') text += '[' + code + '] ';
  text += shown;
  if (detail !== undefined) text += '\\n' + detail;
  if (__tsrProcessWarningHint()) {
    const flag = name === 'DeprecationWarning' ? '--trace-deprecation' : '--trace-warnings';
    text += '\\n(Use \`node ' + flag + ' ...\` to show where the warning was created)';
  }
  process.stderr.write(text + '\\n');
}`,
  __tsrWarningText: `function __tsrWarningText(name: string, message: string): string {
  return message === '' ? name : name + ': ' + message;
}`,
  __tsrEmitWarning: `function __tsrEmitWarning(message: string, type?: string, code?: string): void {
  const name = type === undefined || type === '' ? 'Warning' : type;
  process.nextTick((): void => __tsrShowWarning(name, __tsrWarningText(name, message), code, undefined));
}`,
  __tsrEmitWarningOptions: `function __tsrEmitWarningOptions(message: string, options: { type?: string; code?: string; detail?: string }): void {
  const type = options.type;
  const name = type === undefined || type === '' ? 'Warning' : type;
  const code = options.code;
  const detail = options.detail;
  process.nextTick((): void => __tsrShowWarning(name, __tsrWarningText(name, message), code, detail));
}`,
  __tsrEmitWarningError: `function __tsrEmitWarningError(warning: Error): void {
  process.nextTick((): void => __tsrShowWarning(warning.name, String(warning), undefined, undefined));
}`,
};

// The helpers each one uses.
const USES = {
  __tsrMemoryUsage: ['__tsrProcessHeapUsed', '__tsrProcessHeapTotal', '__tsrProcessRss'],
  __tsrCpuUsage: ['__tsrProcessCpu'],
  __tsrResourceUsage: ['__tsrProcessResources'],
  __tsrShowWarning: ['__tsrProcessWarningPid', '__tsrProcessWarningHint'],
  __tsrEmitWarning: ['__tsrShowWarning', '__tsrWarningText'],
  __tsrEmitWarningOptions: ['__tsrShowWarning', '__tsrWarningText'],
  __tsrEmitWarningError: ['__tsrShowWarning'],
};

export function lowerProcessInfo({ checker, file, fail, override, textOf, helper }) {
  const isProcess = node => isNodeProcess(node, checker);
  const use = name => {
    for (const used of USES[name] ?? []) use(used);
    helper(name, HELPERS[name]);
    return name;
  };
  const replace = (node, name, args = () => '') => {
    use(name);
    override(node, () => `${name}(${args()})`);
  };
  // `process.name`, read by a plain access.
  const member = node => ts.isPropertyAccessExpression(node) && !node.questionDotToken && isProcess(node.expression)
    ? node.name.text : undefined;
  const MEMBERS = { ppid: '__tsrProcessPpid', title: '__tsrProcessTitle', execPath: '__tsrProcessExecPath', argv0: '__tsrProcessArgv0' };
  const texts = args => args.map(textOf).join(', ');

  const call = node => {
    const callee = node.expression;
    let name = member(callee);
    // `process.memoryUsage.rss()`.
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && callee.name.text === 'rss'
        && member(callee.expression) === 'memoryUsage') name = 'rss';
    if (!['memoryUsage', 'rss', 'cpuUsage', 'resourceUsage', 'emitWarning'].includes(name)) return;
    if (node.questionDotToken || node.arguments.some(ts.isSpreadElement)) {
      fail(node, `process.${name} is called directly, with plain arguments`);
    }
    const args = [...node.arguments];
    if (name === 'memoryUsage' || name === 'resourceUsage' || name === 'rss') {
      const what = name === 'rss' ? 'memoryUsage.rss' : name;
      if (args.length) fail(node, `process.${what} takes no arguments`);
      replace(node, { memoryUsage: '__tsrMemoryUsage', resourceUsage: '__tsrResourceUsage', rss: '__tsrProcessRss' }[name]);
    } else if (name === 'cpuUsage') {
      if (args.length > 1) fail(node, 'process.cpuUsage takes an optional earlier reading');
      replace(node, '__tsrCpuUsage', () => texts(args));
    } else {
      warning(node, args);
    }
  };

  const textType = type => (type.isUnion() ? type.types : [type])
    .every(part => part.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Undefined));

  // `process.emitWarning(warning, type?, code?)` and `(warning, options)`.
  const warning = (node, args) => {
    if (!ts.isExpressionStatement(node.parent) && !(ts.isArrowFunction(node.parent) && node.parent.body === node)) {
      fail(node, 'process.emitWarning returns nothing: call it as a statement');
    }
    const usage = 'process.emitWarning takes a message with an optional type and code or options, or an Error';
    if (args.length < 1 || args.length > 3) fail(node, usage);
    const first = checker.getTypeAtLocation(args[0]);
    if (textType(first) && !(first.flags & ts.TypeFlags.Undefined)) {
      if (args.length === 2 && !textType(checker.getTypeAtLocation(args[1]))) {
        const options = checker.getTypeAtLocation(args[1]);
        const unknown = options.getProperties().find(property => !['type', 'code', 'detail'].includes(property.name));
        if (unknown) fail(args[1], `the ${unknown.name} option of process.emitWarning is unsupported`);
        replace(node, '__tsrEmitWarningOptions', () => texts(args));
        return;
      }
      if (!args.slice(1).every(arg => textType(checker.getTypeAtLocation(arg)))) fail(node, usage);
      replace(node, '__tsrEmitWarning', () => texts(args));
      return;
    }
    // An Error: its `name` and `message` are what Node.js prints.
    if (args.length !== 1 || !first.getProperty('message') || !first.getProperty('name')
        || first.getProperty('code') || first.getProperty('detail')) fail(node, usage);
    replace(node, '__tsrEmitWarningError', () => texts(args));
  };

  (function visit(node) {
    ts.forEachChild(node, visit);
    if (ts.isCallExpression(node)) {
      call(node);
      return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && member(node.left) === 'title') {
      if (!ts.isExpressionStatement(node.parent)) fail(node, 'process.title is assigned by a statement of its own');
      replace(node, '__tsrProcessSetTitle', () => textOf(node.right));
      return;
    }
    const name = member(node);
    if (name === undefined || !Object.hasOwn(MEMBERS, name)) return;
    const parent = node.parent;
    // Assignments are written above (or left to be refused); `typeof` is known from the type.
    if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
        && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return;
    if (ts.isTypeOfExpression(parent)) return;
    replace(node, MEMBERS[name]);
  })(file);
}
