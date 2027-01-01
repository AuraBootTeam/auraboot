import { isDeepStrictEqual } from 'node:util';

export const deliveryTypes: Record<string, string> = {
  models: 'model',
  requires: 'requires',
  provides: 'provides',
  i18nResources: 'i18n',
  fields: 'field',
  modelFieldBindings: 'model_field_binding',
  commands: 'command',
  pages: 'page',
  roles: 'role',
  menus: 'menu',
  permissions: 'permission',
  dicts: 'dict',
  bindingRules: 'binding_rule',
  rules: 'rule',
  slaConfigs: 'sla_config',
  dashboards: 'dashboard',
  namedQueries: 'named_query',
};
export function capabilityId(item: any) {
  if (!item || typeof item.type !== 'string' || !item.type.trim() ||
      typeof item.code !== 'string' || !item.code.trim())
    throw new Error('Invalid capability identity');
  return JSON.stringify([item.type, item.code]);
}

export function bindingRuleId(item: any) {
  return [
    'commandCode',
    'ruleType',
    'sequence',
    'targetModel',
    'targetField',
    'sourceField',
    'handlerClass',
    'eventType',
  ]
    .map(
      (k) =>
        String(item[k] ?? '')
          .trim()
          .replaceAll(':', '_') || '-',
    )
    .join(':');
}
const groups = {
  ...deliveryTypes,
  processes: 'process',
  integrations: 'integration',
  publicResources: 'public_resource',
  publicQueries: 'public_query',
  automations: 'automation',
  savedViews: 'saved_view',
  notificationTemplates: 'notification_template',
  pageContributions: 'page_contribution',
};
const references = new Map(
  Object.entries({
    field: 'field',
    fields: 'field',
    inputFields: 'field',
    fieldCode: 'field',
    stateField: 'field',
    titleField: 'field',
    targetField: 'field',
    valueField: 'field',
    sourceField: 'field',
    parentField: 'field',
    childField: 'field',
    parentFk: 'field',
    foreignKey: 'field',
    modelCode: 'model',
    targetModel: 'model',
    childModel: 'model',
    refModelCode: 'model',
    commandCode: 'command',
    commandCodes: 'command',
    command: 'command',
    permissions: 'permission',
    permissionCode: 'permission',
    roleCode: 'role',
    pageKey: 'page',
    queryCode: 'named_query',
    processKey: 'process',
    dictCode: 'dict',
    ruleCode: 'rule',
    slaKey: 'sla_config',
  }),
);
type Change = { type: string; key: string; action: string };
function nodes(manifest: any) {
  const result = new Map<string, { item: any; path: string }>();
  for (const [group, type] of Object.entries(groups)) {
    const integration = group === 'integrations';
    const rows = integration ? manifest.metadata?.integrations : manifest[group];
    if (!Array.isArray(rows)) continue;
    rows.forEach((item, i) => {
      const key = type === 'requires' || type === 'provides' ? capabilityId(item) :
        type === 'binding_rule'
          ? bindingRuleId(item)
          : type === 'model_field_binding'
            ? item.modelCode + '/' + item.fieldCode
            : integration
              ? item.id
              : (item.code ??
                item.key ??
                item.pageKey ??
                item.processKey ??
                item.slaKey ??
                item.ruleCode ??
                item.queryCode ??
                item.resourceKey ??
                item.templateCode);
      if (!key && ['field', 'command', 'permission'].includes(type))
        throw Error('Missing ' + type + ' identity');
      const id = type + ':' + (key ?? '@' + i);
      if (result.has(id)) throw Error('Ambiguous ' + id);
      result.set(id, { item, path: (integration ? '/metadata' : '') + '/' + group + '/' + i });
    });
  }
  return result;
}
export function impacts(before: any, after: any, changes?: Change[]) {
  const old = nodes(before),
    next = nodes(after);
  type Edge = { from: string; to: string; path: string; source: string };
  const edges = new Map<string, Edge[]>();
  for (const [source, set] of [
    ['after', next],
    ['before', old],
  ] as const) {
    for (const [to, row] of set) {
      function link(type: string, key: string, path: string) {
        const from = type + ':' + key;
        if (from === to || (!old.has(from) && !next.has(from))) return;
        const list = edges.get(from) ?? [];
        list.push({ from, to, path, source });
        edges.set(from, list);
      }
      function walk(value: any, path: string, key = '', parent: any = {}) {
        if (Array.isArray(value)) {
          value.forEach((v, i) => walk(v, path + '/' + i, key, parent));
          return;
        }
        if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) {
            const p = path + '/' + k.replaceAll('~', '~0').replaceAll('/', '~1');
            if (['computedFields', 'autoSetFields', 'fields'].includes(key)) link('field', k, p);
            walk(v, p, key === 'computedFields' ? 'expression' : k, value);
          }
          return;
        }
        if (typeof value !== 'string') return;
        if (key === 'designerJson') {
          walk(JSON.parse(value), path);
          return;
        }
        if (key === 'assigneeValue' && parent.assigneeType === 'role') link('role', value, path);
        if (key === 'deadlineValue' && parent.deadlineMode === 'RULE') link('rule', value, path);
        if (key === 'targetKey' && to.startsWith('sla_config:')) link('command', value, path);
        if (['guard', 'condition', 'expression', 'visibleWhen', 'disabledWhen'].includes(key)) {
          const cleaned = value
            .replace(/#payload\[['"](\w+)['"]\]/g, '$1')
            .replace(/'(?:''|[^'])*'|"(?:""|[^"])*"/g, '');
          for (const m of cleaned.matchAll(/\b[A-Za-z_]\w*/g)) link('field', m[0], path);
        }
        const type = references.get(key);
        if (type) link(type, value, path);
      }
      walk(row.item, row.path);
    }
  }
  const roots = changes
    ? changes.filter((c) => c.action !== 'create').map((c) => ({ ...c, id: c.type + ':' + c.key }))
    : [...old.keys()]
        .filter(
          (id) =>
            /^(field|command|permission):/.test(id) &&
            !isDeepStrictEqual(old.get(id)?.item, next.get(id)?.item),
        )
        .map((id) => ({ id, action: next.has(id) ? 'update' : 'delete' }));
  return roots.map(({ id, action }) => {
    const seen = new Set([id]);
    const queue: { target: string; via: Edge[] }[] = [{ target: id, via: [] }];
    for (const { target, via } of queue)
      for (const edge of edges.get(target) ?? []) {
        if (seen.has(edge.to)) continue;
        seen.add(edge.to);
        queue.push({ target: edge.to, via: [...via, edge] });
      }
    return { id, action, affected: queue.slice(1) };
  });
}
