<script setup lang="ts">
// The playground: the visitor's TypeScript files are converted to Rust in a Web Worker by the
// real compiler (the front end bundled for the browser, the emitter built for WebAssembly; see
// scripts/build-playground.mjs), and every stage is shown: what TypeScript checked, the IR, the
// Rust and the runtimes it embeds, or where and why the conversion stopped. The engine is
// tested on every sample (test/playground.test.mjs); this component only shows what the Worker
// reports. A share link carries the files in the URL's hash.
import { withBase } from 'vitepress'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import JsonTree from './JsonTree.vue'
import { PlaygroundClient, type Outcome } from '../playground/client'
import { escapeHtml, highlightRust, highlightTypeScript } from '../playground/highlight'
import { LIMITS } from '../playground/limits'
import type { Diagnostic, Result, Target } from '../playground/protocol'
import { SAMPLES } from '../playground/samples'
import { LONG_LINK, readShareHash, shareHash } from '../playground/share'
import { guessEntry, loadPicked, pickedFromDrop, pickedFromInput, type Picked } from '../playground/upload'

interface Build {
  readonly worker: string
  /** Bytes the Worker downloads, compressed. */
  readonly download: number
}
// Written by scripts/build-playground.mjs; absent until it has run (the page says so).
const builds = import.meta.glob<Build>('../playground/build.json', { eager: true, import: 'default' })
const build = Object.values(builds)[0] ?? null

interface FileItem {
  name: string
  text: string
}

const LINE = 20 // px: the editor's and the Rust view's line height
const first = SAMPLES[0]!

const files = ref<FileItem[]>(Object.entries(first.files).map(([name, text]) => ({ name, text })))
const active = ref(first.entry)
const entry = ref(first.entry)
const target = ref<Target>('node')
const sample = ref(first.name)
const outcome = ref<Outcome | null>(null)
const running = ref(false)
const loading = ref(false)
const loadInfo = ref<{ loadMs: number; typescript: string } | null>(null)
const view = ref<'breakdown' | 'rust' | 'ir' | 'deps'>('breakdown')
const foldRuntimes = ref(true)
const expanded = ref(new Set<string>())
const notice = ref('')
const copied = ref('')
const dragging = ref(false)
const renaming = ref<string | null>(null)
const renameText = ref('')
const editor = ref<HTMLTextAreaElement | null>(null)
const highlightEl = ref<HTMLElement | null>(null)
const gutterEl = ref<HTMLElement | null>(null)
const markersEl = ref<HTMLElement | null>(null)
const rustEl = ref<HTMLElement | null>(null)
const folderInput = ref<HTMLInputElement | null>(null)
const filesInput = ref<HTMLInputElement | null>(null)
const scrollTop = ref(0)

const client = build
  ? new PlaygroundClient(withBase(`/playground/${build.worker}`), (p) => {
      loading.value = p.loading
      if (p.loadMs !== undefined && p.typescript) loadInfo.value = { loadMs: p.loadMs, typescript: p.typescript }
    })
  : null

const result = computed<Result | null>(() => (outcome.value?.kind === 'result' ? outcome.value.result : null))
const current = computed(() => files.value.find((f) => f.name === active.value) ?? files.value[0])
const source = computed({
  get: () => current.value?.text ?? '',
  set: (text: string) => {
    if (current.value) current.value.text = text
  },
})
const isSource = (name: string) => /\.[cm]?ts$/.test(name) && !name.endsWith('.d.ts')
const entries = computed(() => files.value.map((f) => f.name).filter(isSource))
const ms = (n: number) => (n < 10 ? `${n.toFixed(1)} ms` : `${Math.round(n).toLocaleString('en-US')} ms`)
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`)
const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
const megabytes = build ? (build.download / 1024 / 1024).toFixed(1) : '0'

// ---- Converting -------------------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | undefined
let queued = false

function request() {
  return {
    files: Object.fromEntries(files.value.map((f) => [f.name, f.text])),
    entry: entry.value,
    target: target.value,
  }
}

async function convert() {
  if (!client) return
  clearTimeout(timer)
  if (running.value) {
    queued = true
    return
  }
  if (!entries.value.includes(entry.value)) {
    entry.value = guessEntry(files.value.map((f) => f.name))
    if (!entry.value) return
  }
  running.value = true
  queued = false
  const o = await client.convert(request())
  running.value = false
  outcome.value = o
  if (o.kind === 'result' && !o.result.ok && view.value !== 'breakdown') view.value = 'breakdown'
  if (o.kind === 'result' && o.result.ok && view.value === 'deps' && !o.result.dependencies) view.value = 'rust'
  if (queued) void convert()
}

function stop() {
  queued = false
  client?.stop('stop')
  running.value = false
  loading.value = false
}

function schedule() {
  clearTimeout(timer)
  timer = setTimeout(() => void convert(), 450)
}

watch([files, entry, target], schedule, { deep: true })

// ---- Files ------------------------------------------------------------------------------

function setProject(next: Record<string, string>, nextEntry?: string) {
  const names = Object.keys(next)
  files.value = names.map((name) => ({ name, text: next[name]! }))
  entry.value = nextEntry && names.includes(nextEntry) ? nextEntry : guessEntry(names)
  active.value = entry.value || names[0] || ''
  outcome.value = null
}

function pickSample() {
  const s = SAMPLES.find((x) => x.name === sample.value)
  if (!s) return
  setProject({ ...s.files }, s.entry)
  notice.value = ''
  if (location.hash) history.replaceState(null, '', location.pathname)
}

function changed() {
  sample.value = ''
}

const validName = (name: string) =>
  /^(?:[\w.@-]+\/)*[\w.@-]+$/.test(name) && !name.split('/').some((part) => part === '.' || part === '..')

function addFile() {
  let n = 1
  let name = 'module.ts'
  while (files.value.some((f) => f.name === name)) name = `module${++n}.ts`
  files.value.push({ name, text: `export function hello(name: string): string {\n  return \`Hello, \${name}!\`;\n}\n` })
  active.value = name
  changed()
  startRename(name)
}

function startRename(name: string) {
  renaming.value = name
  renameText.value = name
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('.pg-tab input')
    input?.focus()
    input?.setSelectionRange(0, name.replace(/\.[^.]*$/, '').length)
  })
}

