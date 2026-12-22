import { GridError } from './coordinates';

// Load only the workbook parts we understand, with limits on compressed and expanded input.
export async function openPackage(file: File) {
  if (file.size > 8 * 1024 * 1024) throw new GridError('LIMIT');
  const data = await file.arrayBuffer(),
    v = new DataView(data);
  const short = (at: number) => v.getUint16(at, true),
    long = (at: number) => v.getUint32(at, true);
  let at = file.size - 22;
  while (at >= 0 && at >= file.size - 65557 && long(at) !== 0x06054b50) at--;
  if (at < 0 || long(at) !== 0x06054b50) throw new GridError('PACKAGE');
  const count = short(at + 10);
  if (count > 1024) throw new GridError('LIMIT');
  at = long(at + 16);
  const parts = new Map<
    string,
    { offset: number; size: number; expanded: number; method: number }
  >();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (long(at) !== 0x02014b50 || short(at + 8) & 1) throw new GridError('PACKAGE');
    const size = long(at + 20),
      expanded = long(at + 24),
      method = short(at + 10),
      n = short(at + 28);
    const name = decoder.decode(data.slice(at + 46, at + 46 + n));
    if (parts.has(name) || /vbaProject[.]bin|externalLinks\//i.test(name))
      throw new GridError('PACKAGE');
    const local = long(at + 42);
    if (long(local) !== 0x04034b50) throw new GridError('PACKAGE');
    const offset = local + 30 + short(local + 26) + short(local + 28);
    if (offset + size > file.size || (total += expanded) > 32 * 1024 * 1024)
      throw new GridError('LIMIT');
    parts.set(name, { offset, size, expanded, method });
    at += 46 + n + short(at + 30) + short(at + 32);
  }
  return async (path: string, optional = false) => {
    const entry = parts.get(path);
    let xml = '<empty/>';
    if (entry) {
      const { offset, size, expanded, method } = entry;
      if (method !== 0 && method !== 8) throw new GridError('PACKAGE');
      const bytes = new Uint8Array(expanded);
      const stream = new Blob([data.slice(offset, offset + size)]).stream();
      const reader = (
        method === 8 ? stream.pipeThrough(new DecompressionStream('deflate-raw')) : stream
      ).getReader();
      let pos = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (pos + value.length > expanded) {
          await reader.cancel();
          throw new GridError('LIMIT');
        }
        bytes.set(value, pos);
        pos += value.length;
      }
      if (pos !== expanded) throw new GridError('PACKAGE');
      xml = decoder.decode(bytes);
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new GridError('PACKAGE');
    } else if (!optional) throw new GridError('PACKAGE');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw new GridError('PACKAGE');
    return doc;
  };
}
