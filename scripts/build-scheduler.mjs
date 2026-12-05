// Compile the scheduler independently when unrelated app type errors block a full build.
// The crawler and listing maintenance modules must already be built.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import ts from 'typescript';
if (!existsSync('dist/src/index.js') || !existsSync('dist/src/database/listingMaintenance.js')) {
  throw new Error('Run npm run build to compile the crawler and listing maintenance before rebuilding the scheduler.');
}
mkdirSync('dist/src/config', { recursive: true });
for (const [sourcePath, outputPath] of [
  ['src/scheduler.ts', 'dist/src/scheduler.js'],
]) {
  const result = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  const errors = result.diagnostics?.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error) ?? [];
  if (errors.length > 0) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(errors, {
      getCurrentDirectory: () => process.cwd(),
      getCanonicalFileName: (fileName) => fileName,
      getNewLine: () => '\n',
    }));
  }
  writeFileSync(outputPath, result.outputText);
}

// Smoke-load the compiled entrypoint without loading the user's project .env.
process.env.NODE_ENV = 'test';
const scheduler = await import('../dist/src/scheduler.js');
if (typeof scheduler.startScheduler !== 'function') throw new Error('Compiled scheduler did not export startScheduler.');
process.stdout.write('[SCHEDULER BUILD] Compiled scheduler import passed; background crawling enabled.\n');
