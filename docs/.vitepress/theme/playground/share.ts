// Playground links that carry their files: `#p=<base64url of the deflated JSON
// {files, entry, target}>`. Everything stays in the URL's hash, which browsers never send to a
// server. Compression uses the browser's own CompressionStream.
import type { Target } from './protocol'

export interface Shared {
  readonly files: readonly (readonly [string, string])[]
  readonly entry: string
  readonly target: Target
}

/** Links longer than this many characters may not open everywhere: the page says so. */
export const LONG_LINK = 64_000

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

/** The hash of a link to the playground with these files. */
export async function shareHash(shared: Shared): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(shared))
  return `#p=${toBase64Url(await pipe(json, new CompressionStream('deflate-raw')))}`
}

/** The files a playground hash carries, or null when it carries none (or cannot be read). */
export async function readShareHash(hash: string): Promise<Shared | null> {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const packed = params.get('p')
  if (!packed) return null
  try {
    const json = await pipe(fromBase64Url(packed), new DecompressionStream('deflate-raw'))
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json))
    const files = Array.isArray(value?.files) ? value.files : []
    if (!files.length || !files.every((f: unknown) => Array.isArray(f) && f.length === 2 && f.every((s) => typeof s === 'string'))) return null
    const entry = typeof value.entry === 'string' ? value.entry : files[0][0]
    const target: Target = value.target === 'browser' ? 'browser' : 'node'
    return { files, entry, target }
  } catch {
    return null
  }
}
