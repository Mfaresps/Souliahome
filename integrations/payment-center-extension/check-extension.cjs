// Validate the staged extension against the actual app's installed Shopify/Preact declarations.
const path = require('path');
const ts = require('../../backend/node_modules/typescript');
const app = process.env.PAYMENT_CENTER_APP_PATH || 'C:/Users/UAS/soulia-payment-center';
const src = path.join(__dirname, 'src/Checkout.jsx');
const options = { allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2020,
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX, jsxImportSource: 'preact', esModuleInterop: true };
const host = ts.createCompilerHost(options);
const virtualDeclaration = path.join(__dirname, 'shopify.d.ts');
host.resolveModuleNames = (names, containingFile) => names.map(name => {
  const context = !name.startsWith('.') && path.resolve(containingFile).startsWith(__dirname)
    ? path.join(app, 'extensions/soulia-payment-block/src/Checkout.jsx') : containingFile;
  return ts.resolveModuleName(name, context, options, host).resolvedModule;
});
const program = ts.createProgram([src, virtualDeclaration], options, host);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => process.cwd(), getCanonicalFileName: n => n, getNewLine: () => '\n',
  }));
  process.exitCode = 1;
} else console.log('Payment Center extension typecheck passed (Shopify 2026.10 / Preact).');
