type Fn = (a: any) => any;
function run(f: Fn, x: unknown): unknown { return f(x); }
export function a(): string { let n = 0; const r = run((k: number) => { n += k; }, 3); return String(n) + (r === undefined) + run(() => 5, 1); }
