<script setup lang="ts">
// One node of a collapsible JSON tree (the playground's IR view). Children are rendered only
// when a node is open, and long arrays a page at a time, so a large IR stays quick to show. An
// IR node's `kind` and `name` are shown beside it while it is closed.
import { computed, ref } from 'vue'

const props = defineProps<{ value: unknown; label?: string | number; depth?: number }>()
const depth = computed(() => props.depth ?? 0)
const PAGE = 100

const isObject = computed(() => typeof props.value === 'object' && props.value !== null)
const isArray = computed(() => Array.isArray(props.value))
const entries = computed<[string | number, unknown][]>(() => {
  if (!isObject.value) return []
  return isArray.value
    ? (props.value as unknown[]).map((v, i) => [i, v])
    : Object.entries(props.value as Record<string, unknown>)
})
const open = ref(depth.value < 2 && entries.value.length <= 40)
const shown = ref(PAGE)

const preview = computed(() => {
  if (!isObject.value) return ''
  if (isArray.value) return `${entries.value.length} item${entries.value.length === 1 ? '' : 's'}`
  const v = props.value as Record<string, unknown>
  const bits = ['kind', 'name', 'type', 'op']
    .filter((k) => typeof v[k] === 'string')
    .map((k) => `${k}: ${JSON.stringify(v[k])}`)
  return bits.length ? bits.join(', ') : `${entries.value.length} key${entries.value.length === 1 ? '' : 's'}`
})

const scalar = computed(() => (props.value === undefined ? 'undefined' : JSON.stringify(props.value)))
const scalarKind = computed(() => (props.value === null ? 'null' : typeof props.value))
</script>

<template>
  <div class="jt" :class="{ root: depth === 0 }">
    <template v-if="isObject">
      <button type="button" class="jt-toggle" :aria-expanded="open" @click="open = !open">
        <span class="jt-caret" aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
        <span v-if="label !== undefined" class="jt-key">{{ label }}:</span>
        <span class="jt-brace">{{ isArray ? '[' : '{' }}</span>
        <span v-if="!open" class="jt-preview">{{ preview }}</span>
        <span v-if="!open" class="jt-brace">{{ isArray ? ']' : '}' }}</span>
      </button>
      <div v-if="open" class="jt-children">
        <JsonTree
          v-for="[key, child] in entries.slice(0, shown)"
          :key="key"
          :value="child"
          :label="key"
          :depth="depth + 1"
        />
        <button v-if="entries.length > shown" type="button" class="jt-more" @click="shown += PAGE">
          Show {{ Math.min(PAGE, entries.length - shown) }} more of {{ entries.length - shown }}
        </button>
      </div>
      <span v-if="open" class="jt-brace jt-close">{{ isArray ? ']' : '}' }}</span>
    </template>
    <div v-else class="jt-leaf">
      <span v-if="label !== undefined" class="jt-key">{{ label }}:</span>
      <span :class="`jt-${scalarKind}`">{{ scalar }}</span>
    </div>
  </div>
</template>

<style scoped>
.jt {
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  line-height: 20px;
}
.jt-toggle {
  display: flex;
  gap: 5px;
  align-items: baseline;
  padding: 0;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.jt-toggle:hover .jt-key,
.jt-toggle:hover .jt-preview {
  text-decoration: underline;
}
.jt-caret {
  display: inline-block;
  width: 10px;
  color: var(--vp-c-text-3);
}
.jt-children {
  margin-left: 6px;
  padding-left: 12px;
  border-left: 1px solid var(--vp-c-divider);
}
.jt-leaf {
  padding-left: 15px;
  white-space: pre-wrap;
  word-break: break-all;
}
.jt-close {
  display: block;
  padding-left: 15px;
}
.jt-key {
  color: var(--pg-key, var(--vp-c-text-1));
}
.jt-brace,
.jt-preview {
  color: var(--vp-c-text-3);
}
.jt-string {
  color: var(--pg-string, #22863a);
}
.jt-number,
.jt-boolean,
.jt-null {
  color: var(--pg-number, #b5560f);
}
.jt-more {
  margin: 2px 0 2px 15px;
  padding: 0 8px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 3px;
  color: var(--vp-c-brand-1);
  font: inherit;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 1px;
}
</style>
