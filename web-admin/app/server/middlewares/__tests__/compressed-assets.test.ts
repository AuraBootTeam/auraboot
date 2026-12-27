// @vitest-environment node
import { unlinkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import express from 'express';
import { expect, it } from 'vitest';
import { compressedAssets } from '../compressed-assets';

it('negotiates JS representations and retains static fallback and conditional GET', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-test-'));
  const file = join(root, 'module-A.js');
  const code = 'export default 123;';
  writeFileSync(file, code);
  writeFileSync(file + '.br', brotliCompressSync(code));
  writeFileSync(file + '.gz', gzipSync(code));
  writeFileSync(join(root, 'plain.css'), '.x{}');
  const app = express();
  app.use('/assets', compressedAssets(root), express.static(root));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const base = 'http://127.0.0.1:' + address.port + '/assets/';
    const read = (accept: string, extra: Record<string, string> = {}) =>
      fetch(base + 'module-A.js?v=1', { headers: { 'accept-encoding': accept, ...extra } });
    for (const encoding of ['br', 'gzip']) {
      const response = await read(encoding);
      expect(response.headers.get('content-encoding')).toBe(encoding);
      expect(response.headers.get('content-type')).toContain('javascript');
      expect(response.headers.get('vary')).toContain('Accept-Encoding');
      expect(await response.text()).toBe(code);
    }
    const plain = await read('br;q=0, gzip;q=0, identity');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.text()).toBe(code);
    expect(await (await read('identity', { range: 'bytes=0-2' })).text()).toBe('exp');
    expect(await (await fetch(base + 'plain.css')).text()).toBe('.x{}');
    const conditional = await read('br', { 'if-none-match': '*', 'cache-control': 'max-age=0' });
    expect(conditional.status).toBe(304);
    const head = await fetch(base + 'module-A.js', { method: 'HEAD', headers: { 'accept-encoding': 'br' } });
    expect(head.headers.get('content-encoding')).toBe('br');
    expect(await head.text()).toBe('');
    unlinkSync(file + '.br');
    const fallback = await read('br');
    expect(fallback.headers.get('content-encoding')).toBeNull();
    expect(await fallback.text()).toBe(code);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
