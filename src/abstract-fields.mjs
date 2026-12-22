// An abstract property (`abstract name: string`) declares no storage: each concrete class gives
// it with a getter, a field or a parameter property. A read or write through the abstract class
// dispatches on the object's class, so a field gets a getter and setter of its own for that,
// while reads through its class use the field itself.

// Whether a field may implement `previous`, the inherited member of its name.
export const implementsAbstract = previous => previous?.kind === 'accessor' && previous.abstract && !previous.static;

// The getter and setter of `field`, typed as the abstract property's: the functions the
// dispatchers call.
export function fieldAccessorBindings(field, thisType, names, fail) {
  const { get, set } = { get: field.base.getBinding, set: field.base.setBinding };
  const base = { module: field.class.node.getSourceFile(), declaration: field.decl, subst: field.class.subst,
    defaults: [], optional: [], rest: false, thisType };
  if (get) field.getBinding = { ...base, name: names('get'), params: [], result: get.result };
  if (!set) return;
  // A write through the abstract class may store any value of the property's type.
  if (set.params[0] !== field.type) {
    fail(field.decl, 'a field implementing a writable abstract property must have its type: ' + field.key);
  }
  field.setBinding = { ...base, name: names('set'), params: [field.type], defaults: [false], optional: [false], result: 'void' };
}

// The functions themselves. `convert` stores a value of the field's type as the property's.
export function fieldAccessorFunctions(field, convert) {
  const self = { kind: 'variable', name: 'this' };
  const target = { kind: 'field', object: self, field: field.ir };
  const functions = [];
  const emit = (binding, params, body) => functions.push({ kind: 'function', name: binding.name,
    params: [{ name: 'this', type: binding.thisType }, ...params], result: binding.result, body, exported: false });
  if (field.getBinding) {
    const value = convert({ type: field.type, ir: { kind: 'load', target } }, field.getBinding.result, field.decl);
    emit(field.getBinding, [], [{ kind: 'return', value }]);
  }
  if (field.setBinding) {
    emit(field.setBinding, [{ name: 'value', type: field.type }],
      [{ kind: 'store', target, value: { kind: 'variable', name: 'value' } }]);
  }
  return functions;
}
