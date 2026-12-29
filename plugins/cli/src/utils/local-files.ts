import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function readRegularFile(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile() || realpathSync(path) !== path) throw new Error('Expected regular file: ' + path);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function writeReceipt(path: string, record: object) {
  const bytes = Buffer.from(JSON.stringify(record));
  if (bytes.length > 1024) throw new Error('Trace receipt too large');
  if (realpathSync(dirname(path)) !== dirname(path)) throw new Error('Unexpected trace directory');
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}
