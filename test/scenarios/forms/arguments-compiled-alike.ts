type R<T> = T extends 'num' ? number : string;
function conv<T extends string>(kind: T, s: string): string { const v = JSON.parse(kind === 'num' ? s : '"' + s + '"') as R<T>; return typeof v + String(v) + JSON.stringify({ v }); }
function show<T>(v: T): string { return String(v) + JSON.stringify([v]); }
class Box<T> { constructor(private v: T) {} text(): string { return String(this.v); } }
type W<T> = T extends 'num' ? number : string;
class Conv<T extends string> { constructor(private k: T) {} go(s: string): string { const v = JSON.parse(this.k === 'num' ? s : '"' + s + '"') as W<T>; const l: W<T>[] = [v]; return typeof l[0] + String(l[0]) + JSON.stringify(l); } }
export function a(): string { return conv('num', '1.0') + conv('txt', '1.0'); }
export function b(): string { const n: string | null = 'x'.length > 3 ? 'q' : null; const u: string | undefined = 'x'.length > 3 ? 'q' : undefined; return show<string | null>(n) + show<string | undefined>(u); }
export function c(): string { const n: string | null = 'x'.length > 3 ? 'q' : null; const u: string | undefined = 'x'.length > 3 ? 'q' : undefined; return new Box<string | undefined>(u).text() + new Box<string | null>(n).text(); }
export function d(): string { return new Conv('num').go('1.0') + new Conv('txt').go('1.0'); }
