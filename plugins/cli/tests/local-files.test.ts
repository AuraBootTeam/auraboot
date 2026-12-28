import { expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRegularFile, writeReceipt } from '../src/utils/local-files.js';

it('keeps trace receipts private and exclusive and rejects linked reads', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aura-files-')));
  try {
    const file = join(dir, 'trace.json');
    const link = join(dir, 'link.json');
    writeReceipt(file, { status: 200 });
    expect(() => writeReceipt(file, { status: 500 })).toThrow();
    expect(JSON.parse(readRegularFile(file))).toEqual({ status: 200 });
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      symlinkSync(file, link);
      expect(() => readRegularFile(link)).toThrow();
      expect(() => writeReceipt(link, {})).toThrow();
    }
    expect(() => writeReceipt(join(dir, 'oversize'), { data: 'a'.repeat(1024) })).toThrow(/too large/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
