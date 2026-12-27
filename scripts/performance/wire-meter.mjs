// Preload in the isolated HTTP/1 BFF only. Chromium may omit client hints
// for worker and icon requests. Count those bytes, but not Node loopbacks.
import { Server } from 'node:http';
import { createWriteStream } from 'node:fs';
import { isAbsolute } from 'node:path';

const path = process.env.PERF_WIRE_LOG;
if (!path || !isAbsolute(path)) throw new Error('Set an absolute PERF_WIRE_LOG');
const sink = createWriteStream(path, { flags: 'ax', mode: 0o600 });
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event === 'request') {
    const [request, response] = args;
    const socket = request.socket;
    const start = socket.bytesWritten;
    const t = Date.now();
    const client = !!request.headers['sec-ch-ua'] || /Chrome\//.test(request.headers['user-agent'] ?? '');
    const pathname = request.url.split('?')[0];
    const kind = pathname.endsWith('.data') ? 'router' : pathname.startsWith('/api/') ? 'api'
      : pathname.endsWith('.js') ? 'js' : pathname.endsWith('.css') ? 'css'
        : request.headers['sec-fetch-mode'] === 'navigate' ? 'html' : 'other';
    response.once('finish', () => {
      const bytes = socket.bytesWritten - start;
      sink.write(JSON.stringify({ client, kind, t, bytes, ms: Date.now() - t, status: response.statusCode }) + '\n');
    });
  }
  return emit.call(this, event, ...args);
};
