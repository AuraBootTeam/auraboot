import { readBackup, writeBackup, type Draft } from './draftBackup';

const lifetime = 7 * 86400000;
export const shelfKey = (scope: string) => scope + '.local.';
export type LocalCopy = { key: string; draft: Draft };

// Every mounted editor owns a separate slot, including windows opened from
// another tab whose sessionStorage was cloned by the browser.
export function copies(storage: Storage, scope: string, now = Date.now()) {
  const entries: LocalCopy[] = [];
  if (!scope) return entries;
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (!key?.startsWith(shelfKey(scope))) continue;
    const raw = storage.getItem(key);
    if (!raw) continue;
    try {
      const draft = readBackup(raw);
      if (now - draft.updated > lifetime) {
        storage.removeItem(key);
        continue;
      }
      entries.push({ key, draft });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => b.draft.updated - a.draft.updated);
}
export function backup(scope: string, writer: string, draft: Draft) {
  let tab, local;
  const snapshot = { ...draft, writer };
  try {
    tab = writeBackup(sessionStorage, scope, snapshot);
  } catch {
    /* Try persistent storage independently. */
  }
  try {
    local = writeBackup(localStorage, shelfKey(scope) + writer, snapshot);
  } catch {
    /* Tab storage may still be available. */
  }
  if (local && !tab) {
    // Avoid offering a stale session over a successfully persisted newer one.
    try {
      sessionStorage.removeItem(scope);
    } catch {
      /* Browser denied tab access. */
    }
  }
  return {
    state: tab ?? local ?? ('unavailable' as const),
    tab: !!tab,
    local: !!local,
    limited: local === 'limited',
  };
}
export function removeCopy(storage: Storage, scope: string, copy: LocalCopy) {
  if (!scope || !copy.key.startsWith(shelfKey(scope))) return false;
  const current = storage.getItem(copy.key);
  if (!current || readBackup(current).updated !== copy.draft.updated) return false;
  storage.removeItem(copy.key);
  return true;
}