function commitRename() {
  const from = renaming.value
  const to = renameText.value.trim()
  renaming.value = null
  if (!from || to === from) return
  if (!validName(to)) {
    notice.value = `"${to}" is not a file name the playground takes: letters, digits, . _ - @ and / between folders.`
    return
  }
  if (files.value.some((f) => f.name === to)) {
    notice.value = `There is already a file named ${to}.`
    return
  }
  const file = files.value.find((f) => f.name === from)
  if (!file) return
  file.name = to
  if (entry.value === from) entry.value = to
  if (active.value === from) active.value = to
  notice.value = ''
  changed()
}

function removeFile(name: string) {
  if (files.value.length <= 1) return
  files.value = files.value.filter((f) => f.name !== name)
  if (active.value === name) active.value = files.value[0]!.name
  if (entry.value === name) entry.value = guessEntry(files.value.map((f) => f.name))
  changed()
}

async function load(picked: Picked[], replace: boolean) {
  if (!picked.length) return
  const loaded = await loadPicked(picked)
  const names = Object.keys(loaded.files)
  if (!names.length) {
    notice.value = 'Nothing to convert there: the playground takes .ts, .mts and .cts files (and tsconfig.json).'
    return
  }
  if (replace) setProject(loaded.files)
  else {
    for (const name of names) {
      const existing = files.value.find((f) => f.name === name)
      if (existing) existing.text = loaded.files[name]!
      else files.value.push({ name, text: loaded.files[name]! })
    }
    active.value = names.find(isSource) ?? names[0]!
  }
  changed()
  if (location.hash) history.replaceState(null, '', location.pathname)
  notice.value = `Loaded ${plural(names.length, 'file')}${loaded.skipped.length ? `; left out ${loaded.skipped.join('; ')}` : ''}.`
}

async function onFolder(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files) await load(pickedFromInput(input.files), true)
  input.value = ''
}

async function onFiles(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files) await load(pickedFromInput(input.files), false)
  input.value = ''
}

function onDragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  dragging.value = true
}

async function onDrop(event: DragEvent) {
  event.preventDefault()
  dragging.value = false
  if (!event.dataTransfer) return
  const picked = await pickedFromDrop(event.dataTransfer)
  // A dropped folder replaces the project; dropped files join it.
  await load(picked, picked.some((p) => p.path.includes('/')))
}

// ---- Share links ------------------------------------------------------------------------

async function share() {
  const hash = await shareHash({ files: files.value.map((f) => [f.name, f.text] as const), entry: entry.value, target: target.value })
  history.replaceState(null, '', hash)
  notice.value = hash.length > LONG_LINK ? `The link is ${kb(hash.length)} long: some browsers and chat apps cut links that long.` : ''
  try {
    await navigator.clipboard.writeText(location.href)
    flash('link')
  } catch {
    flash('link-bar')
  }
}

async function loadFromHash(): Promise<boolean> {
  const shared = await readShareHash(location.hash)
  if (!shared) return false
  sample.value = ''
  target.value = shared.target
  setProject(Object.fromEntries(shared.files), shared.entry)
  return true
}

function flash(what: string) {
  copied.value = what
  setTimeout(() => {
    if (copied.value === what) copied.value = ''
  }, 2000)
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text)
    flash(what)
  } catch {
    notice.value = 'The clipboard is not available here.'
  }
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const outputName = computed(() =>
  entry.value.replace(/^.*\//, '').replace(/\.[cm]?ts$/, '').replace(/[^A-Za-z0-9_]/g, '_'),
)

// ---- Editor -----------------------------------------------------------------------------

const highlighted = computed(() => `${highlightTypeScript(source.value).join('\n')}\n`)
const lineCount = computed(() => source.value.split('\n').length)
const fileDiagnostics = computed(() =>
  (result.value?.diagnostics ?? []).filter((d) => d.file === current.value?.name && d.line > 0),
)
const errorLines = computed(() => new Set(fileDiagnostics.value.map((d) => d.line)))

function syncScroll() {
  const el = editor.value
  if (!el) return
  scrollTop.value = el.scrollTop
  if (highlightEl.value) {
    highlightEl.value.scrollTop = el.scrollTop
    highlightEl.value.scrollLeft = el.scrollLeft
  }
  if (gutterEl.value) gutterEl.value.scrollTop = el.scrollTop
  if (markersEl.value) markersEl.value.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    void convert()
    return
  }
  if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
  const el = event.target as HTMLTextAreaElement
  event.preventDefault()
  const { selectionStart: s, selectionEnd: e } = el
  source.value = `${source.value.slice(0, s)}  ${source.value.slice(e)}`
  void nextTick(() => el.setSelectionRange(s + 2, s + 2))
}

/** Shows a diagnostic's position in the editor: its file, its line in view, the column selected. */
async function reveal(d: Diagnostic) {
  if (!d.file || !files.value.some((f) => f.name === d.file)) return
  active.value = d.file
  await nextTick()
  const el = editor.value
  if (!el) return
  const lines = source.value.split('\n')
  let offset = 0
  for (let i = 0; i < d.line - 1 && i < lines.length; i++) offset += lines[i]!.length + 1
  const text = lines[d.line - 1] ?? ''
  const start = offset + Math.max(0, d.column - 1)
  const word = /^[\w$]+/.exec(text.slice(d.column - 1))?.[0].length ?? 1
  el.focus({ preventScroll: true })
  el.setSelectionRange(start, start + word)
  el.scrollTop = Math.max(0, (d.line - 1) * LINE - el.clientHeight / 3)
  syncScroll()
}

const where = (d: Diagnostic) => (d.file ? `${d.file}:${d.line}:${d.column}` : '')

/** Three lines of the file around a diagnostic, with a caret under its column. */
function frame(d: Diagnostic): { n: number; text: string; at: boolean }[] {
  const file = files.value.find((f) => f.name === d.file)
  if (!file || d.line < 1) return []
  const lines = file.text.split('\n')
  const out = []
  for (let n = Math.max(1, d.line - 1); n <= Math.min(lines.length, d.line + 1); n++) out.push({ n, text: lines[n - 1]!, at: n === d.line })
  return out
}

// ---- Breakdown --------------------------------------------------------------------------

