// Only public identifiers cross this boundary. Readers retain their own filters and credentials.
const listeners = new Set<(targets: ReadonlySet<string>) => void>();

export function subscribeRecordReplay(listener: (targets: ReadonlySet<string>) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyRecordReplay(targets: ReadonlySet<string>) {
  if (targets.size) for (const listener of listeners) listener(targets);
}
