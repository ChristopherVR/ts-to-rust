// How console output and util.inspect show errors (native/src/emitter/error_inspect.rs). Node.js
// prints an Error with its stack trace and then its own properties. A compiled program has the
// same first line and properties, and one frame, `at <compiled>`, where Node.js lists the frames
// of the running program (see docs/language/errors.md).
import ts from 'typescript';

// Whether the program may show an error or read its stack: the classes extending Error then keep
// their stack, as it is when it is first read.
export function showsErrors(modules) {
  const scan = node => ts.isIdentifier(node) && ['console', 'stack', '__tsrUtilInspect', '__tsrUtilFormat'].includes(node.text)
    || ts.isStringLiteral(node) && node.text === 'stack' || Boolean(ts.forEachChild(node, child => scan(child) || undefined));
  return [...modules].some(module => !module.isDeclarationFile && scan(module));
}

// Whether a class passes options to its base constructor (`super(message, { cause })`): the
// classes extending Error then keep a cause.
// `new Failure(message, { cause })`, where the class may leave its constructor to Error.
const givesCause = node => ts.isNewExpression(node) && node.arguments?.length > 1
  && ts.isObjectLiteralExpression(node.arguments[1]) && node.arguments[1].properties.some(property =>
    property.name && ts.isIdentifier(property.name) && property.name.text === 'cause');

export function passesErrorOptions(modules) {
  const scan = node => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword && node.arguments.length > 1
    || givesCause(node) || Boolean(ts.forEachChild(node, child => scan(child) || undefined));
  return [...modules].some(module => !module.isDeclarationFile && scan(module));
}

export function createErrorShapes({ inspectTable, classes, errorRoot, errorOwnFields, className, fieldShape, instanceShape,
  thrownClasses, classType, fail }) {
  let entry;

  // The classes extending Error whose own `toString` util.format's `%s` would call.
  const convertible = () => errorClasses().some(info => {
    for (let current = info; current && current !== errorRoot(); current = current.base) {
      if (current.members.has('toString')) return true;
    }
    return false;
  });

  function errorClasses() {
    return classes().filter(info => errorRoot() && info.root === errorRoot() && !info.synthetic && !info.template && !info.abstract);
  }

  function classShape(info, node) {
    const unsupported = what => fail(node, `console output and util.inspect of ${what} are unsupported`);
    const label = className(info);
    if (!label) unsupported('an error of an anonymous class');
    let named = false;
    for (let current = info; current && current !== errorRoot(); current = current.base) {
      if (current.index) unsupported('an error class with an index signature');
      for (const [key, member] of current.members) {
        if (key === '@@toStringTag' || key.includes('inspect.custom')) unsupported(`an error class with ${key.slice(2)}`);
        if (key === 'name' && member.kind === 'accessor') named = true;
      }
    }
    // The enumerable own properties, then `name` and `message` for a value assigned after the
    // stack was first read.
    const fields = errorOwnFields(info, node, false, true);
    for (const key of named ? ['message'] : ['name', 'message']) {
      if (!fields.some(field => field.key === key)) fields.push({ ...errorRoot().members.get(key) });
    }
    return { class: info.name, label, fields: fields.map(field => {
      if (field.key === 'name' || field.key === 'message') {
        if (field.type !== 'text') unsupported(`an error with the ${field.type} field ${field.key}`);
        return { field: field.ir, v: { t: 'text' } };
      }
      return { field: field.ir, ...field.key !== field.ir ? { key: field.key } : {}, v: fieldShape(info, field, node) };
    }) };
  }

  // The shape of an Error: one entry of the inspect table, shared by the whole program.
  function errorShape(node) {
    if (entry) return { t: 'ref', id: entry.id };
    entry = { id: inspectTable.length, shape: { t: 'error', classes: [], instances: [] } };
    inspectTable.push(entry.shape);
    entry.shape.classes = errorClasses().map(info => classShape(info, node));
    // Thrown objects of other classes, which a caught value shown here may be.
    const roots = new Set();
    for (const info of thrownClasses()) {
      if (info.root === errorRoot() || roots.has(info.root.name)) continue;
      roots.add(info.root.name);
      const shape = instanceShape(info.root, classType(info), node);
      entry.shape.instances.push({ root: info.root.name, id: shape.id });
    }
    return { t: 'ref', id: entry.id };
  }

  return { errorShape, convertible };
}
