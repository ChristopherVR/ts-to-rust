const ts = require('typescript');

module.exports = function transpileTypeScript(content) {
  return ts.transpileModule(content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: this.resourcePath.endsWith('.cts') ? ts.ModuleKind.NodeNext : ts.ModuleKind.ESNext },
    fileName: this.resourcePath,
  }).outputText;
};
