class Job { done: (() => void) | undefined; count = 0; }
export function handler(): string { const job = new Job(); job.done = () => { job.count++; }; job.done(); job.done(); return String(job.count); }
export function replaced(): string { let job = new Job(); const first = job; job.done = () => { job.count += 2; }; job = new Job(); first.done!(); return first.count + ',' + job.count; }
export function aborted(): string { const log: string[] = []; const controller = new AbortController(); const signal = controller.signal; signal.onabort = () => { log.push('two ' + signal.aborted); }; controller.abort(); return log.join(); }
