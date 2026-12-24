export function a(): string { const u = JSON.parse('[1,"a",null,{"x":1}]') as unknown[]; const f = u.find(x => typeof x === 'string'); const g = u.find(x => typeof x === 'boolean'); const p = u.at(3);
  return typeof f + typeof g + typeof p + (typeof f === 'string') + (typeof g === 'undefined') + (typeof f === 'object') + typeof u[0] + typeof u[9] + typeof u.find(x => x === null); }
