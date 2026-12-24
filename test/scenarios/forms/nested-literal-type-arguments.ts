class Box<T> { constructor(readonly v: T) {} }
function f<T>(v: T): Box<{ inner: T }> { return new Box<{ inner: T }>({ inner: v }); }
export function a(): string { return JSON.stringify(f(f(1).v).v); }
