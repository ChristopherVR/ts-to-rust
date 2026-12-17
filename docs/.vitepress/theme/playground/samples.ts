// The programs the playground offers (samples/samples.json): its own samples (samples/<name>/)
// and the repository's examples/ that need no npm package, with their tsconfig.json. The tests
// (test/playground.test.mjs) convert every one with the browser build: the examples must give
// exactly the Rust committed in examples/*/generated/, which the command line wrote.
import list from './samples/samples.json'

export interface Sample {
  readonly name: string
  readonly title: string
  readonly entry: string
  readonly files: Readonly<Record<string, string>>
}

const own = import.meta.glob<string>('./samples/*/**/*.ts', { query: '?raw', import: 'default', eager: true })
const exampleSources = import.meta.glob<string>('../../../../examples/*/ts/*.ts', { query: '?raw', import: 'default', eager: true })
const exampleConfigs = import.meta.glob<string>('../../../../examples/*/tsconfig.json', { query: '?raw', import: 'default', eager: true })

const lf = (text: string) => text.replace(/\r\n?/g, '\n')

function ownSample(item: (typeof list.samples)[number]): Sample {
  const prefix = `./samples/${item.name}/`
  const files: Record<string, string> = {}
  for (const [path, text] of Object.entries(own)) if (path.startsWith(prefix)) files[path.slice(prefix.length)] = lf(text)
  return { name: item.name, title: item.title, entry: item.entry, files }
}

function example(name: string, title: string): Sample | null {
  const base = `../../../../examples/${name}/`
  const config = exampleConfigs[`${base}tsconfig.json`]
  if (!config) return null
  // The program is the file tsconfig.json lists; ts/main.ts beside it is the Node.js driver.
  const entry: string | undefined = JSON.parse(config).files?.[0]
  const source = entry && exampleSources[`${base}${entry}`]
  if (!entry || !source) return null
  return { name, title, entry, files: { [entry]: lf(source), 'tsconfig.json': lf(config) } }
}

export const SAMPLES: readonly Sample[] = [
  ...list.samples.map(ownSample),
  ...list.examples.flatMap(({ name, title }) => example(name, title) ?? []),
]
