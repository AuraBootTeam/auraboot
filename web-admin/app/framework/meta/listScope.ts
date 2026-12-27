// Read the last successful list request, never unsent edits or a previous tab's selections.
type Scope = { filters: unknown; keyword: string; selected: string[]; excluded: string[] };
const readers = new Set<(model: string) => Scope | null | undefined>();

export function registerListScope(reader: Parameters<typeof readers.add>[0]) {
  readers.add(reader);
  return () => {
    readers.delete(reader);
  };
}

export function currentListScope(model?: string) {
  if (!model) return undefined;
  const active = Array.from(readers, (read) => read(model)).filter((scope) => scope !== undefined);
  return active.length === 1 && active[0] ? active[0] : { unavailable: true };
}
