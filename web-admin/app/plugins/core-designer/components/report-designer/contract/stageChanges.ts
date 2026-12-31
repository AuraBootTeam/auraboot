import type { Stage } from './preparation';

type Schema = Pick<Stage, 'fields' | 'grain'>;
export function stageChanges(before: Schema, after: Schema) {
  const byId = new Map(before.fields.map((f) => [f.id, f]));
  const remaining = new Set(after.fields.map((f) => f.id));
  const removed = before.fields.filter((f) => !remaining.has(f.id)).map((f) => f.label);
  const added: string[] = [],
    changed: string[] = [];
  for (const f of after.fields) {
    const old = byId.get(f.id);
    if (!old) added.push(f.label);
    else if (old.type !== f.type || old.label !== f.label || old.nullable !== f.nullable)
      changed.push(f.label);
  }
  const grainChanged =
    before.grain.length !== after.grain.length ||
    before.grain.some((id) => !after.grain.includes(id));
  return { removed, added, changed, grainChanged };
}
