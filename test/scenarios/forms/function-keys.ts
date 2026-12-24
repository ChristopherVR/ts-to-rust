type Fn = (a: any) => any;
const reg = new Map<Fn, string>();
const f1 = (n: number): number => n + 1; const f2 = (s: string): string => s;
export function a(): string { reg.set(f1, 'one'); reg.set(f2, 'two'); reg.set(f1, 'uno'); return [reg.size, reg.get(f1), reg.get(f2), reg.has((n: number) => n)].join(); }
