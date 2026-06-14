const esbuild = require('esbuild');

async function main() {
  await esbuild.build({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    outfile: 'dist/extension.js',
    external: ['vscode'],
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    sourcemap: false,
    minify: false,
    treeShaking: true,
    keepNames: true,
  });
  console.log('Bundle complete: dist/extension.js');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
