import { fstatSync, readSync } from 'node:fs';

export function wireSnapshot(fd) {
  const offset = fstatSync(fd).size;
  const start = Date.now();
  return () => {
    const length = fstatSync(fd).size - offset;
    if (length < 0 || length > 8 * 1024 * 1024) throw new Error('Invalid wire log window');
    const buffer = Buffer.alloc(length);
    if (readSync(fd, buffer, 0, length, offset) !== length) throw new Error('Incomplete wire log');
    const rows = buffer.toString().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(r => r.t >= start);
    const browser = rows.filter(r => r.client);
    if (!browser.length || rows.some(r => !Number.isSafeInteger(r.bytes) || r.bytes <= 0 || r.status >= 400))
      throw new Error('Missing or invalid HTTP measurements');
    const bytes = browser.reduce((sum, r) => sum + r.bytes, 0);
    return { bytes, responses: browser.length, loopbacks: rows.length - browser.length, wire: rows };
  };
}
