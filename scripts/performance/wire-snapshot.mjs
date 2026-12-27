import { closeSync, openSync, readSync, statSync } from 'node:fs';

export function wireSnapshot(file) {
  const offset = statSync(file).size;
  const start = Date.now();
  return () => {
    const buffer = Buffer.alloc(statSync(file).size - offset);
    const fd = openSync(file, 'r');
    try {
      if (readSync(fd, buffer, 0, buffer.length, offset) !== buffer.length) throw new Error('Incomplete wire log');
    } finally { closeSync(fd); }
    const rows = buffer.toString().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(r => r.t >= start);
    const browser = rows.filter(r => r.client);
    if (!browser.length || rows.some(r => !Number.isSafeInteger(r.bytes) || r.bytes <= 0 || r.status >= 400))
      throw new Error('Missing or invalid HTTP measurements');
    const bytes = browser.reduce((sum, r) => sum + r.bytes, 0);
    return { bytes, responses: browser.length, loopbacks: rows.length - browser.length, wire: rows };
  };
}
