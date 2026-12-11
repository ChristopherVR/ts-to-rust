// An async fetch-and-process pipeline over simulated network calls. Every step is logged, so the
// order in which callbacks, continuations and timers run is visible.

interface Source {
  name: string;
  latencyMs: number;
  body: string;
}

const SOURCES: Source[] = [
  { name: 'alpha', latencyMs: 40, body: 'the quick brown fox' },
  { name: 'beta', latencyMs: 10, body: 'jumps over' },
  { name: 'gamma', latencyMs: 25, body: 'the lazy dog and keeps running' },
];

class EventLog {
  private readonly events: string[] = [];

  add(event: string): void {
    this.events.push(event);
  }

  format(): string {
    return this.events.map((event, index) => `${String(index + 1).padStart(2)}. ${event}`).join('\n');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(() => resolve(), ms));
}

async function download(log: EventLog, source: Source): Promise<string> {
  log.add(`request ${source.name}`);
  await sleep(source.latencyMs);
  log.add(`response ${source.name} (${source.latencyMs} ms)`);
  if (source.body === '') throw new Error(`empty response from ${source.name}`);
  return source.body;
}

async function countWords(log: EventLog, name: string, text: string): Promise<number> {
  await Promise.resolve();
  const count = text.split(' ').length;
  log.add(`parsed ${name}: ${count} words`);
  return count;
}

async function process(log: EventLog, source: Source): Promise<number> {
  const body = await download(log, source);
  return countWords(log, source.name, body);
}

export async function runPipeline(): Promise<string> {
  const log = new EventLog();
  log.add('start');
  setTimeout(() => log.add('timer(0) fires'), 0);
  queueMicrotask(() => log.add('microtask runs before any timer'));
  void Promise.resolve().then(() => log.add('then() callback'));

  const counts = await Promise.all(SOURCES.map(source => process(log, source)));
  log.add(`all sources done: ${counts.join(' + ')} = ${counts.reduce((sum, n) => sum + n, 0)} words`);

  const winner = await Promise.race([
    sleep(30).then(() => 'slow mirror'),
    sleep(5).then(() => 'fast mirror'),
  ]);
  log.add(`race won by ${winner}`);

  try {
    await download(log, { name: 'broken', latencyMs: 1, body: '' });
  } catch (error) {
    log.add(`recovered from ${error}`);
  } finally {
    log.add('cleanup');
  }
  return log.format();
}
