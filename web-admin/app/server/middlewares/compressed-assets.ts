import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import express, { type RequestHandler } from 'express';

// Immutable client builds only. Use the normal static handler for old builds,
// range requests, unknown files and clients without a supported encoding.
export function compressedAssets(directory: string): RequestHandler {
  const root = resolve(directory);
  const names = new Set(existsSync(root) ? readdirSync(root) : []);
  const serve = express.static(root, {
    redirect: false,
    setHeaders(res, file) {
      res.setHeader('Content-Type', /\.js\.(br|gz)$/.test(file)
        ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8');
      res.setHeader('Content-Encoding', file.endsWith('.br') ? 'br' : 'gzip');
    },
  });
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range ||
        !/^\/[\w.$-]+\.(js|css)$/.test(req.path)) return next();
    const name = req.path.slice(1);
    if (!names.has(name) || !names.has(name + '.br') || !names.has(name + '.gz')) return next();

    res.vary('Accept-Encoding');
    const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
    if (encoding !== 'br' && encoding !== 'gzip') return next();
    const original = req.url;
    req.url = '/' + name + (encoding === 'br' ? '.br' : '.gz');
    serve(req, res, (error) => {
      // A deployment may have removed a variant since startup. Restore the
      // original URL so the existing static handler can serve the source.
      req.url = original;
      next(error);
    });
  };
}
