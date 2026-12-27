import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { Plugin } from 'vite';

const br = promisify(brotliCompress);
const gz = promisify(gzip);

// Use the emitted bytes, including any final URL rewrites. Never compress SSR
// output, source maps, or files copied from the public directory.
export function compressedAssets(): Plugin {
  return {
    name: 'auraboot-compressed-assets',
    apply: 'build',
    async writeBundle(options, bundle) {
      const dir = options.dir;
      if (!dir || this.environment.name !== 'client') return;
      const files = Object.keys(bundle).filter(name => /^assets\/[\w.$-]+\.(js|css)$/.test(name));
      // Bound the number of simultaneous file handles and compression buffers.
      async function worker() {
        for (let name = files.pop(); name; name = files.pop()) {
          const file = join(dir!, name);
          const bytes = await readFile(file);
          if (bytes.length < 1024) continue;
          const compressed = await br(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
          await writeFile(file + '.br', compressed);
          await writeFile(file + '.gz', await gz(bytes));
        }
      }
      await Promise.all(Array.from({ length: 4 }, worker));
    },
  };
}
