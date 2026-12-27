import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RequestHandler } from 'express';

// Immutable client builds only. Use the normal static handler for old builds,
// range requests, unknown files and clients without a supported encoding.
export function compressedAssets(directory: string): RequestHandler {
  const root = resolve(directory);
  const names = new Set(existsSync(root) ? readdirSync(root) : []);
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range ||
        !/^\/[\w.$-]+\.(js|css)$/.test(req.path)) return next();
    const name = req.path.slice(1);
    if (!names.has(name) || !names.has(name + '.br') || !names.has(name + '.gz')) return next();

    res.vary('Accept-Encoding');
    const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
    if (encoding !== 'br' && encoding !== 'gzip') return next();
    const file = name + (encoding === 'br' ? '.br' : '.gz');
    res.sendFile(file, {
      root,
      headers: {
        'Content-Type': name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8',
        'Content-Encoding': encoding,
      },
    });
  };
}
