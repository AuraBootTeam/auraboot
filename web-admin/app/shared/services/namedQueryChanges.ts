// Only query codes cross the boundary. Each mounted page re-reads using its own
// authenticated context and existing filters.
const subscribers = new Set<(codes: ReadonlySet<string>) => void>();

export function notifyNamedQueryChanges(codes: string[]) {
  const changes = new Set(codes);
  for (const notify of subscribers) notify(changes);
}

export function subscribeNamedQueryChanges(notify: (codes: ReadonlySet<string>) => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}
