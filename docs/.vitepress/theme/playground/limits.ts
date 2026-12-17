// The bounds of a playground conversion. The Worker enforces the input limits too
// (scripts/playground/engine.mjs); the time limit ends a conversion by terminating the Worker.
export const LIMITS = {
  /** Files one conversion may be given. */
  files: 200,
  /** Characters of source (names included). */
  bytes: 2 * 1024 * 1024,
  /** Milliseconds before the Worker is terminated (the first run includes loading it). */
  millis: 60_000,
} as const
