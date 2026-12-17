<script setup lang="ts">
// How a conversion runs: TypeScript checks the program, the front end lowers it to IR, the
// native emitter writes Rust with only the runtime parts it uses. Under each stage, what makes
// it stop: every stage fails closed, at a source position, and writes nothing. Plain HTML, so
// it reflows on a phone and follows the colour scheme.
import { withBase } from 'vitepress'
</script>

<template>
  <figure class="flow" aria-label="How ts-to-rust turns TypeScript into Rust">
    <ol class="flow-row">
      <li class="flow-box flow-in">
        <span class="flow-step">Input</span>
        <strong>Your TypeScript</strong>
        <span>An entry file and what it imports: <code>.ts</code>, <code>.mts</code>, <code>.cts</code>, with its <code>tsconfig.json</code></span>
      </li>
      <li class="flow-box">
        <span class="flow-step">1</span>
        <strong>Parse and type-check</strong>
        <span>The official TypeScript compiler, strict mode. Nothing is evaluated.</span>
        <code class="flow-src">typescript 5.9.3</code>
        <p class="flow-stop">Stops on any type error, with TypeScript’s diagnostic.</p>
      </li>
      <li class="flow-box">
        <span class="flow-step">2</span>
        <strong>Lower to IR</strong>
        <span>Every construct becomes typed, versioned JSON: numbers <code>f64</code>, strings UTF-16, classes handles, <code>throw</code> a <code>Result</code>.</span>
        <code class="flow-src">src/transpile.mjs</code>
        <p class="flow-stop">Stops at <code>file:line:column</code> on anything it cannot reproduce exactly.</p>
      </li>
      <li class="flow-box">
        <span class="flow-step">3</span>
        <strong>Emit Rust</strong>
        <span>Validates the IR, works out which functions can fail, writes the module.</span>
        <code class="flow-src">native/src (ts-to-rust-emit)</code>
        <p class="flow-stop">Rejects IR of another version or shape.</p>
      </li>
      <li class="flow-box flow-out">
        <span class="flow-step">Output</span>
        <strong>One <code>.rs</code> module</strong>
        <span>Your functions and types, plus only the runtime parts they use (<code>__tsr_map</code>, <code>__tsr_regex</code>, ...); a <code>.deps.toml</code> when host APIs need crates.</span>
      </li>
    </ol>
    <figcaption>
      Each stage either completes or stops the conversion with a position and a reason, and the previous output stays as it was.
      The <a :href="withBase('/playground')">playground</a> runs these stages in your browser and shows what each produced;
      <a :href="withBase('/how-it-works')">How it works</a> describes them in detail.
    </figcaption>
  </figure>
</template>

<style scoped>
.flow {
  margin: 24px 0;
  container-type: inline-size;
}
.flow-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 22px;
  margin: 0 !important;
  padding: 0 !important;
  list-style: none !important;
}
.flow-box {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 0 !important;
  padding: 10px 11px 11px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  font-size: 13px;
  line-height: 1.45 !important;
}
.flow-box + .flow-box::before {
  content: '';
  position: absolute;
  left: -20px;
  top: 30px;
  width: 16px;
  height: 2px;
  background: var(--vp-c-text-3);
}
.flow-box + .flow-box::after {
  content: '';
  position: absolute;
  left: -8px;
  top: 26px;
  border: 5px solid transparent;
  border-left-color: var(--vp-c-text-3);
}
.flow-box strong {
  color: var(--vp-c-text-1);
  font-size: 14px;
  font-weight: 700;
}
.flow-box > span:not(.flow-step) {
  color: var(--vp-c-text-2);
}
.flow-box code {
  font-size: 0.92em;
}
.flow-step {
  align-self: flex-start;
  padding: 0 7px;
  border-radius: 9px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.flow-in {
  border-color: #ff7039;
  border-width: 1.5px;
}
.flow-out {
  border-color: var(--vp-c-brand-1);
  border-width: 1.5px;
  background: var(--vp-c-brand-soft);
}
.flow-src {
  align-self: flex-start;
  color: var(--vp-c-text-3);
  font-size: 11.5px !important;
}
.flow-stop {
  margin: 4px 0 0 !important;
  padding: 5px 8px;
  border-left: 3px solid #e05139;
  border-radius: 0 4px 4px 0;
  background: #e0513914;
  color: var(--vp-c-text-1);
  font-size: 12px;
  line-height: 1.4 !important;
}
figcaption {
  margin-top: 12px;
  color: var(--vp-c-text-2);
  font-size: 13.5px;
  line-height: 1.6;
}
@container (max-width: 900px) {
  .flow-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
  }
  .flow-box + .flow-box::before {
    left: 24px;
    top: -16px;
    width: 2px;
    height: 14px;
  }
  .flow-box + .flow-box::after {
    left: 20px;
    top: -6px;
    border: 5px solid transparent;
    border-top-color: var(--vp-c-text-3);
  }
}
</style>
