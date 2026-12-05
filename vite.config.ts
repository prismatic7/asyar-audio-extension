import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineExtensionConfig } from 'asyar-sdk/vite';

const root = dirname(fileURLToPath(import.meta.url));

/**
 * The host mounts a background worker as an iframe document, so one has to be
 * written beside the bundle. A bare module script tag is the whole of it.
 */
const WORKER_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>worker</title>
    <script type="module" crossorigin src="./worker.js"></script>
  </head>
  <body></body>
</html>
`;

/**
 * The SDK loads ExtensionContext with a dynamic `import()`, which Rollup would
 * emit as a second file the host would have to serve. Every worker ships as one
 * self-contained module, so inline the dynamic imports. `defineExtensionConfig`
 * replaces `build.rollupOptions.output` wholesale, hence the `config` hook.
 */
const singleFile = {
  name: 'asyar-single-file',
  config(config) {
    const build = (config.build ??= {});
    const rollup = (build.rollupOptions ??= {});
    const output = Array.isArray(rollup.output) ? rollup.output[0] : (rollup.output ?? {});
    rollup.output = { ...output, inlineDynamicImports: true };
  },
};

const workerHtml = {
  name: 'asyar-worker-html',
  apply: 'build',
  closeBundle() {
    writeFileSync(join(root, 'dist', 'worker.html'), WORKER_HTML);
  },
};

export default defineExtensionConfig({
  root,
  worker: 'src/worker.ts',
  view: false,
  config: {
    build: { target: 'es2022' },
    plugins: [singleFile, workerHtml],
  },
});
