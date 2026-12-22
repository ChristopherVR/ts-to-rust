import { defineConfig } from 'vitepress'

const repo = 'https://github.com/ChristopherVR/ts-to-rust'

export default defineConfig({
  title: 'ts-to-rust',
  description:
    'ts-to-rust compiles TypeScript to native Rust with exact JavaScript semantics, and fails closed on anything it cannot reproduce exactly.',
  base: '/ts-to-rust/',
  head: [['link', { rel: 'icon', href: '/ts-to-rust/crab.svg' }]],
  cleanUrls: true,
  lastUpdated: true,
  // package.json, node_modules and the build output are not pages.
  srcExclude: ['**/node_modules/**', 'README.md'],

  // The playground offers the repository's examples (examples/*/ts), outside docs/.
  vite: { server: { fs: { allow: ['..'] } } },

  markdown: {
    config(md) {
      // ```mermaid fences render client-side through the <Mermaid> component.
      const fence = md.renderer.rules.fence!
      md.renderer.rules.fence = (tokens, idx, options, env, self) => {
        const token = tokens[idx]
        if (token.info.trim() === 'mermaid') {
          return `<Mermaid code="${encodeURIComponent(token.content)}" />`
        }
        return fence(tokens, idx, options, env, self)
      }
    },
  },

  themeConfig: {
    logo: '/crab.svg',
    nav: [
      { text: 'Guide', link: '/getting-started' },
      { text: 'Examples', link: '/examples' },
      { text: 'Playground', link: '/playground' },
      { text: 'Language', link: '/language/' },
      { text: 'Reference', link: '/configuration' },
    ],

    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'Getting started', link: '/getting-started' },
          { text: 'How it works', link: '/how-it-works' },
          { text: 'Examples', link: '/examples' },
          { text: 'Playground', link: '/playground' },
          { text: 'Performance', link: '/performance' },
        ],
      },
      {
        text: 'Language support',
        items: [
          { text: 'Overview', link: '/language/' },
          { text: 'Values and control flow', link: '/language/control-flow' },
          { text: 'Numbers and operators', link: '/language/numbers' },
          { text: 'Strings and regular expressions', link: '/language/strings' },
          { text: 'Arrays', link: '/language/arrays' },
          { text: 'Bytes and binary data', link: '/language/bytes' },
          { text: 'Records and collections', link: '/language/records' },
          { text: 'Enums and namespaces', link: '/language/enums' },
          { text: 'Dynamically typed values', link: '/language/dynamic-values' },
          { text: 'Shared collections', link: '/language/sharing' },
          { text: 'Functions and closures', link: '/language/functions' },
          { text: 'Classes', link: '/language/classes' },
          { text: 'Errors and exceptions', link: '/language/errors' },
          { text: 'Module data and state', link: '/language/module-data' },
          { text: 'Async functions and promises', link: '/language/async' },
          { text: 'Dates', link: '/language/dates' },
          { text: 'Generators and iteration', link: '/language/generators' },
          { text: 'Host APIs', link: '/language/host-apis' },
        ],
      },
      {
        text: 'Modules & packages',
        items: [
          { text: 'Overview', link: '/modules/' },
          { text: 'Module resolution', link: '/modules/resolution' },
          { text: 'JavaScript packages', link: '/modules/javascript-packages' },
          { text: 'TypeScript packages', link: '/modules/typescript-packages' },
          { text: 'Interop mode', link: '/modules/interop' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'Configuration', link: '/configuration' },
          { text: 'Generated code and embedding', link: '/generated-code' },
          { text: 'Rust library API', link: '/rust-api' },
          { text: 'Native frontend and discovery', link: '/native-frontend' },
          { text: 'Project audit', link: '/project-audit' },
          { text: 'Semantics and limitations', link: '/limitations' },
        ],
      },
      {
        text: 'Project',
        items: [
          { text: 'Contributing and testing', link: '/contributing' },
          { text: 'FAQ', link: '/faq' },
          { text: 'License', link: '/license' },
        ],
      },
    ],

    outline: { level: [2, 3] },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: {
      pattern: `${repo}/edit/main/docs/:path`,
      text: 'Edit this page on GitHub',
    },
    footer: {
      message:
        'The compiler is licensed under GPL-3.0-only; generated code is exempt. TypeScript is a trademark of Microsoft Corporation; Rust is a trademark of the Rust Foundation; Node.js is a trademark of the OpenJS Foundation.',
    },
  },
})
