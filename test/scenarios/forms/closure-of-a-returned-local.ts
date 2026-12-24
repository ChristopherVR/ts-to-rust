const help = (s: Record<string, unknown>) => Object.keys(s).join();
export function a(): string {
  const spec: Record<string, unknown> = { a: 1, b: 2 };
  const run = (l: string) => l + help(spec);
  return [help(spec), ...['x', 'y'].map(run)].join();
}
