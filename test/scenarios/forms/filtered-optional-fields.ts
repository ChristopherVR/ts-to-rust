class T { a?: number[] | undefined;
 on(f: number): void { (this.a ??= []).push(f); }
 off(f: number): void { this.a = this.a?.filter(h => h !== f); } }
export function main(): string { const t = new T(); t.on(3); t.off(3); return String(t.a?.length); }
