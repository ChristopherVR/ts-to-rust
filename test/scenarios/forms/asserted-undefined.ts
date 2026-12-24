// A generic cell made with `undefined as T`, given as what only reads it.
interface Cell<T> { get value(): T; set value(next: T); readonly changes: number }
function cell<T>(initial: T): Cell<T> {
  let held = initial, changes = 0;
  return {
    get value() { return held; },
    set value(next: T) { if (Object.is(next, held)) return; held = next; changes++; },
    get changes() { return changes; },
  };
}
function computed<T>(make: () => T): { readonly value: T; readonly changes: number } {
  const made = cell<T>(undefined as T);
  made.value = make(); made.value = make();
  return made;
}
export function cells(): string {
  const n = cell(1);
  n.value = 1; n.value = NaN; n.value = NaN; n.value = 0; n.value = -0;
  const twice = computed(() => n.value * 2);
  return [n.changes, Object.is(n.value, -0), twice.changes, Object.is(twice.value, -0)].join();
}
