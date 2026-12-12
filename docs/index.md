---
layout: home
markdownStyles: false
title: TypeScript to native Rust
description: ts-to-rust compiles checked TypeScript to native Rust with exact JavaScript semantics.
---

<script setup>
import Home from './.vitepress/theme/Home.vue'
</script>

<Home>

<template #source>

```ts
export function fahrenheit(celsius: number): number {
  return (celsius * 9) / 5 + 32;
}
```

</template>

<template #output>

```rust
pub fn fahrenheit(celsius: f64) -> f64 {
    ((celsius * 9_f64) / 5_f64) + 32_f64
}
```

</template>

</Home>
