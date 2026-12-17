// Files the visitor brings: a folder (picked with <input webkitdirectory> or dropped), or some
// files. The playground keeps TypeScript sources and the configuration that changes how they
// check (tsconfig.json, package.json), relative to the folder, and skips build output and
// dependencies.
import { LIMITS } from './limits'

export interface Loaded {
  readonly files: Record<string, string>
  /** Files left out, and why (shown to the visitor). */
  readonly skipped: string[]
}

const KEEP = /(?:\.(?:[cm]?ts|tsx)|(?:^|\/)tsconfig(?:\.[\w-]+)?\.json|(?:^|\/)package\.json)$/
const SKIP_DIRECTORY = /(?:^|\/)(?:node_modules|\.git|dist|build|out|target|coverage|\.next)(?:\/|$)/

/** A dropped or picked file with the path it has inside the folder. */
export interface Picked {
  readonly path: string
  readonly file: File
}

/** The common top folder of folder paths (`project/src/a.ts` -> `project/`), if they share one. */
function commonRoot(paths: readonly string[]): string {
  const first = paths[0]?.split('/') ?? []
  if (first.length < 2) return ''
  const top = `${first[0]}/`
  return paths.every((p) => p.startsWith(top)) ? top : ''
}

export async function loadPicked(picked: readonly Picked[]): Promise<Loaded> {
  const skipped: string[] = []
  const root = commonRoot(picked.map((p) => p.path))
  const files: Record<string, string> = {}
  let bytes = 0
  const kept = picked
    .map((p) => ({ ...p, path: p.path.slice(root.length) }))
    .filter((p) => {
      if (SKIP_DIRECTORY.test(p.path)) return false
      if (!KEEP.test(p.path)) return false
      return true
    })
    .sort((a, b) => a.path.localeCompare(b.path))
  const ignored = picked.length - kept.length
  if (ignored) skipped.push(`${ignored} file${ignored === 1 ? '' : 's'} that are not TypeScript or its configuration, or are in node_modules or build output`)
  for (const p of kept) {
    if (Object.keys(files).length >= LIMITS.files) {
      skipped.push(`${p.path} and the rest: the playground takes at most ${LIMITS.files} files`)
      break
    }
    if (bytes + p.file.size > LIMITS.bytes) {
      skipped.push(`${p.path}: over the ${LIMITS.bytes / 1024 / 1024} MiB the playground takes`)
      continue
    }
    bytes += p.file.size
    files[p.path] = (await p.file.text()).replace(/\r\n?/g, '\n')
  }
  return { files, skipped }
}

/** The files of an <input type=file> (a folder's when it has webkitdirectory). */
export const pickedFromInput = (list: FileList): Picked[] =>
  Array.from(list, (file) => ({ path: file.webkitRelativePath || file.name, file }))

/** The files of a drop, folders walked. */
export async function pickedFromDrop(transfer: DataTransfer): Promise<Picked[]> {
  const entries = Array.from(transfer.items)
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry))
  if (!entries.length) return Array.from(transfer.files, (file) => ({ path: file.name, file }))
  const out: Picked[] = []
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (out.length > LIMITS.files * 20) return
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      out.push({ path: `${prefix}${entry.name}`, file })
      return
    }
    if (SKIP_DIRECTORY.test(`${prefix}${entry.name}/`)) return
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (!batch.length) break
      for (const child of batch) await walk(child, `${prefix}${entry.name}/`)
    }
  }
  for (const entry of entries) await walk(entry, '')
  return out
}

/** The entry a folder most likely means: index/main at the shallowest level, else the first source. */
export function guessEntry(names: readonly string[]): string {
  const sources = names.filter((n) => /\.[cm]?ts$/.test(n) && !n.endsWith('.d.ts'))
  const depth = (n: string) => n.split('/').length
  const ranked = [...sources].sort((a, b) => {
    const score = (n: string) => (/(?:^|\/)(?:index|main|lib)\.[cm]?ts$/.test(n) ? 0 : 1)
    return score(a) - score(b) || depth(a) - depth(b) || a.localeCompare(b)
  })
  return ranked[0] ?? names[0] ?? ''
}
