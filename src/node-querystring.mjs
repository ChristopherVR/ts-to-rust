// `node:querystring` (`parse`, `decode`, `stringify`, `encode`, `escape`, `unescape`),
// written as plain TypeScript before the program is lowered.
import ts from 'typescript';
import { importedMeaning, moduleImports } from './node-modules-rewrite.mjs';

const MODULES = new Set(['node:querystring', 'querystring']);
const SUPPORTED = new Set(['parse', 'decode', 'stringify', 'encode', 'escape', 'unescape']);
const TYPE_FLAGS = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;

const QS_BASE_HELPERS = `function __tsrQsEscape(str: string): string {
  return encodeURIComponent(str);
}
function __tsrQsUnescape(str: string): string {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}`;

const QS_PARSE_HELPER = `function __tsrQsParse(
  str: string,
  sep?: string,
  eq?: string,
  options?: { maxKeys?: number },
): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = {};
  if (str.length === 0) return out;
  const s = sep !== undefined && sep.length > 0 ? sep : '&';
  const e = eq !== undefined && eq.length > 0 ? eq : '=';
  const maxKeys = options?.maxKeys !== undefined ? options.maxKeys : 1000;
  const parts = str.split(s);
  const limit = maxKeys > 0 && parts.length > maxKeys ? maxKeys : parts.length;
  for (let i = 0; i < limit; i++) {
    const part = parts[i]!.replaceAll('+', '%20');
    const idx = part.indexOf(e);
    const rawKey = idx >= 0 ? part.slice(0, idx) : part;
    const rawVal = idx >= 0 ? part.slice(idx + e.length) : '';
    const key = __tsrQsUnescape(rawKey);
    const val = __tsrQsUnescape(rawVal);
    const existing = out[key];
    if (existing === undefined) {
      out[key] = val;
    } else if (Array.isArray(existing)) {
      existing.push(val);
    } else {
      out[key] = [existing, val];
    }
  }
  return out;
}`;

function formatExpr(expr, type, checker) {
  if (type.flags & ts.TypeFlags.StringLike) return `__tsrQsEscape(${expr})`;
  if (type.flags & ts.TypeFlags.NumberLike) return `(Number.isFinite(${expr}) ? String(${expr}) : '')`;
  if (type.flags & ts.TypeFlags.BooleanLike) return `(${expr} ? 'true' : 'false')`;
  if (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) return `''`;
  return `(typeof ${expr} === 'string' ? __tsrQsEscape(${expr}) : typeof ${expr} === 'number' ? (Number.isFinite(${expr}) ? String(${expr}) : '') : typeof ${expr} === 'boolean' ? (${expr} ? 'true' : 'false') : '')`;
}

function appendValueCode(partsVar, ksExpr, valExpr, type, checker) {
  const nonNull = type.isUnion?.()
    ? type.types.filter(t => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)))
    : [type];
  const arrayType = nonNull.find(t => checker.isArrayType(t));
  if (arrayType && nonNull.length === 1) {
    const elemType = checker.getTypeArguments(arrayType)[0];
    return `for (const __v of ${valExpr}) { ${partsVar}.push(${ksExpr} + ${formatExpr('__v', elemType, checker)}); }`;
  }
  if (arrayType) {
    const elemType = checker.getTypeArguments(arrayType)[0];
    return `if (Array.isArray(${valExpr})) { for (const __v of ${valExpr}) { ${partsVar}.push(${ksExpr} + ${formatExpr('__v', elemType, checker)}); } } else { ${partsVar}.push(${ksExpr} + ${formatExpr(valExpr, type, checker)}); }`;
  }
  return `${partsVar}.push(${ksExpr} + ${formatExpr(valExpr, type, checker)});`;
}

export function lowerQuerystring({ checker, file, fail, override, helper, textOf }) {
  const { statements, bindings } = moduleImports(file, checker, MODULES, fail);
  if (!statements.length) return;
  for (const binding of bindings.values()) {
    if (binding.name && !SUPPORTED.has(binding.name) && !binding.typeOnly) {
      fail(binding.element, `node:querystring's ${binding.name} is not supported`);
    }
  }
  let usedBase = false;
  let usedParse = false;
  let strCount = 0;

  const visit = node => {
    if (ts.isCallExpression(node) && !node.questionDotToken) {
      let fnName;
      if (ts.isIdentifier(node.expression)) {
        const found = importedMeaning(node.expression, checker, bindings);
        if (found?.name && SUPPORTED.has(found.name)) fnName = found.name;
      } else if (ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken
          && ts.isIdentifier(node.expression.expression)) {
        const found = importedMeaning(node.expression.expression, checker, bindings);
        if (found?.namespace) {
          if (!SUPPORTED.has(node.expression.name.text)) {
            fail(node, `node:querystring.${node.expression.name.text} is not supported`);
          }
          fnName = node.expression.name.text;
        }
      }
      if (fnName) {
        usedBase = true;
        if (fnName === 'escape') {
          override(node, () => `__tsrQsEscape(${node.arguments.map(a => textOf(a)).join(', ')})`);
          return;
        }
        if (fnName === 'unescape') {
          override(node, () => `__tsrQsUnescape(${node.arguments.map(a => textOf(a)).join(', ')})`);
          return;
        }
        if (fnName === 'parse' || fnName === 'decode') {
          usedParse = true;
          override(node, () => `__tsrQsParse(${node.arguments.map(a => textOf(a)).join(', ')})`);
          return;
        }
        if (fnName === 'stringify' || fnName === 'encode') {
          const args = node.arguments;
          if (!args.length) {
            override(node, () => `''`);
            return;
          }
          const objArg = args[0];
          const objType = checker.getTypeAtLocation(objArg);
          const typeStr = checker.typeToString(objType, objArg, TYPE_FLAGS);
          const name = `__tsrQsStringify_${strCount++}`;
          const indexInfos = checker.getIndexInfosOfType(objType);
          let body;
          if (indexInfos.length > 0) {
            const valType = indexInfos[0].type;
            body = `  for (const [__k, __val] of Object.entries(__obj)) {
    const __ks = __tsrQsEscape(__k) + __e;
    ${appendValueCode('__parts', '__ks', '__val', valType, checker)}
  }`;
          } else {
            const lines = [];
            for (const prop of objType.getProperties()) {
              const propType = checker.getTypeOfSymbolAtLocation(prop, objArg);
              const keyLit = JSON.stringify(prop.name);
              const access = /^[A-Za-z_$][\w$]*$/u.test(prop.name) ? `__obj.${prop.name}` : `__obj[${keyLit}]`;
              lines.push(`  { const __ks = __tsrQsEscape(${keyLit}) + __e; const __val = ${access}; ${appendValueCode('__parts', '__ks', '__val', propType, checker)} }`);
            }
            body = lines.join('\n');
          }
          helper(name, `function ${name}(__obj: ${typeStr}, __sep?: string, __eq?: string): string {
  const __s = __sep !== undefined ? __sep : '&';
  const __e = __eq !== undefined ? __eq : '=';
  const __parts: string[] = [];
${body}
  return __parts.join(__s);
}`);
          override(node, () => `${name}(${args.map(a => textOf(a)).join(', ')})`);
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (usedBase) helper('__tsrQsBase', QS_BASE_HELPERS);
  if (usedParse) helper('__tsrQsParse', QS_PARSE_HELPER);
  for (const statement of statements) override(statement, () => '');
}
