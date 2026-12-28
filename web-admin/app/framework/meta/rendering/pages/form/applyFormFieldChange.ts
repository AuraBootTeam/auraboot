import { getFieldDependencies } from '~/framework/meta/rendering/fieldDependencies';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';

// Schema blocks are immutable for a schema revision. Do not retain a runtime
// or any record values after its schema is released.
const dependencyIndexes = new WeakMap<object, Map<string, string[]>>();

function dependents(runtime: SchemaRuntime) {
  const blocks = runtime.getSchema().blocks;
  if (!blocks) return;
  const existing = dependencyIndexes.get(blocks);
  if (existing) return existing;
  const index = new Map<string, string[]>();
  for (const block of blocks) {
    for (const field of block.fields || []) {
      for (const path of getFieldDependencies(field)) {
        const key = path.replace(/^form\./, '');
        const children = index.get(key) ?? [];
        children.push(field.field);
        index.set(key, children);
      }
    }
  }
  dependencyIndexes.set(blocks, index);
  return index;
}

/** Keep controlled form state and declared linkage values in the same transaction. */
export function applyFormFieldChange(
  runtime: SchemaRuntime | null,
  fieldCode: string,
  value: unknown,
): Record<string, unknown> {
  if (!runtime) return { [fieldCode]: value };
  const manager = runtime.getStateManager();
  const scopeId = runtime.getScopeId();
  const before = { ...(manager.getContext(scopeId).form || {}) };
  manager.updateField(scopeId, fieldCode, value);
  // A declared parent scopes a choice even when no explicit linkage rule exists.
  // Reset dependent values in form state, not only their visible option labels.
  if (!Object.is(before[fieldCode], value)) {
    const index = dependents(runtime);
    const changed = new Set([fieldCode]);
    for (const parent of changed) {
      for (const child of index?.get(parent) ?? []) {
        if (changed.has(child)) continue;
        changed.add(child);
        manager.updateField(scopeId, child, Array.isArray(before[child]) ? [] : null);
      }
    }
  }
  runtime.triggerFieldLinkage(fieldCode, 'change');
  const after = manager.getContext(scopeId).form || {};
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, next]) => key !== 'pid' && (key === fieldCode || !Object.is(before[key], next)),
    ),
  );
}
