// The page side of the playground's Worker. The Worker starts on the first conversion and loads
// the compiler then; Stop (or the time limit) terminates it, and the next conversion starts a
// new one. One conversion runs at a time: a newer request replaces one still waiting.
import { LIMITS } from './limits'
import type { ConvertRequest, FromWorker, Result } from './protocol'

export type Outcome =
  | { readonly kind: 'result'; readonly result: Result; readonly ms: number }
  | { readonly kind: 'stopped'; readonly reason: 'stop' | 'time' }
  | { readonly kind: 'failure'; readonly message: string }

export interface Progress {
  /** The compiler is loading (first conversion of a Worker). */
  readonly loading: boolean
  readonly loadMs?: number
  readonly typescript?: string
}

export class PlaygroundClient {
  private worker: Worker | null = null
  private nextId = 1
  private pending: { id: number; resolve: (o: Outcome) => void; timer: ReturnType<typeof setTimeout>; started: number } | null = null
  private loaded = false

  constructor(private readonly workerUrl: string, private readonly onProgress: (p: Progress) => void) {}

  get running(): boolean {
    return this.pending !== null
  }

  convert(request: ConvertRequest): Promise<Outcome> {
    if (this.pending) this.stop('stop')
    return new Promise((resolve) => {
      const id = this.nextId++
      const timer = setTimeout(() => this.stop('time'), LIMITS.millis)
      this.pending = { id, resolve, timer, started: performance.now() }
      if (!this.loaded) this.onProgress({ loading: true })
      this.ensureWorker().postMessage({ type: 'convert', id, ...request })
    })
  }

  /** Terminates the Worker; a conversion in progress ends as stopped. */
  stop(reason: 'stop' | 'time' = 'stop'): void {
    this.worker?.terminate()
    this.worker = null
    this.loaded = false
    const p = this.pending
    this.pending = null
    if (p) {
      clearTimeout(p.timer)
      p.resolve({ kind: 'stopped', reason })
    }
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(this.workerUrl, { type: 'module' })
      this.worker.onmessage = (event: MessageEvent<FromWorker>) => this.receive(event.data)
      this.worker.onerror = (event) => this.fail(`The playground's Worker failed: ${event.message || 'it could not load'}`)
    }
    return this.worker
  }

  private fail(message: string) {
    const p = this.pending
    this.worker?.terminate()
    this.worker = null
    this.loaded = false
    this.pending = null
    if (p) {
      clearTimeout(p.timer)
      p.resolve({ kind: 'failure', message })
    }
  }

  private receive(message: FromWorker): void {
    const p = this.pending
    if (!p || message.id !== p.id) return
    if (message.type === 'started') {
      // The time limit counts from here once the compiler has loaded.
      if (!this.loaded) {
        this.loaded = true
        this.onProgress({ loading: false, loadMs: message.loadMs, typescript: message.typescript })
        clearTimeout(p.timer)
        p.timer = setTimeout(() => this.stop('time'), LIMITS.millis)
        p.started = performance.now()
      }
      return
    }
    this.pending = null
    clearTimeout(p.timer)
    if (message.type === 'result') p.resolve({ kind: 'result', result: message.result, ms: performance.now() - p.started })
    else p.resolve({ kind: 'failure', message: message.message })
  }
}
