import type { RootLoaderData } from './root-data';

// Avoid thousands of per-key references in React Router's document stream.
// Only encode flat bundles when the separator is unambiguous.
type Bundle = [string, string] | [string, string, 1];
type Packed = Omit<RootLoaderData, 'i18n'> & { i18n: Bundle };
export type RootWireData = RootLoaderData | Packed;
const decoded = new WeakMap<RootWireData, RootLoaderData>();
const separator = '~';
const encoded = new WeakMap<RootLoaderData['i18n'], Bundle>();

// Front-code adjacent keys in insertion order. A printable ASCII character
// stores the shared UTF-16 prefix length (0..57). Never split a surrogate pair.
const base = 65;
function compactKeys(keys: string[]) {
  let previous = '';
  return keys.map(key => {
    let n = 0;
    while (n < 57 && n < key.length && key[n] === previous[n]) n++;
    if (n && /[\uD800-\uDBFF]/.test(key[n - 1])) n--;
    previous = key;
    return String.fromCharCode(base + n) + key.slice(n);
  }).join(separator);
}

export function packHomeData(data: RootLoaderData, compact = true): RootWireData {
  const cached = compact && encoded.get(data.i18n);
  if (cached) {
    const packed: Packed = { ...data, i18n: cached };
    decoded.set(packed, data);
    return packed;
  }
  const keys = Object.keys(data.i18n);
  if (keys.length < 256) return data;
  const values: string[] = [];
  for (const key of keys) {
    const value = data.i18n[key];
    if (typeof value !== 'string' || key.includes(separator) || value.includes(separator))
      return data;
    values.push(value);
  }
  const packed: Packed = {
    ...data,
    i18n: compact
      ? [compactKeys(keys), values.join(separator), 1]
      : [keys.join(separator), values.join(separator)],
  };
  if (compact && Object.isFrozen(data.i18n)) encoded.set(data.i18n, packed.i18n);
  decoded.set(packed, data);
  return packed;
}

// The server retains the original only for this document. The browser installs
// a verified copy before hydration, independent of later localStorage writes.
let restored: { hash: string; messages: RootLoaderData['i18n'] } | undefined;

export function installHomeMessages(hash: string, messages: RootLoaderData['i18n']) {
  restored = { hash, messages };
}

export function referenceHomeData(data: RootLoaderData, hash: string): RootLoaderData {
  const wire = { ...data, homeDictionary: hash, i18n: {} };
  decoded.set(wire, { ...data, homeDictionary: hash });
  return wire;
}

export function unpackHomeData(data: RootWireData): RootLoaderData {
  const cached = decoded.get(data);
  if (cached) return cached;
  if (data.homeDictionary) {
    if (restored?.hash !== data.homeDictionary) throw new Error('Missing verified home dictionary');
    const result = { ...data, i18n: restored.messages };
    decoded.set(data, result);
    return result;
  }
  if (!Array.isArray(data.i18n)) return data as RootLoaderData;
  const keys = data.i18n[0].split(separator);
  const values = data.i18n[1].split(separator);
  if (keys.length !== values.length) throw new Error('Invalid home translation bundle');
  // Also accept the original two-string tuple during a rolling upgrade.
  const messages: Record<string, string> = Object.create(null);
  let previous = '';
  for (let i = 0; i < keys.length; i++) {
    let key = keys[i];
    if (data.i18n.length === 3) {
      const n = key.charCodeAt(0) - base;
      if (!key || n < 0 || n > 57 || n > previous.length || data.i18n[2] !== 1)
        throw new Error('Invalid home translation prefix');
      key = previous.slice(0, n) + key.slice(1);
    }
    messages[key] = values[i];
    previous = key;
  }
  const result = { ...data, i18n: messages };
  decoded.set(data, result);
  return result;
}
