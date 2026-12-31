/** Both the form preview and the published action use record fields for identity. */
export function workflowInput(
  key: string,
  variables: Record<string, unknown> | undefined,
  record: Record<string, unknown>,
) {
  const keyField = key?.trim().replace(/^\{\{\s*form\.values\.([\w-]+)\s*\}\}$/, '$1');
  const raw = keyField && Object.hasOwn(record, keyField) ? record[keyField] : undefined;
  if ((typeof raw !== 'string' && typeof raw !== 'number') || !String(raw).trim()) {
    throw new Error(`action.type=workflow: record missing or blank businessKeyField "${keyField}"`);
  }

  function resolve(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === 'object') return map(value);
    if (typeof value !== 'string') return value;
    const field = value.match(/^\{\{\s*form\.values\.([\w-]+)\s*\}\}$/);
    if (!field && !value.startsWith('$')) return value;
    if (value.includes('[')) throw new Error(`action.type=workflow: JSONPath bracket syntax not supported: "${value}"`);
    const path = field?.[1] ?? value.replace(/^\$\.?/, '');
    let current: unknown = record;
    for (const part of path.split('.')) {
      if (!part || !current || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
      current = (current as Record<string, unknown>)[part];
    }
    return current;
  }

  function map(input: object): Record<string, unknown> {
    return Object.fromEntries(Object.entries(input)
      .filter(([name]) => name !== '__auditContext')
      .map(([name, value]) => [name, resolve(value)])
      .filter(([, value]) => value !== undefined));
  }
  const mapped = map(variables ?? {});
  return { businessKey: String(raw), variables: Object.keys(mapped).length ? mapped : undefined };
}
