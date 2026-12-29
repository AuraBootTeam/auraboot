import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The source checkout owns the live files. npm packs a snapshot beside dist.
export const schemaDir = [resolve(import.meta.dirname, '../../../schemas'), resolve(import.meta.dirname, '../../schemas')]
  .find(dir => existsSync(join(dir, 'plugin-manifest.schema.json')));

function read(file: string) {
  if (!schemaDir) throw new Error('Missing schema bundle. Reinstall the CLI or run npm run build.');
  return JSON.parse(readFileSync(join(schemaDir, file), 'utf8'));
}

export const extendedResources = [
  ['agentDefinition', 'agentDefinitions', 'agentDefinitions'],
  ['agentTemplate', 'agentTemplates', 'agentTemplates'],
  ['automation', 'automations', 'automations'],
  ['capability', 'capabilities', 'capabilities'],
  ['conditionFragment', 'conditionFragments', 'conditionFragments'],
  ['dashboard', 'dashboards', 'dashboards'],
  ['decisionDefinition', 'decisionDefinitions', 'decisionDefinitions'],
  ['eventPolicy', 'eventPolicies', 'eventPolicies'],
  ['fieldMask', 'fieldMasks', 'fieldMasks'],
  ['notificationTemplate', 'notificationTemplates', 'notificationTemplates'],
  ['pageContribution', 'pageContributions', 'pageContributions'],
  ['savedView', 'saved-views', 'savedViews'],
  ['rule', 'rules', 'rules'],
  ['slaConfig', 'sla', 'slaConfigs'],
] as const;
export const definitionName = (name:string) => name.endsWith('Definition') ? name :
  name + (name.startsWith('public') ? 'Contract' : 'Definition');
const resources = new Map(Object.entries({
  process: 'processes', namedQuery: 'named-queries', publicResource: 'publicResources', publicQuery: 'publicQueries',
  model: 'models', field: 'fields', command: 'commands', page: 'pages', binding: 'bindings',
  bindingRule: 'bindingRules', permission: 'permissions', role: 'roles', menu: 'menus', dict: 'dicts',
}));
for (const [name,file] of extendedResources) resources.set(name,file);
const draft = 'http://json-schema.org/draft-07/schema#';
const base = 'https://auraboot.io/schemas/';
const examples: Record<string, object> = {
  model: { code: 'tickets_sample', modelType: 'entity' },
  field: { code: 'tickets_sample_name', dataType: 'text' },
  binding: { modelCode: 'tickets_sample', fieldCode: 'tickets_sample_name' },
  command: { code: 'tickets:create_sample', modelCode: 'tickets_sample', type: 'create', inputFields: ['tickets_sample_name'] },
  page: { pageKey: 'tickets_sample_list', modelCode: 'tickets_sample', schemaVersion: 4, kind: 'list',
    layout: { type: 'stack' }, blocks: [{ id: 'orders', blockType: 'table' }] },
};

// Include the transitive references only, preserving cycles via local pointers.
function standalone(root: any, defs: Record<string, unknown>, key: string) {
  const selected: Record<string, unknown> = {};
  function visit(node: any) {
    if (!node || typeof node !== 'object') return;
    if (typeof node.$ref === 'string') {
      const ref = node.$ref.split('/');
      const id = ref[2];
      if (ref[0] !== '#' || ref[1] !== key || !Object.hasOwn(defs, id)) throw new Error('Unresolved reference ' + node.$ref);
      if (!Object.hasOwn(selected, id)) {
        selected[id] = defs[id];
        visit(defs[id]);
      }
    }
    Object.values(node).forEach(visit);
  }
  visit(root);
  return { ...root, [key]: selected };
}

