// The Cargo build folder of a test process. Cargo lets one build at a time use a folder, so test files
// that run together take turns in one: on machines with many processors there are a few, each of which
// builds the dependencies once. A process keeps the one it took; when all are taken it shares one, as
// Cargo's own lock allows.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

const COUNT = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 4)));

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// `folder/target`, or `folder/target-1` and so on.
export function buildFolder(folder) {
  mkdirSync(folder, { recursive: true });
  const named = index => join(folder, index ? `target-${index}` : 'target');
  for (let index = 0; index < COUNT; index++) {
    const claim = join(folder, `taken-${index}`);
    try {
      writeFileSync(claim, String(process.pid), { flag: 'wx' });
    } catch {
      let owner = NaN;
      try {
        owner = Number(readFileSync(claim, 'utf8'));
      } catch { /* given back meanwhile */ }
      // (A process that was stopped leaves its claim.)
      if (!owner || running(owner)) continue;
      writeFileSync(claim, String(process.pid));
    }
    process.on('exit', () => rmSync(claim, { force: true }));
    return named(index);
  }
  return named(process.pid % COUNT);
}
