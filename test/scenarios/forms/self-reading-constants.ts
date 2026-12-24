class Sub { cb: (() => void) | undefined; now = false; add(f: () => void): () => string { this.cb = f; if (this.now) f(); return () => 'stopped' + String(this.now); } }
export function late(): string { const s = new Sub(); const out: string[] = []; const stop = s.add(() => { out.push(stop()); }); s.cb!(); s.cb!(); return out.join(); }
export function early(): string { const s = new Sub(); s.now = true; const out: string[] = []; try { const stop = s.add(() => { out.push('in'); out.push(stop()); }); } catch (e) { out.push(String(e)); } return out.join(); }
