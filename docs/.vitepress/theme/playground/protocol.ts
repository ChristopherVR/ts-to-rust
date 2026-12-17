// Messages between the playground page and its Worker (scripts/playground/worker.mjs), and the
// result of one conversion (scripts/playground/engine.mjs's `convertProject`). Plain data only.

export type Target = 'node' | 'browser'
export type Stage = 'input' | 'check' | 'lower' | 'emit'

/** A diagnostic: TypeScript's, or the reason the compiler rejected the program (fail closed). */
export interface Diagnostic {
  readonly stage: Stage
  /** The file, relative to the project; null when the message has no position. */
  readonly file: string | null
  /** 1-based; 0 without a position. */
  readonly line: number
  readonly column: number
  /** TypeScript's code (`TS2322`), or null for the compiler's own reasons. */
  readonly code: string | null
  readonly message: string
  /** What the playground adds (an npm package it cannot load). */
  readonly note?: string
}

export interface StageTime {
  readonly ms: number
  readonly ok: boolean
}

/** An embedded runtime submodule of the generated Rust, by its 1-based line span. */
export interface Runtime {
  readonly name: string
  readonly start: number
  readonly end: number
}

export interface Result {
  readonly ok: boolean
  readonly entry: string
  readonly target: Target
  /** 'tsconfig.json' when the files had one at the top (passed as --project). */
  readonly project: string | null
  readonly stages: { readonly check: StageTime | null; readonly lower: StageTime | null; readonly emit: StageTime | null }
  /** What TypeScript checked, once it got that far. */
  readonly program: {
    readonly files: readonly { readonly name: string; readonly lines: number; readonly declaration: boolean }[]
    readonly libraries: number
    readonly declarations: readonly string[]
    readonly total: number
  } | null
  readonly diagnostics: readonly Diagnostic[]
  /** The IR as JSON text, as the emitter read it. */
  readonly ir: string | null
  readonly irBytes: number
  readonly rust: string | null
  readonly runtimes: readonly Runtime[]
  /** The .deps.toml the command line would write beside the module. */
  readonly dependencies: string | null
}

export interface ConvertRequest {
  readonly files: Readonly<Record<string, string>>
  readonly entry: string
  readonly target: Target
}

export type ToWorker = { readonly type: 'convert'; readonly id: number } & ConvertRequest

export type FromWorker =
  | { readonly type: 'started'; readonly id: number; readonly loadMs: number; readonly typescript: string }
  | { readonly type: 'result'; readonly id: number; readonly result: Result }
  | { readonly type: 'failure'; readonly id: number; readonly message: string }
