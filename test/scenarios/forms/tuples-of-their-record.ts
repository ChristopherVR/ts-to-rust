interface Item { pair: [Item?, number?] }
export function a(): string { const t: Item = { pair: [] }; return JSON.stringify(t) + t.pair.length; }
export function b(): string { const t: Item = { pair: [{ pair: [{ pair: [] }, 3] }, 2] }; return JSON.stringify(t) + t.pair.length + t.pair[0]!.pair[1] + t.pair[0]!.pair.length; }
export function d(): string { const i: Item = { pair: [] }; const t: Item = { pair: [i, 1] }; i.pair = [{ pair: [] }, 9]; return JSON.stringify(t) + (t.pair[0] === i); }
export function c(): string { const i: Item = { pair: [] }; const t: Item = { pair: [i] }; i.pair[0] = { pair: [] }; return JSON.stringify(t) + (t.pair[0] === i) + i.pair.length; }