export function catalog() {
  const registry = read('dsl-registry.json');
  const actions = read('dsl-action-catalog.json');
  const components = read('component-props.json');
  const surface = actions.surfaces['workbench-action-bar'];
  const blocks = registry.enums.BlockType as Array<{code:string; label:string}>;
  const version = { registry: registry.version, actions: actions.version, components: components.version };
  const names = ['plugin', ...resources.keys(), 'i18n', ...blocks.map(b => 'block.' + b.code),
    ...surface.verbs.map((v: string) => 'action.' + v),
    ...Object.keys(registry.enums).map(k => 'enum.' + k),
    ...Object.keys(components.components).map(k => 'component.' + k),
    ...Object.keys(actions.surfaces).map(k => 'surface.' + k)];
  function get(input: string): { name: string; version: typeof version; source: string; schema?: any; capability?: unknown } {
    const name = extendedResources.find(([, , key]) => key === input)?.[0] ??
      (input === 'page-contributions' ? 'pageContribution' : input === 'notification-templates' ? 'notificationTemplate' : undefined) ??
      [...resources].find(([, plural]) => plural === input)?.[0] ?? input;
    if (!names.includes(name)) throw new Error('Unknown contract ' + input + '. Run aura schema list.');
    const meta = { name, version, source: 'bundled' };
    if (name.startsWith('surface.')) return { ...meta, capability: actions.surfaces[name.slice(8)] };
    if (name.startsWith('component.')) return { ...meta, capability: components.components[name.slice(10)] };
    const header = { $schema: draft, $id: base + name + '.json', title: name };
    if (name.startsWith('enum.')) {
      const values = registry.enums[name.slice(5)];
      return { ...meta, schema: { ...header, type: 'string', enum: values.map((v: any) => v.code) }, capability: values };
    }
    if (name.startsWith('action.')) {
      const verb = name.slice(7);
      const command = verb === 'command.execute';
      const properties = Object.fromEntries(surface.recognizedArgKeys.map((k: string) =>
        [k, ['command', 'commandCode'].includes(k) ? { type: 'string', minLength: 1 } : {}]));
      const args = verb === 'state.set' ? { type: 'object' } : { type: 'object', properties, additionalProperties: false,
        ...(command && { anyOf: [{ required: ['command'] }, { required: ['commandCode'] }] }) };
      return { ...meta, schema: { ...header, type: 'object', description: surface.usedBy,
        required: command ? ['action', 'args'] : ['action'], properties: { action: { const: verb }, args },
        ...(command && { examples: [surface.example] }) }, capability: { dispatcher: surface.dispatcher, notes: surface.notes } };
    }
    if (name.startsWith('block.')) {
      const code = name.slice(6);
      const block = blocks.find(b => b.code === code)!;
      const defs = read('dsl-schema.generated.json').definitions;
      const generic = defs.BlockConfig;
      // The generated renderer type is narrower than the extensible v4 page format.
      const properties = { ...generic.properties, blockType: { const: code } };
      if (code === 'workbench-action-bar') {
        const oneOf = surface.verbs.map((verb: string) => {
          const { properties, required } = get('action.' + verb).schema;
          return { type: 'object', properties, required };
        });
        properties.actions = { type: 'array', items: { type: 'object', properties: { onClick: { oneOf } } } };
      }
      return { ...meta, schema: standalone({ ...header, description: block.label, type: 'object',
        required: generic.required, properties }, defs, 'definitions'), capability: block };
    }
    if (name === 'i18n') return { ...meta, schema: read('i18n.schema.json') };
    const manifest = read('plugin-manifest.schema.json');
    if (name === 'plugin') return { ...meta, schema: manifest };
    const def = manifest.$defs[definitionName(name)];
    if (!def) throw new Error('Missing manifest definition for ' + name);
    return { ...meta, schema: standalone({ ...header, ...def,
      ...(Object.hasOwn(examples, name) && { examples: [examples[name]] }) }, manifest.$defs, '$defs') };
  }
  return { names, version, get };
}

export function exportSchemas(dir: string) {
  const { get, version } = catalog();
  mkdirSync(dir, { recursive: true });
  const associations = [];
  for (const [name, file] of [['plugin', 'plugin'], ...resources, ['i18n', 'i18n']]) {
    const schema = get(name).schema;
    const filename = file + '.schema.json';
    let document = schema;
    if (resources.has(name)) {
      const { $defs, $id, $schema, ...items } = schema;
      document = { $schema, $id: base + filename, $defs, type: 'array', items };
    }
    writeFileSync(join(dir, filename), JSON.stringify(document, null, 2) + '\n', { flag: 'wx' });
    const paths = [file === 'plugin' ? '/plugin.json' : '/config/' + file + '.json'];
    const extended = extendedResources.find(([key])=>key===name);
    if (extended && extended[2]!==file) paths.push('/config/'+extended[2]+'.json');
    if (name==='notificationTemplate') paths.push('/config/notification-templates.json');
    if (name==='pageContribution') paths.push('/config/page-contributions.json');
    associations.push({ fileMatch: paths, url: './schemas/' + filename });
  }
  return { version, associations };
}

export function installEditorSchemas(root: string) {
  const { associations } = exportSchemas(join(root, 'schemas'));
  mkdirSync(join(root, '.vscode'), { recursive: true });
  writeFileSync(join(root, '.vscode/settings.json'), JSON.stringify({ 'json.schemas': associations }, null, 2) + '\n', { flag: 'wx' });
}
