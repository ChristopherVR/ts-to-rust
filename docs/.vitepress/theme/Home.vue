<script setup lang="ts">
import { withBase } from 'vitepress'
import Coast from './coast/Coast.vue'

const guides = [
  ['Language support', '/language/', 'Check which types, expressions and APIs you can compile.'],
  ['Modules and packages', '/modules/', 'Compile TypeScript and CommonJS dependencies from source or opt into JavaScript interop.'],
  ['Configuration', '/configuration', 'Look up CLI flags, project settings and compiler options.'],
  ['Generated code', '/generated-code', 'Call your functions from a Rust crate and share values across threads.'],
  ['Semantics and limitations', '/limitations', 'Understand where behaviour differs from Node.js and why conversion can stop.'],
  ['Contributing', '/contributing', 'Build the compiler and test generated programs against Node.js.'],
]
</script>

<template>
  <main>
    <section class="hero">
      <Coast />
      <div class="wrap">
        <h1>TypeScript to<br>native Rust<span class="cursor" aria-hidden="true"></span></h1>
        <p>Compile checked TypeScript to native Rust with exact JavaScript semantics. No JS engine or garbage collector.</p>
        <div class="actions">
          <a :href="withBase('/getting-started')" class="primary">
            Get started
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10h14m-6-6 6 6-6 6"/></svg>
          </a>
          <a :href="withBase('/how-it-works')">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 5C8 3 5 3 1.5 3.5v13C5 16 8 16 10 18c2-2 5-2 8.5-1.5v-13C15 3 12 3 10 5v13"/></svg>
            How it works
          </a>
        </div>
      </div>
    </section>

    <div class="wrap">
      <section class="comparison vp-doc" aria-label="Example conversion">
        <div class="file">
          <div class="bar"><span class="ts">TS</span>example.ts</div>
          <slot name="source" />
        </div>
        <div class="transfer" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3h3v3h3v3h3v6h-3v3h-3v3h-3v-4h3v-3H2v-4h13V7h-3z"/></svg>
        </div>
        <div class="file">
          <div class="bar"><span class="rs">R</span>example.rs</div>
          <slot name="output" />
        </div>
      </section>
      <div class="caption">
        <p>Try it in the <a :href="withBase('/playground')">playground</a>, with
          <a :href="withBase('/getting-started#convert-a-file')">your first file</a>, or explore
          <a :href="withBase('/examples')">complete examples</a>.</p>
      </div>

      <section class="guides" id="where-to-start">
        <h2>Explore the docs</h2>
        <p>ts-to-rust is in early development. If the compiler can’t reproduce a construct exactly, it stops with a file, line, column and reason. Your previous output stays intact.</p>
        <div class="links">
          <a v-for="[label, path, detail] in guides" :key="path" :href="withBase(path)">
            <strong>{{ label }}
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M2 8h12M9 3l5 5-5 5"/>
              </svg>
            </strong>
            {{ detail }}
          </a>
        </div>
      </section>

      <section class="notes">
        <details id="design-rules">
          <summary>Design rules</summary>
          <p>The compiler checks that supported code behaves like JavaScript, including negative zero, NaN, UTF-16 strings and property order. Where correctness depends on proving that sharing is unobservable, conversion requires that proof.</p>
          <p>Identical input produces byte-identical Rust with LF line endings, no timestamps and no machine-specific paths. Generated values are <code>Send + Sync</code>. Objects with identity use <code>Arc&lt;RwLock&lt;..&gt;&gt;</code> handles.</p>
          <p>Language features apply to every project. Dependencies compile from their own <a :href="withBase('/modules/typescript-packages')">TypeScript</a> or <a :href="withBase('/modules/javascript-packages')">JavaScript</a> source. Running JavaScript in an embedded engine requires <a :href="withBase('/modules/interop')">interop mode</a>.</p>
        </details>
        <details id="the-goal">
          <summary>The goal</summary>
          <p>The project aims to compile a TypeScript Office Open XML library and dependencies such as <code>@xmldom/xmldom</code> into a native, multithreaded Rust crate. That workload guides which language features get implemented first.</p>
        </details>
      </section>
    </div>
  </main>
</template>

