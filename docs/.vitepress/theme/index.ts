import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import { defineAsyncComponent } from 'vue'
import Mermaid from './Mermaid.vue'
import PipelineDiagram from './components/PipelineDiagram.vue'
import './theme.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('Mermaid', Mermaid)
    app.component('PipelineDiagram', PipelineDiagram)
    // The playground is loaded only on its page, and its Worker (the compiler) only when it
    // first converts.
    app.component('TsPlayground', defineAsyncComponent(() => import('./components/Playground.vue')))
  },
} satisfies Theme
