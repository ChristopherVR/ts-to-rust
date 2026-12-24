// Constants that closures mention before they have a value.
type Task = { run: () => void; count: number };
class Handler { constructor(public act: () => number, public by: number) {} }
let current: Task | null = null;

function task(start: number, note: (text: string) => void): Task {
  const stop = () => { note(`stop ${made.count}`); };
  const made: Task = { count: start, run: () => { current = made; made.count++; if (made.count > 2) stop(); } };
  return made;
}

export function closures(): string {
  const out: string[] = [];
  const note = (text: string) => { out.push(text); };
  const first = task(1, note), second = task(5, note);
  first.run(); first.run(); second.run();
  const handler: Handler = new Handler(() => handler.by * 2, 4);
  function last() { return list.length + list[0]!; }
  const list = [1, 2];
  list.push(3);
  out.push(String(handler.act()), String(last()), String(current === second));
  return out.join();
}

export function early(): string {
  let out = '';
  for (const n of [1, 2]) {
    const read = () => box.n;
    try { out += read(); } catch (error) { out += `${(error as Error).name}: ${(error as Error).message};`; }
    const box = { n };
    out += read() + ';';
  }
  return out;
}