const STAGES = [
  { id: 'check', title: 'Parse and type-check', tool: 'TypeScript compiler API, strict mode' },
  { id: 'lower', title: 'Lower to IR', tool: 'src/transpile.mjs' },
  { id: 'emit', title: 'Emit Rust', tool: 'native emitter (Rust, built for WebAssembly)' },
] as const

type StageState = 'done' | 'failed' | 'skipped'

const stages = computed(() => {
  const r = result.value
  if (!r) return []
  return STAGES.map((s) => {
    const time = r.stages[s.id]
    const state: StageState = !time ? 'skipped' : time.ok ? 'done' : 'failed'
    return { ...s, state, ms: time?.ms ?? 0, diagnostics: r.diagnostics.filter((d) => d.stage === s.id) }
  })
})
const inputDiagnostics = computed(() => result.value?.diagnostics.filter((d) => d.stage === 'input') ?? [])
const failedStage = computed(() => stages.value.find((s) => s.state === 'failed') ?? null)
const totalMs = computed(() => stages.value.reduce((sum, s) => sum + s.ms, 0))

const input = computed(() => {
  const list = files.value
  const sources = list.filter((f) => /\.[cm]?tsx?$/.test(f.name))
  return {
    files: list.length,
    sources: sources.length,
    lines: sources.reduce((sum, f) => sum + f.text.split('\n').length, 0),
  }
})

const ir = computed<Record<string, unknown> | null>(() => {
  const text = result.value?.ir
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
})