<style scoped>
.wrap { width: min(84%, 1184px); margin-inline: auto; }
.hero {
  isolation: isolate;
  position: relative;
  padding: clamp(128px, 10vw, 176px) 0 clamp(178px, 14.5vw, 258px);
  color: #132441;
  border-bottom: 4px solid #152340;
}
.dark .hero { color: #fffcf2; }
h1, h2 {
  font-weight: 800;
  letter-spacing: -.024em;
  line-height: 1.045;
}
h1 { font-size: clamp(60px, 6.25vw, 100px); }
.cursor {
  display: inline-block;
  width: .54em;
  height: .12em;
  background: #ff602f;
  margin-left: .09em;
  vertical-align: baseline;
}
.hero p {
  margin-block: 24px 32px;
  max-width: 26em;
  font-size: clamp(18px, 1.42vw, 22px);
  font-weight: 490;
  letter-spacing: -.018em;
  line-height: 1.5;
  text-wrap: pretty;
}
.actions { display: flex; gap: 16px; }
.actions a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 16px;
  font-weight: 710;
  letter-spacing: -.025em;
  background: #fffdf4;
  color: #14213b;
  border: 2px solid;
  border-radius: 9px;
  box-shadow: 0 4px #14213b;
  min-height: 52px;
  padding-inline: 22px;
  transition: transform .15s, box-shadow .15s;
}
.actions .primary { background: #ff793e; }
.actions a:hover { transform: translateY(-3px); box-shadow: 0 7px #14213b; }
.actions a:active { transform: translateY(3px); box-shadow: 0 1px #14213b; }
.actions svg { width: 20px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linejoin: round; stroke-linecap: round; }
.comparison {
  margin-top: 54px;
  position: relative;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 32px;
}
.file {
  --vp-code-copy-code-hover-bg: #263754;
  --vp-code-copy-code-hover-border-color: #40506c;
  --vp-code-copy-code-active-text: #eef6ff;
  position: relative;
  background: #15223b;
  border-radius: 14px;
  border: 2px solid #121e37;
  box-shadow: 0 4px #15223b24;
}
.dark .file { border-color: #354664; }
.bar {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 14px 20px;
  background: #1e2e4a;
  color: #f5f7ff;
  border-radius: 12px 12px 0 0;
  font: 600 14px var(--vp-font-family-mono);
  border-bottom: 1px solid #ffffff20;
}
.bar span { width: 22px; height: 22px; text-align: center; }
.ts { background: #368dea; border-radius: 3px; font: bold 13px/26px var(--vp-font-family-base); padding-left: 3px; }
.rs { background: #ff8452; color: #131f34; border-radius: 50%; font: 900 17px/22px Georgia, serif; outline: 2px dashed #ff8452; }
.file :deep(div[class*="language-"]) {
  background: transparent;
  margin: 0;
  overflow: visible;
  border-radius: 0;
}
.file :deep(pre) { padding: 25px 0; }
.file :deep(pre code) {
  font-size: clamp(14px, 1.07vw, 16px);
  padding: 0 20px;
  line-height: 1.8;
  width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.file :deep(.shiki span) { color: var(--shiki-dark) !important; }
.file :deep(.lang) { display: none; }
.file :deep(button.copy) {
  top: -46px;
  right: 10px;
  opacity: 1;
  background-color: transparent;
  border: none;
  filter: brightness(1.7);
}
.file :deep(button.copy:hover) { background-color: #ffffff12; }
.file :deep(button.copy.copied) { filter: none; }
.transfer {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  border: 3px solid #15223b;
  background: #ff8545;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #15223b;
  z-index: 1;
}
.transfer svg { width: 24px; }
.caption { text-align: center; margin: 24px auto; font-size: 15px; }
.caption a, .notes a { color: var(--vp-c-brand-1); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
.guides { padding-top: 68px; }
h2 { font-size: clamp(36px, 4vw, 52px); }
.guides p, .notes p { margin: 20px 0; max-width: 74ch; line-height: 1.75; color: var(--vp-c-text-2); }
.links { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px 44px; margin-top: 40px; }
.links a { border-top: 2px solid var(--vp-c-divider); padding-top: 20px; color: var(--vp-c-text-2); line-height: 1.65; }
.links strong { display: block; color: var(--vp-c-text-1); font-size: 19px; letter-spacing: -.025em; margin-bottom: 6px; }
.links svg { float: right; margin-top: 6px; width: 18px; color: var(--vp-c-brand-1); }
.links a:hover, .links a:hover strong, summary:hover { color: var(--vp-c-brand-1); border-color: currentColor; }
.notes { margin: 64px 0; }
details { border-top: 1px solid var(--vp-c-divider); }
summary { padding: 18px 0; font-size: 18px; font-weight: 660; cursor: pointer; }
@media (max-width: 1150px) {
  .wrap { width: 90%; }
  .hero p { max-width: 47%; }
  .links { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 959px) {
  .hero { padding-block: 112px 150px; }
  h1 { font-size: 6.8vw; }
  .hero p { font-size: 17px; max-width: 49%; }
  .actions a { padding-inline: 15px; font-size: 15px; }
  .comparison { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .transfer { position: static; justify-self: center; margin-block: -5px; transform: rotate(90deg); width: 42px; height: 42px; }
}
@media (max-width: 759px) {
  .hero { text-align: center; padding-block: 100px 335px; }
  .hero p { margin: 18px auto 24px; max-width: 26em; font-size: clamp(16px, 4vw, 18px); text-wrap: balance; }
  h1 { font-size: clamp(39px, 12vw, 67px); }
  .actions { gap: 12px; justify-content: center; }
  .actions a { font-size: clamp(13px, 3.8vw, 16px); min-height: 46px; padding-inline: 3.5vw; gap: 6px; }
  .actions svg { width: 17px; }
  .comparison { margin-top: 32px; }
  .file :deep(pre code) { padding: 0 14px; }
  .guides { padding-top: 36px; }
  .links { grid-template-columns: 1fr; gap: 22px; }
  .notes { margin-block: 40px; }
}
</style>
