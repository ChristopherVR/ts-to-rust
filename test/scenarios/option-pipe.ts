type Fn<A, B> = (a: A) => B;
function pipe<A>(a: A): A; function pipe<A, B>(a: A, ab: Fn<A, B>): B; function pipe<A, B, C>(a: A, ab: Fn<A, B>, bc: Fn<B, C>): C; function pipe<A, B, C, D>(a: A, ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>): D;
function pipe(a: unknown, ...fns: Fn<any, any>[]): unknown { return fns.reduce((v, f) => f(v), a); }
const map = <A, B>(f: Fn<A, B>) => (xs: readonly A[]): B[] => xs.map(f);
const filter = <A>(p: (a: A) => boolean) => (xs: readonly A[]): A[] => xs.filter(p);
const join = (sep: string) => (xs: readonly unknown[]): string => xs.join(sep);
export function main(): string { return pipe([1, 2, 3, 4], filter((x: number) => x % 2 === 0), map(x => `n${x}`), join('-')) + pipe('abc', s => s.length); }