interface IrEntry {
  kind: string
  name: string
  line: number
}
const rustLines = computed(() => result.value?.rust?.split('\n') ?? [])
function definitionLine(name: string): number {
  const escaped = name.replace(/[$]/g, '\\$&')
  const pattern = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))? )?(?:async )?(?:fn|struct|enum|type|const|static|trait) ${escaped}\\b`)
  const index = rustLines.value.findIndex((line) => pattern.test(line))
  return index + 1
}
const irEntries = computed<IrEntry[]>(() => {
  const value = ir.value
  if (!value) return []
  const named = (list: unknown, kind: string) =>
    (Array.isArray(list) ? list : []).flatMap((item) =>
      item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'
        ? [{ kind: typeof (item as { kind?: unknown }).kind === 'string' ? (item as { kind: string }).kind : kind, name: (item as { name: string }).name }]
        : [],
    )
  return [...named(value.records, 'record'), ...named(value.classes, 'class'), ...named(value.items, 'item')]
    .map((e) => ({ ...e, line: definitionLine(e.name) }))
})
const irCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const e of irEntries.value) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1)
  const regexes = Array.isArray(ir.value?.regexes) ? (ir.value!.regexes as unknown[]).length : 0
  if (regexes) counts.set('regex', regexes)
  return [...counts].map(([kind, n]) => plural(n, kind === 'class' ? 'class' : kind).replace(/classs$/, 'classes').replace(/(\d) regexs$/, '$1 regexes'))
})

/** Where the output's lines come from: the program, and each embedded runtime. */
const composition = computed(() => {
  const r = result.value
  if (!r?.rust) return null
  const total = rustLines.value.length
  const runtimes = r.runtimes.map((rt) => ({ ...rt, lines: rt.end - rt.start + 1 }))
  const runtimeLines = runtimes.reduce((sum, rt) => sum + rt.lines, 0)
  return { total, program: total - runtimeLines, runtimes: [...runtimes].sort((a, b) => b.lines - a.lines) }
})

function showRust(line: number, runtime?: string) {
  view.value = 'rust'
  if (runtime) expanded.value = new Set([...expanded.value, runtime])
  void nextTick(() => {
    const el = rustEl.value?.querySelector<HTMLElement>(`[data-line="${line}"]`)
    if (el && rustEl.value) {
      rustEl.value.scrollTop = el.offsetTop - 8
      el.classList.add('flash')
      setTimeout(() => el.classList.remove('flash'), 1400)
    }
  })
}

// ---- Rust view --------------------------------------------------------------------------

const rustHighlighted = computed(() => (result.value?.rust ? highlightRust(result.value.rust) : []))

const rustHtml = computed(() => {
  const r = result.value
  const lines = rustHighlighted.value
  if (!r?.rust) return ''
  const folds = new Map(r.runtimes.map((rt) => [rt.start, rt]))
  let html = ''
  for (let n = 1; n <= lines.length; n++) {
    const fold = foldRuntimes.value ? folds.get(n) : undefined
    if (fold && !expanded.value.has(fold.name)) {
      html += `<div class="rl fold" data-line="${n}" data-runtime="${fold.name}"><span class="rn">${n}</span><span class="rc"><span class="hl-keyword">mod</span> ${fold.name} { <button type="button" class="pg-unfold">${(fold.end - fold.start + 1).toLocaleString('en-US')} lines of embedded runtime</button> }</span></div>`
      n = fold.end
      continue
    }
    html += `<div class="rl" data-line="${n}"><span class="rn">${n}</span><span class="rc">${lines[n - 1] || ' '}</span></div>`
  }
  return html
})

function onRustClick(event: MouseEvent) {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-runtime]')
  if (row?.dataset.runtime) expanded.value = new Set([...expanded.value, row.dataset.runtime])
}

// ---- Status -----------------------------------------------------------------------------

const status = computed(() => {
  if (!build) return { tone: 'error', text: 'The playground’s compiler is not built: run `node scripts/build-playground.mjs`, then rebuild the site.' }
  if (loading.value) return { tone: 'busy', text: `Loading the compiler: TypeScript, the front end and the WebAssembly emitter (${megabytes} MB to download once)…` }
  if (running.value) return { tone: 'busy', text: 'Converting…' }
  const o = outcome.value
  if (!o) return { tone: 'idle', text: 'Edit the code, open a folder or pick an example: it converts as you type (Ctrl+Enter converts now).' }
  if (o.kind === 'stopped') return { tone: 'error', text: o.reason === 'time' ? `Stopped: the conversion took longer than ${LIMITS.millis / 1000} seconds.` : 'Stopped.' }
  if (o.kind === 'failure') return { tone: 'error', text: o.message }
  const r = o.result
  if (r.ok) return { tone: 'ok', text: `Converted ${r.entry} in ${ms(o.ms)}.` }
  const failed = failedStage.value
  const count = r.diagnostics.length
  return {
    tone: 'error',
    text: failed
      ? `Rejected at “${failed.title}”: ${plural(count, failed.id === 'check' ? 'TypeScript error' : 'reason')}. Nothing was written.`
      : r.diagnostics[0]?.message ?? 'Rejected.',
  }
})

function onHashChange() {
  void loadFromHash()
}

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange)
  // A shared project converts once it is set (the watcher); otherwise convert the first sample.
  if (!(await loadFromHash())) void convert()
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  window.removeEventListener('hashchange', onHashChange)
  client?.stop()
})
</script>

<template>
  <div
    class="pg"
    :class="{ dragging }"
    @dragover="onDragOver"
    @dragleave.self="dragging = false"
    @drop="onDrop"
  >
    <div class="pg-bar">
      <label class="pg-field">
        <span>Example</span>
        <select v-model="sample" @change="pickSample">
          <option v-if="!sample" value="">Your code</option>
          <option v-for="s in SAMPLES" :key="s.name" :value="s.name">{{ s.title }}</option>
        </select>
      </label>
      <label class="pg-field">
        <span>Entry</span>
        <select v-model="entry">
          <option v-for="name in entries" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <label class="pg-field" title="--target: node (the default) or browser, which adds document, window and canvas">
        <span>Target</span>
        <select v-model="target">
          <option value="node">node</option>
          <option value="browser">browser</option>
        </select>
      </label>
      <button class="pg-primary" type="button" :disabled="!build || running" @click="convert">Convert</button>
      <button type="button" :disabled="!running" @click="stop">Stop</button>
      <span class="pg-spacer" />
      <button type="button" title="Load a folder: its .ts files and tsconfig.json" @click="folderInput?.click()">Open folder</button>
      <button type="button" title="Add .ts files to the project" @click="filesInput?.click()">Add files</button>
      <button type="button" @click="share">{{ copied === 'link' ? 'Link copied' : copied === 'link-bar' ? 'Link in address bar' : 'Share link' }}</button>
      <input ref="folderInput" class="pg-hidden" type="file" webkitdirectory multiple data-testid="folder-input" @change="onFolder" />
      <input ref="filesInput" class="pg-hidden" type="file" multiple accept=".ts,.mts,.cts,.tsx,.json" data-testid="files-input" @change="onFiles" />
    </div>

    <p class="pg-status" :class="status.tone" role="status" aria-live="polite">
      <span class="pg-dot" aria-hidden="true" />{{ status.text }}
    </p>
    <p v-if="notice" class="pg-notice">{{ notice }} <button type="button" @click="notice = ''">Dismiss</button></p>

    <div class="pg-main">
      <div class="pg-pane">
        <div class="pg-tabs-row" role="tablist" aria-label="Files">
          <div
            v-for="f in files"
            :key="f.name"
            class="pg-tab"
            :class="{ on: f.name === active, error: result?.diagnostics.some((d) => d.file === f.name) }"
          >
            <input
              v-if="renaming === f.name"
              v-model="renameText"
              aria-label="File name"
              @keydown.enter.prevent="commitRename"
              @keydown.escape="renaming = null"
              @blur="commitRename"
            />
            <button
              v-else
              type="button"
              role="tab"
              :aria-selected="f.name === active"
              title="Double-click to rename"
              @click="active = f.name"
              @dblclick="startRename(f.name)"
            >
              {{ f.name }}<span v-if="f.name === entry" class="pg-entry" title="The entry: the file converted">entry</span>
            </button>
            <button v-if="files.length > 1" type="button" class="pg-close" :aria-label="`Remove ${f.name}`" @click="removeFile(f.name)">×</button>
          </div>
          <button type="button" class="pg-add" aria-label="Add a file" title="Add a file" @click="addFile">+</button>
        </div>
        <div class="pg-editor">
          <pre ref="gutterEl" class="pg-gutter" aria-hidden="true"><span v-for="n in lineCount" :key="n" :class="{ err: errorLines.has(n) }">{{ n }}</span></pre>
          <div class="pg-code">
            <div class="pg-markers-clip" aria-hidden="true">
              <div ref="markersEl" class="pg-markers">
                <div
                  v-for="(d, i) in fileDiagnostics"
                  :key="i"
                  class="pg-marker"
                  :style="{ top: `${10 + (d.line - 1) * LINE}px` }"
                >
                  <span class="pg-squiggle" :style="{ left: `calc(12px + ${d.column - 1}ch)` }" />
                </div>
              </div>
            </div>
            <pre ref="highlightEl" class="pg-highlight" aria-hidden="true" v-html="highlighted" />
            <textarea
              ref="editor"
              v-model="source"
              class="pg-input"
              spellcheck="false"
              autocapitalize="off"
              autocomplete="off"
              :aria-label="`TypeScript source of ${current?.name}`"
              @input="changed"
              @scroll="syncScroll"
              @keydown="onKeydown"
            />
          </div>
          <div v-if="dragging" class="pg-drop">Drop a folder to open it, or files to add them</div>
        </div>
        <ul v-if="result?.diagnostics.length" class="pg-problems" aria-label="Problems">
          <li v-for="(d, i) in result.diagnostics" :key="i" :class="d.stage">
            <button v-if="d.file" type="button" class="pg-at" @click="reveal(d)">{{ where(d) }}</button>
            <span v-if="d.code" class="pg-code-tag">{{ d.code }}</span>
            <span class="pg-msg">{{ d.message }}</span>
            <span v-if="d.note" class="pg-note-inline">{{ d.note }}</span>
          </li>
        </ul>
      </div>

      <div class="pg-pane pg-out">
        <div class="pg-tabs-row pg-views" role="tablist" aria-label="Output">
          <button type="button" role="tab" :aria-selected="view === 'breakdown'" @click="view = 'breakdown'">Breakdown</button>
          <button type="button" role="tab" :aria-selected="view === 'rust'" :disabled="!result?.rust" @click="view = 'rust'">
            Rust<span v-if="result?.rust" class="pg-count">{{ rustLines.length.toLocaleString('en-US') }}</span>
          </button>
          <button type="button" role="tab" :aria-selected="view === 'ir'" :disabled="!ir" @click="view = 'ir'">
            IR<span v-if="result?.irBytes" class="pg-count">{{ kb(result.irBytes) }}</span>
          </button>
          <button v-if="result?.dependencies" type="button" role="tab" :aria-selected="view === 'deps'" @click="view = 'deps'">Cargo deps</button>
        </div>

        <div v-if="view === 'breakdown'" class="pg-breakdown" aria-live="polite">
          <p v-if="!result && !running && !loading" class="pg-empty">The stages of the conversion appear here.</p>
          <p v-else-if="!result" class="pg-empty">{{ loading ? 'Loading the compiler…' : 'Converting…' }}</p>
          <template v-else>
            <div v-if="totalMs > 0" class="pg-timeline" :aria-label="`Time per stage, ${ms(totalMs)} in all`">
              <div
                v-for="s in stages.filter((x) => x.state !== 'skipped')"
                :key="s.id"
                class="pg-seg"
                :class="[s.id, s.state]"
                :style="{ flexGrow: Math.max(s.ms, totalMs / 40) }"
                :title="`${s.title}: ${ms(s.ms)}`"
              >
                <span>{{ s.title }} · {{ ms(s.ms) }}</span>
              </div>
            </div>

            <ol class="pg-stages">
              <li class="pg-stage done input">
                <div class="pg-stage-head">
                  <span class="pg-num">0</span>
                  <strong>Your TypeScript</strong>
                  <span class="pg-tool">{{ plural(input.sources, 'source file') }}, {{ plural(input.lines, 'line') }}</span>
                </div>
                <p>
                  Entry <code>{{ result.entry }}</code>, target <code>{{ result.target }}</code><template v-if="result.project">, with
                  <code>{{ result.project }}</code> as <code>--project</code></template>. Imports between files resolve as on disk;
                  npm packages are not available here.
                </p>
                <ul v-if="inputDiagnostics.length" class="pg-diags">
                  <li v-for="(d, i) in inputDiagnostics" :key="i"><span class="pg-msg">{{ d.message }}</span></li>
                </ul>
              </li>

              <li v-for="(s, index) in stages" :key="s.id" class="pg-stage" :class="[s.state, s.id]">
                <div class="pg-stage-head">
                  <span class="pg-num">{{ index + 1 }}</span>
                  <strong>{{ s.title }}</strong>
                  <span class="pg-tool">{{ s.id === 'check' && loadInfo ? `TypeScript ${loadInfo.typescript}, strict mode` : s.tool }}</span>
                  <span class="pg-ms">{{ s.state === 'skipped' ? 'not reached' : ms(s.ms) }}</span>
                </div>

                <template v-if="s.id === 'check' && result.program">
                  <p>
                    Checked {{ plural(result.program.total, 'file') }}: yours
                    (<template v-for="(f, i) in result.program.files" :key="f.name"><code>{{ f.name }}</code><template v-if="i < result.program.files.length - 1">, </template></template>),
                    {{ plural(result.program.libraries, 'standard library file') }} and the host declarations
                    <template v-for="(d, i) in result.program.declarations" :key="d"><code>{{ d }}</code><template v-if="i < result.program.declarations.length - 1">, </template></template>.
                    <template v-if="s.state === 'done'"> No type errors.</template>
                  </p>
                </template>
                <template v-if="s.id === 'lower' && s.state === 'done'">
                  <p>
                    A typed, versioned JSON document ({{ kb(result.irBytes) }}): {{ irCounts.join(', ') || 'no items' }}.
                    Every name below links to the Rust written for it.
                  </p>
                  <div class="pg-chips">
                    <button
                      v-for="e in irEntries.slice(0, 60)"
                      :key="`${e.kind}:${e.name}`"
                      type="button"
                      class="pg-chip"
                      :class="e.kind"
                      :disabled="!e.line"
                      :title="e.line ? `${e.kind} ${e.name}: line ${e.line} of the Rust` : `${e.kind} ${e.name}`"
                      @click="showRust(e.line)"
                    >
                      <span class="pg-chip-kind">{{ e.kind }}</span>{{ e.name }}
                    </button>
                    <span v-if="irEntries.length > 60" class="pg-more">and {{ irEntries.length - 60 }} more (see the IR tab)</span>
                  </div>
                </template>
                <template v-if="s.id === 'emit' && s.state === 'done' && composition">
                  <p>
                    The emitter validated the IR, worked out which functions can fail, and wrote
                    {{ plural(composition.total, 'line') }} of Rust: {{ plural(composition.program, 'line') }} for your program,
                    the rest {{ composition.runtimes.length ? `${plural(composition.runtimes.length, 'embedded runtime')} it uses` : 'nothing: it needs no runtime' }}.
                  </p>
                  <div class="pg-composition" aria-hidden="true">
                    <span class="program" :style="{ flexGrow: composition.program }" :title="`Your program: ${composition.program} lines`" />
                    <span
                      v-for="(rt, i) in composition.runtimes"
                      :key="rt.name"
                      :class="`rt rt${i % 6}`"
                      :style="{ flexGrow: rt.lines }"
                      :title="`${rt.name}: ${rt.lines} lines`"
                    />
                  </div>
                  <div class="pg-chips">
                    <button type="button" class="pg-chip program" @click="showRust(1)"><span class="pg-swatch program" />your program · {{ composition.program.toLocaleString('en-US') }}</button>
                    <button
                      v-for="(rt, i) in composition.runtimes"
                      :key="rt.name"
                      type="button"
                      class="pg-chip"
                      @click="showRust(rt.start, rt.name)"
                    >
                      <span :class="`pg-swatch rt${i % 6}`" />{{ rt.name }} · {{ rt.lines.toLocaleString('en-US') }}
                    </button>
                  </div>
                  <p v-if="result.dependencies" class="pg-sub">
                    It also needs crates beyond <code>std</code>: the command line writes them to
                    <code>{{ outputName }}.deps.toml</code> (see <button type="button" class="pg-link" @click="view = 'deps'">Cargo deps</button>).
                  </p>
                </template>

                <div v-if="s.state === 'failed'" class="pg-failure">
                  <p class="pg-failure-head">
                    {{ s.id === 'check' ? 'TypeScript rejected the program. The compiler converts only programs that check in strict mode.' :
                      s.id === 'lower' ? 'The compiler cannot reproduce this exactly, so it stops here, at the source, instead of writing Rust that would behave differently.' :
                      'The emitter rejected the IR.' }}
                  </p>
                  <div v-for="(d, i) in s.diagnostics" :key="i" class="pg-diag">
                    <div class="pg-diag-head">
                      <button v-if="d.file" type="button" class="pg-at" @click="reveal(d)">{{ where(d) }}</button>
                      <span v-if="d.code" class="pg-code-tag">{{ d.code }}</span>
                      <span class="pg-msg">{{ d.message }}</span>
                    </div>
                    <div v-if="frame(d).length" class="pg-frame">
                      <template v-for="l in frame(d)" :key="l.n">
                        <div class="fl"><span class="fn">{{ l.n }}</span><span :class="{ at: l.at }">{{ l.text || ' ' }}</span></div>
                        <div v-if="l.at" class="fl"><span class="fn" /><span class="pg-caret">{{ ' '.repeat(Math.max(0, d.column - 1)) }}^</span></div>
                      </template>
                    </div>
                    <p v-if="d.note" class="pg-sub">{{ d.note }}</p>
                  </div>
                </div>
              </li>

              <li class="pg-stage output" :class="result.ok ? 'done' : 'skipped'">
                <div class="pg-stage-head">
                  <span class="pg-num">✓</span>
                  <strong>{{ result.ok ? `${outputName}.rs` : 'No output' }}</strong>
                  <span class="pg-tool">{{ result.ok ? 'one self-contained module' : 'nothing is written when a stage fails' }}</span>
                </div>
                <p v-if="result.ok">
                  <button type="button" class="pg-link" @click="view = 'rust'">Read the Rust</button> ·
                  <button type="button" class="pg-link" @click="download(`${outputName}.rs`, result.rust ?? '')">Download {{ outputName }}.rs</button>
                  <template v-if="result.dependencies"> · <button type="button" class="pg-link" @click="download(`${outputName}.deps.toml`, result.dependencies ?? '')">Download {{ outputName }}.deps.toml</button></template>
                </p>
              </li>
            </ol>
          </template>
        </div>

        <div v-else-if="view === 'rust' && result?.rust" class="pg-codeview">
          <div class="pg-toolbar">
            <label><input v-model="foldRuntimes" type="checkbox" /> Fold embedded runtimes</label>
            <span class="pg-spacer" />
            <button type="button" @click="copy(result.rust, 'rust')">{{ copied === 'rust' ? 'Copied' : 'Copy' }}</button>
            <button type="button" @click="download(`${outputName}.rs`, result.rust)">Download</button>
          </div>
          <div ref="rustEl" class="pg-rust" @click="onRustClick" v-html="rustHtml" />
        </div>

        <div v-else-if="view === 'ir' && ir" class="pg-codeview">
          <div class="pg-toolbar">
            <span class="pg-muted">IR version {{ ir.version }}: what the front end hands the emitter</span>
            <span class="pg-spacer" />
            <button type="button" @click="copy(JSON.stringify(ir, null, 2), 'ir')">{{ copied === 'ir' ? 'Copied' : 'Copy JSON' }}</button>
            <button type="button" @click="download(`${outputName}.ir.json`, JSON.stringify(ir, null, 2))">Download</button>
          </div>
          <div class="pg-ir"><JsonTree :value="ir" /></div>
        </div>

        <div v-else-if="view === 'deps' && result?.dependencies" class="pg-codeview">
          <div class="pg-toolbar">
            <span class="pg-muted">{{ outputName }}.deps.toml: merge into the crate’s Cargo.toml</span>
            <span class="pg-spacer" />
            <button type="button" @click="copy(result.dependencies, 'deps')">{{ copied === 'deps' ? 'Copied' : 'Copy' }}</button>
          </div>
          <pre class="pg-plain">{{ result.dependencies }}</pre>
        </div>
      </div>
    </div>

    <p class="pg-foot">
      Everything runs in your browser, in a Web Worker: nothing is uploaded. A conversion gets at most
      {{ LIMITS.millis / 1000 }} seconds, {{ LIMITS.files }} files and {{ LIMITS.bytes / 1024 / 1024 }} MiB of source; Stop ends
      it at once.<template v-if="loadInfo"> The compiler loaded in {{ ms(loadInfo.loadMs) }}.</template>
    </p>
  </div>
</template>

<style scoped>
.pg {
  --pg-line: 20px;
  --pg-keyword: #a3268a;
  --pg-string: #1d7a3e;
  --pg-comment: #6b7785;
  --pg-number: #b5560f;
  --pg-type: #1766ad;
  --pg-macro: #8a5a00;
  --pg-attr: #6b7785;
  --pg-key: #20345a;
  --pg-red: #c4321e;
  --pg-red-soft: #e0513922;
  --pg-green: #2e7d4f;
  --pg-accent: #ff7039;
  position: relative;
  margin: 20px 0 8px;
}
:global(.dark) .pg {
  --pg-keyword: #f093d9;
  --pg-string: #9fdc9f;
  --pg-comment: #8a9bb3;
  --pg-number: #ffb57a;
  --pg-type: #83ceff;
  --pg-macro: #ffd479;
  --pg-attr: #8a9bb3;
  --pg-key: #dce7f7;
  --pg-red: #ff8a75;
  --pg-red-soft: #ff705033;
  --pg-green: #7fd6a0;
}
.pg-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 8px 10px;
  border: 1px solid var(--vp-c-divider);
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: var(--vp-c-bg-alt);
}
.pg-field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  color: var(--vp-c-text-2);
}
.pg-field select {
  max-width: 260px;
  padding: 3px 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font: inherit;
}
.pg button {
  font: inherit;
}
.pg-bar > button,
.pg-toolbar button {
  padding: 4px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 13.5px;
  font-weight: 550;
}
.pg-bar > button:hover:not(:disabled),
.pg-toolbar button:hover {
  border-color: var(--vp-c-brand-1);
}
.pg-bar .pg-primary {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  color: var(--vp-c-white, #fff);
}
.dark .pg-bar .pg-primary {
  color: #0c1628;
}
.pg-bar button:disabled {
  opacity: 0.5;
  cursor: default;
}
.pg-spacer {
  flex: 1 1 0;
}
.pg-hidden {
  display: none;
}
.pg-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 !important;
  padding: 5px 12px;
  border: 1px solid var(--vp-c-divider);
  border-bottom: 0;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 1.5 !important;
}
.pg-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--vp-c-text-3);
}
.pg-status.ok .pg-dot {
  background: var(--pg-green);
}
.pg-status.error {
  color: var(--pg-red);
}
.pg-status.error .pg-dot {
  background: var(--pg-red);
}
.pg-status.busy .pg-dot {
  background: var(--pg-accent);
  animation: pg-pulse 1s ease-in-out infinite alternate;
}
@keyframes pg-pulse {
  from {
    opacity: 0.25;
  }
}
.pg-notice {
  margin: 0 !important;
  padding: 5px 12px;
  border: 1px solid var(--vp-c-divider);
  border-bottom: 0;
  background: var(--vp-c-bg-soft);
  font-size: 13px;
  line-height: 1.5 !important;
}
.pg-notice button {
  margin-left: 6px;
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
.pg-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  border: 1px solid var(--vp-c-divider);
  border-radius: 0 0 8px 8px;
  overflow: hidden;
}
.pg-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--vp-c-bg);
}
.pg-out {
  border-left: 1px solid var(--vp-c-divider);
}
.pg-tabs-row {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  min-height: 34px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-alt);
  font-size: 13px;
}
.pg-tab {
  display: flex;
  align-items: center;
  border-right: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-2);
}
.pg-tab.on {
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: inset 0 2px 0 var(--pg-accent);
}
.pg-tab.error > button:first-child {
  text-decoration: underline wavy var(--pg-red);
  text-underline-offset: 4px;
}
.pg-tab > button:first-child {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 4px 6px 12px;
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
}
.pg-tab input {
  width: 160px;
  margin: 4px 6px;
  padding: 1px 6px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 3px;
  background: var(--vp-c-bg);
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
}
.pg-entry {
  padding: 0 5px;
  border-radius: 3px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-family: var(--vp-font-family-base);
  font-size: 11px;
  font-weight: 600;
}
.pg-close {
  padding: 0 8px 0 4px;
  color: var(--vp-c-text-3);
  font-size: 15px;
}
.pg-close:hover {
  color: var(--pg-red);
}
.pg-add {
  padding: 0 12px;
  color: var(--vp-c-text-2);
  font-size: 17px;
}
.pg-add:hover {
  color: var(--vp-c-brand-1);
}
.pg-editor {
  position: relative;
  display: flex;
  height: 480px;
}
.pg-gutter {
  flex: none;
  margin: 0;
  padding: 10px 8px 10px 10px;
  min-width: 44px;
  overflow: hidden;
  border-right: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-alt);
  color: var(--vp-c-text-3);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  line-height: var(--pg-line);
  text-align: right;
  user-select: none;
  padding-bottom: 40px;
}
.pg-gutter span {
  display: block;
}
.pg-gutter .err {
  color: var(--pg-red);
  font-weight: 700;
}
.pg-code {
  position: relative;
  flex: 1;
  min-width: 0;
}
.pg-highlight,
.pg-input {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: 10px 12px;
  border: 0;
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  line-height: var(--pg-line);
  tab-size: 2;
  white-space: pre;
  overflow: auto;
}
.pg-highlight {
  color: var(--vp-c-text-1);
  pointer-events: none;
  scrollbar-width: none;
}
.pg-input {
  resize: none;
  background: transparent;
  color: transparent;
  caret-color: var(--vp-c-text-1);
  outline: none;
}
.pg-input::selection {
  background: #1781be40;
  color: transparent;
}
.pg-code:focus-within {
  box-shadow: inset 0 0 0 2px var(--vp-c-brand-1);
}
.pg-markers-clip {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.pg-markers {
  position: absolute;
  inset: 0;
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
}
.pg-marker {
  position: absolute;
  left: 0;
  width: 4000px;
  height: var(--pg-line);
  background: var(--pg-red-soft);
}
.pg-squiggle {
  position: absolute;
  bottom: 1px;
  width: 2ch;
  height: 3px;
  background: linear-gradient(135deg, transparent 35%, var(--pg-red) 35%, var(--pg-red) 60%, transparent 60%) 0 0 / 4px 3px repeat-x;
}
.pg-drop {
  position: absolute;
  inset: 8px;
  display: grid;
  place-items: center;
  border: 2px dashed var(--vp-c-brand-1);
  border-radius: 8px;
  background: color-mix(in srgb, var(--vp-c-bg) 85%, transparent);
  color: var(--vp-c-brand-1);
  font-weight: 600;
  pointer-events: none;
}
.pg-problems {
  max-height: 160px;
  margin: 0 !important;
  padding: 6px 12px !important;
  overflow: auto;
  list-style: none !important;
  border-top: 1px solid var(--vp-c-divider);
  font-size: 13px;
  line-height: 1.5;
}
.pg-problems li {
  margin: 3px 0 !important;
  color: var(--pg-red);
}
.pg-at {
  margin-right: 6px;
  color: var(--vp-c-brand-1);
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.pg-code-tag {
  margin-right: 6px;
  padding: 0 5px;
  border: 1px solid currentColor;
  border-radius: 3px;
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
}
.pg-msg {
  white-space: pre-wrap;
}
.pg-note-inline {
  display: block;
  color: var(--vp-c-text-2);
}
.pg-views button {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border-right: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-2);
  font-weight: 550;
}
.pg-views button[aria-selected='true'] {
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: inset 0 2px 0 var(--vp-c-brand-1);
}
.pg-views button:disabled {
  opacity: 0.45;
}
.pg-count {
  padding: 0 5px;
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-3);
  font-size: 11px;
}
.pg-breakdown,
.pg-rust,
.pg-ir,
.pg-plain {
  height: 480px;
  overflow: auto;
}
.pg-codeview {
  display: flex;
  flex-direction: column;
}
.pg-codeview .pg-rust,
.pg-codeview .pg-ir,
.pg-codeview .pg-plain {
  height: 446px;
}
.pg-breakdown {
  padding: 12px 14px;
  font-size: 13.5px;
  line-height: 1.55;
}
.pg-empty {
  color: var(--vp-c-text-3);
}
.pg-timeline {
  display: flex;
  gap: 2px;
  height: 24px;
  margin-bottom: 14px;
  border-radius: 4px;
  overflow: hidden;
  font-size: 11.5px;
}
.pg-seg {
  display: flex;
  align-items: center;
  min-width: 0;
  padding: 0 6px;
  overflow: hidden;
  color: #fff;
  white-space: nowrap;
}
.pg-seg span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.pg-seg.check {
  background: #3178c6;
}
.pg-seg.lower {
  background: #7a5af5;
}
.pg-seg.emit {
  background: #ce412b;
}
.pg-seg.failed {
  background: repeating-linear-gradient(135deg, var(--pg-red) 0 6px, #a3261a 6px 12px);
}
.pg-stages {
  margin: 0 !important;
  padding: 0 !important;
  list-style: none !important;
}
.pg-stage {
  position: relative;
  margin: 0 0 10px !important;
  padding: 9px 12px 10px 42px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
}
.pg-stage + .pg-stage::before {
  content: '';
  position: absolute;
  left: 22px;
  top: -11px;
  height: 10px;
  border-left: 2px solid var(--vp-c-divider);
}
.pg-stage.done {
  border-left: 3px solid var(--pg-green);
}
.pg-stage.input {
  border-left-color: var(--pg-accent);
}
.pg-stage.failed {
  border-color: var(--pg-red);
  border-left-width: 3px;
  background: linear-gradient(var(--pg-red-soft), transparent 90px);
}
.pg-stage.skipped {
  opacity: 0.55;
  border-style: dashed;
}
.pg-stage p {
  margin: 4px 0 0 !important;
  line-height: 1.55 !important;
}
.pg-stage-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
}
.pg-num {
  position: absolute;
  left: 11px;
  top: 9px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 11.5px;
  font-weight: 700;
}
.pg-stage.done .pg-num {
  background: var(--pg-green);
  color: #fff;
}
.pg-stage.input .pg-num {
  background: var(--pg-accent);
}
.pg-stage.failed .pg-num {
  background: var(--pg-red);
  color: #fff;
}
.pg-tool {
  color: var(--vp-c-text-3);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
}
.pg-ms {
  margin-left: auto;
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
  font-size: 12.5px;
}
.pg-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
}
.pg-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px 1px 3px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
}
.pg-chip:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
}
.pg-chip.program {
  padding-left: 8px;
}
.pg-chip:disabled {
  cursor: default;
}
.pg-chip-kind {
  padding: 0 5px;
  border-radius: 9px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-3);
  font-family: var(--vp-font-family-base);
  font-size: 10.5px;
}
.pg-more {
  color: var(--vp-c-text-3);
  font-size: 12px;
}
.pg-composition {
  display: flex;
  gap: 1px;
  height: 12px;
  margin-top: 8px;
  border-radius: 3px;
  overflow: hidden;
}
.pg-composition span,
.pg-swatch {
  min-width: 2px;
}
.pg-swatch {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
}
.program {
  background: var(--pg-accent);
}
.pg-chip.program {
  background: var(--vp-c-bg-soft);
}
.rt0 {
  background: #3178c6;
}
.rt1 {
  background: #7a5af5;
}
.rt2 {
  background: #2e9e6b;
}
.rt3 {
  background: #c08a1e;
}
.rt4 {
  background: #b04a8a;
}
.rt5 {
  background: #5f7a99;
}
.pg-sub {
  color: var(--vp-c-text-2);
  font-size: 12.5px;
}
.pg-link {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.pg-failure {
  margin-top: 8px;
}
.pg-failure-head {
  color: var(--vp-c-text-1);
}
.pg-diag {
  margin-top: 8px;
  color: var(--pg-red);
}
.pg-diag-head {
  font-weight: 550;
}
.pg-frame {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: 4px;
  background: var(--vp-c-bg-alt);
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
}
.pg-frame .fl {
  display: flex;
  white-space: pre;
}
.pg-frame .fn {
  flex: none;
  width: 4ch;
  margin-right: 2ch;
  color: var(--vp-c-text-3);
  text-align: right;
  user-select: none;
}
.pg-frame .at {
  color: var(--vp-c-text-1);
}
.pg-caret {
  color: var(--pg-red);
  font-weight: 700;
}
.pg-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 10px;
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 12.5px;
}
.pg-toolbar label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--vp-c-text-2);
}
.pg-toolbar button {
  padding: 1px 10px;
  font-size: 12.5px;
}
.pg-muted {
  color: var(--vp-c-text-3);
}
.pg-rust {
  padding: 8px 0;
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  line-height: var(--pg-line);
  color: var(--vp-c-text-1);
}
.pg-rust :deep(.rl) {
  display: flex;
  white-space: pre;
}
.pg-rust :deep(.rl.flash) {
  background: color-mix(in srgb, var(--pg-accent) 22%, transparent);
  transition: background 1s;
}
.pg-rust :deep(.rn) {
  position: sticky;
  left: 0;
  flex: none;
  width: 52px;
  padding-right: 10px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-3);
  text-align: right;
  user-select: none;
}
.pg-rust :deep(.rc) {
  padding-right: 16px;
}
.pg-rust :deep(.fold .rc) {
  color: var(--vp-c-text-2);
}
.pg-rust :deep(.pg-unfold) {
  padding: 0 8px;
  border: 1px dashed var(--vp-c-divider);
  border-radius: 3px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-brand-1);
  font-family: var(--vp-font-family-base);
  font-size: 11.5px;
  cursor: pointer;
}
.pg-ir {
  padding: 10px 12px;
}
.pg-plain {
  margin: 0;
  padding: 10px 12px;
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  line-height: var(--pg-line);
}
.pg :deep(.hl-keyword) {
  color: var(--pg-keyword);
}
.pg :deep(.hl-string) {
  color: var(--pg-string);
}
.pg :deep(.hl-comment) {
  color: var(--pg-comment);
  font-style: italic;
}
.pg :deep(.hl-number) {
  color: var(--pg-number);
}
.pg :deep(.hl-type) {
  color: var(--pg-type);
}
.pg :deep(.hl-macro) {
  color: var(--pg-macro);
}
.pg :deep(.hl-lifetime),
.pg :deep(.hl-attribute) {
  color: var(--pg-attr);
}
.pg-foot {
  margin: 10px 0 0 !important;
  color: var(--vp-c-text-2);
  font-size: 13px;
}
.pg button:focus-visible,
.pg select:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}
@media (max-width: 860px) {
  .pg-main {
    grid-template-columns: minmax(0, 1fr);
  }
  .pg-out {
    border-left: 0;
    border-top: 1px solid var(--vp-c-divider);
  }
  .pg-editor,
  .pg-breakdown {
    height: 380px;
  }
}
</style>
