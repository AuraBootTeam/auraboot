import { deliveryTypes } from '../plugins/cli/dist/commands/impact.js';
// Compare each surface independently. Presence is evidence of declaration,
// never proof that a runtime accepts every value of a property.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from './sync-dsl-action-catalog.mjs';
import { loadPlugin } from '../plugins/cli/dist/utils/plugin-loader.js';
import { buildExtendedManifest } from '../plugins/cli/dist/commands/publish.js';
import { catalog, extendedResources } from '../plugins/cli/dist/dsl/contracts.js';
import { queryDslSchemaTool } from '../plugins/cli/dist/mcp/tools/read/queryDslSchema.js';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const json = path => JSON.parse(read(path));
const digest = text => createHash('sha256').update(text).digest('hex');
const sorted = values => [...new Set(values)].sort();
const keys = obj => Object.keys(obj ?? {}).sort();
const matches = (text, pattern) => sorted([...text.matchAll(pattern)].map(m => m[1]));
const java = 'platform/src/main/java/com/auraboot/framework';
const dto = java + '/plugin/dto/imports';
const web = 'web-admin/app';
const schemas = 'plugins/schemas';
const baseline = 'scripts/dsl-coverage-baseline.json';
const schema = json(schemas + '/plugin-manifest.schema.json');
const registry = json(schemas + '/dsl-registry.json');
const generated = json(schemas + '/dsl-schema.generated.json');
const components = json(schemas + '/component-props.json').components;
const sources = {};
function source(file) {
  const value = read(file);
  sources[file] = digest(value.replaceAll('\r\n', '\n'));
  return value;
}
function files(path, suffix) {
  return readdirSync(resolve(root, path), { withFileTypes: true }).flatMap(entry => {
    const child = path + '/' + entry.name;
    return entry.isDirectory() ? files(child, suffix) : entry.isFile() && child.endsWith(suffix) ? [child] : [];
  }).sort();
}
function compare(left, right) {
  return { both: left.filter(k => right.includes(k)), leftOnly: left.filter(k => !right.includes(k)),
    rightOnly: right.filter(k => !left.includes(k)) };
}
function javaFields(text) {
  const stripped = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const fields = [];
  for (const [, annotations, key] of stripped.matchAll(/^((?:    @[^\n]*\n)*)    private (?!static )[^;\n=()]+? (\w+)\s*(?:=|;)/gm)) {
    if (annotations.includes('@JsonIgnore')) continue;
    fields.push(annotations.match(/@JsonProperty\("([^"]+)"/)?.[1] ?? key);
  }
  return sorted(fields);
}
function add(map, key, location) {
  if (typeof key !== 'string' || !key) return;
  if (!Object.hasOwn(map, key)) map[key] = [];
  if (!map[key].includes(location)) map[key].push(location);
}
function usage() {
  const resources = Object.create(null), blocks = Object.create(null), widgets = Object.create(null);
  const fields = Object.create(null), actions = Object.create(null), plugins = [], unparsed = [];
  function walk(node, file) {
    if (!node || typeof node !== 'object') return;
    add(blocks, node.blockType, file);
    add(widgets, node.componentType ?? node.widget, file);
    add(actions, node.action?.type ?? node.action, file);
    Object.values(node).forEach(child => walk(child, file));
  }
  const emittedKeys = Object.create(null), missing = [];
  const dirs = readdirSync(resolve(root, 'plugins')).sort().map(name => 'plugins/' + name);
  for (const dir of [...dirs, 'examples/procurement']) {
    const name = dir.replace(/^plugins\//, '');
    if (!existsSync(resolve(root, dir, 'plugin.json'))) continue;
    plugins.push(name);
    const manifest = json(dir + '/plugin.json');
    const paths = new Map();
    if (existsSync(resolve(root, dir, 'config'))) for (const file of files(dir + '/config', '.json')) {
      paths.set(file, file.slice((dir + '/config/').length).split('/')[0].replace(/\.json$/, ''));
    }
    for (const [key, path] of Object.entries(manifest.resourceDirs ?? {})) {
      const location = resolve(root,dir,path);
      const rel = relative(root,location);
      assert.ok(rel.startsWith(dir + '/'));
      if (!existsSync(location)) { missing.push(rel); continue; }
      for (const file of rel.endsWith('.json') ? [rel] : files(rel,'.json')) paths.set(file,key);
    }
    const expanded = buildExtendedManifest(loadPlugin(resolve(root,dir)));
    for (const [key,rows] of Object.entries(expanded)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows) if (row && typeof row === 'object') {
        for (const prop of keys(row)) add(emittedKeys,key + '.' + prop,dir);
      }
    }
    for (const [file,resource] of paths) {
      add(resources, resource, file);
      let content;
      try { content = json(file); } catch { unparsed.push(file); continue; }
      for (const item of Array.isArray(content) ? content : [content]) {
        if (item && typeof item === 'object') for (const key of keys(item)) add(fields, resource + '.' + key, file);
      }
      if (resource === 'pages') walk(content, file);
    }
  }
  assert.ok(plugins.includes('golden-path') && keys(blocks).length > 0);
  return { plugins, missing, emittedKeys, resources, fields, blocks, widgets, actions, unparsed };
}

export async function inspect() {
  const contracts = catalog();
  const mcp = queryDslSchemaTool();
  const query = async args => JSON.parse((await mcp.handler(args)).content[0].text);
  assert.deepEqual((await query({})).names, contracts.names);
  for (const name of contracts.names) {
    assert.deepEqual(await query({ name }), JSON.parse(JSON.stringify(contracts.get(name))), name);
  }
  const backend = source(java + '/meta/constant/DslRegistry.java');
  const definitions = {};
  for (const [, name, body] of backend.matchAll(/enum\s+(\w+)\s+implements\s+DslEnum\s*\{([\s\S]*?)\n    \}/g)) {
    definitions[name] = matches(body, /^\s*[A-Z][A-Z_0-9]*\s*\(\s*"([^"]+)"/gm);
  }
  assert.ok(definitions.BlockType?.includes('table') && definitions.DataType?.includes('text'));
  const enums = {};
  for (const name of sorted([...keys(definitions), ...keys(registry.enums)])) {
    enums[name] = compare(definitions[name] ?? [], sorted((registry.enums[name] ?? []).map(entry => entry.code)));
  }
  for (const [name, delta] of Object.entries(enums)) {
    if (delta.leftOnly.length || delta.rightOnly.length) throw new Error('Registry drift ' + name + ': ' + JSON.stringify(delta));
  }
  const blocks = matches(source(web + '/ui/schema-renderer/BlockRegistry.ts'), /BlockRegistry\.register\(\s*['"]([^'"]+)/g);
  const widgets = matches(source(web + '/framework/meta/registry/components/ComponentRuntimeManifest.ts'),
    /^\s*['"]?([\w-]+)['"]?:\s*runtime\(/gm);
  assert.ok(blocks.includes('table') && widgets.includes('input'));
  const actions = buildCatalog();
  assert.deepEqual(actions, json(schemas + '/dsl-action-catalog.json'));
  const usageMap = usage();
  const resources = {};
  const importer = source('plugins/cli/src/commands/publish.ts');
  const emitted = matches(importer, /^    (\w+): plugin\.resourceFiles\.get\(/gm);
  for (const [,file,key] of extendedResources) {
    const item = {code:'audit',ruleContent:'audit'};
    const manifest = buildExtendedManifest({dir:root,manifest:{},resourceFiles:new Map([[file,[item]]])});
    assert.deepEqual(manifest[key],[item],'Missing import mapping for '+key);
    emitted.push(key);
  }
  const model = source(dto + '/PluginManifestExtended.java');
  const mappings = Object.fromEntries([...model.matchAll(/^    private List<([\w.]+)> (\w+);/gm)]
    .filter(m => m[2] !== 'semanticResources').map(m => [m[2], m[1]]));
  // Include resource DTOs inherited from the installed manifest, without
  // treating capability declarations or dependency metadata as imported rows.
  const baseManifest = source(java + '/plugin/dto/PluginManifest.java');
  for (const [, type, key] of baseManifest.matchAll(/^    private List<([\w.]+DTO)> (\w+);/gm)) {
    assert.ok(!Object.hasOwn(mappings, key), 'Shadowed plugin resource ' + key);
    mappings[key] = type;
  }
  const aliases = { pageContributions: 'page-contributions', modelFieldBindings: 'bindings', i18nResources: 'i18n', namedQueries: 'named-queries', savedViews: 'saved-views' };
  const dtoFiles = Object.fromEntries(files(dto, '.java').map(path => [path.split('/').at(-1).slice(0, -5), path]));
  for (const resource of sorted([...keys(mappings), ...emitted, ...keys(schema.properties).filter(key => schema.properties[key].items?.$ref)])) {
    const fileKey = aliases[resource] ?? resource;
    const javaType = mappings[resource];
    const file = dtoFiles[javaType] ?? (javaType?.startsWith('com.') ? 'platform/src/main/java/' + javaType.replaceAll('.', '/') + '.java' : null);
    const ref = schema.properties[resource]?.items?.$ref?.split('/').at(-1);
    const fields = keys(schema.$defs[ref]?.properties);
    const used = keys(usageMap.fields).filter(k => k.startsWith(fileKey + '.') || k.startsWith(resource + '.')).map(k => k.slice(k.indexOf('.') + 1));
    const dtoKeys = file && existsSync(resolve(root, file)) ? javaFields(source(file)) : [];
    let contract = null;
    try { contract = contracts.get(fileKey).name; } catch { /* Explicit coverage gap. */ }
    resources[resource] = { file, ref: ref ?? null, contract, emitted: emitted.includes(resource),
      emittedVsSchema: compare(keys(usageMap.emittedKeys).filter(k => k.startsWith(resource + '.')).map(k => k.slice(resource.length+1)), fields),
      dtoVsSchema: compare(dtoKeys, fields), usedVsSchema: compare(used, fields) };
  }
  assert.ok(resources.models.dtoVsSchema.both.includes('code') && resources.commands.emitted);
  assert.ok(resources.i18nResources.file?.endsWith('/I18nDefinitionDTO.java'));
  assert.equal(keys(resources).length >= 29, true);
  for (const [name,resource] of Object.entries(resources)) {
    assert.ok(resource.contract,'Missing standalone contract for ' + name);
  }
  const validators = {};
  for (const path of files(java + '/plugin/validation', '.java').concat(java + '/plugin/service/impl/PluginManifestValidator.java')) {
    const body = source(path);
    validators[path] = { methods: matches(body, /\b((?:validate|check|require)[A-Z]\w*)\s*\(/g),
      codes: matches(body, /"([A-Z]+[-_][A-Z0-9_-]+)"/g) };
  }
  for (const path of files(schemas, '.json')) source(path);
  const renderers = {};
  for (const path of files(web + '/framework/meta/rendering/blocks', 'Renderer.tsx')) {
    const body = source(path);
    renderers[path] = matches(body, /\bblock\??\.(\w+)/g);
  }
  const blockProps = keys(generated.definitions.BlockConfig.properties);
  const lifecycle = {};
  const impl = java + '/plugin/service/impl/';
  const importerSource = source(impl + 'PluginImportServiceImpl.java');
  for (const name of ['PluginResourceServiceImpl','PluginAccessResourceImporter','PluginCommandRuleImporter',
    'PluginDefinitionResourceImporter','PluginCommunicationResourceImporter','PluginSavedViewImporter','PluginRuleSeedImporter',
    'PluginPackageReplacements']) source(impl + name + '.java');
  for (const name of ['dto/PluginPolicies','service/PluginPolicyRuntime','mapper/PluginRecordMapper']) source(java+'/plugin/'+name+'.java');
  source('plugins/cli/src/commands/impact.ts');
  source('plugins/cli/src/commands/delivery.ts');
  for (const row of read('plugins/cli/LIFECYCLE.md').split('\n').filter(line => /^\| [a-z]/.test(line))) {
    const cells = row.split('|').slice(1,-1).map(c=>c.trim());
    assert.ok(cells.length===7 && cells.every(Boolean),row);
    const [key,create,update,exportMode,compare,uninstall,anchor]=cells;
    assert.ok(!lifecycle[key],key);
    assert.equal(compare,deliveryTypes[key] ?? 'blocked',key);
    if(anchor==='absent') assert.ok(key==='processes' && !/importProcesses\(|getProcesses\(/.test(importerSource));
    else assert.ok(importerSource.includes(anchor+'('),anchor);
    lifecycle[key]={create,update,exportMode,compare,uninstall,anchor};
  }
  assert.deepEqual(keys(lifecycle),keys(resources));
  const table = {
    lifecycle,
    enums, resources, validators, renderers,
    blocks: compare(blocks, sorted(registry.enums.BlockType.map(e => e.code))),
    blockProps: compare(sorted(Object.values(renderers).flat()), blockProps),
    widgets: compare(widgets, keys(components)),
    actions: actions.surfaces, usedBlocks: compare(keys(usageMap.blocks), blocks),
    usedWidgets: compare(keys(usageMap.widgets), widgets),
    usedActions: compare(keys(usageMap.actions), sorted(Object.values(actions.surfaces).flatMap(s => s.verbs ?? s.confirmedTypes))),
    contracts: contracts.names, plugins: usageMap.plugins, missing: usageMap.missing, unparsed: usageMap.unparsed,
    unclassifiedResources: keys(usageMap.resources).filter(key => !keys(resources).some(r => r === key || aliases[r] === key)),
    sources,
  };
  return { table, usage: usageMap };
}

export function signature(table) {
  const result = {};
  for (const [key, data] of Object.entries(table)) {
    result[key] = Array.isArray(data) ? [...data] : Object.fromEntries(Object.entries(data)
      .map(([name, value]) => [name, typeof value === 'string' ? value : digest(JSON.stringify(value))]));
  }
  return result;
}
export function drift(actual, expected) {
  return sorted([...keys(actual), ...keys(expected)]).flatMap(group => {
    const a = actual[group], b = expected[group];
    if (!a || !b || Array.isArray(a)) return JSON.stringify(a) === JSON.stringify(b) ? [] : [group];
    return sorted([...keys(a), ...keys(b)]).filter(key => a[key] !== b[key]).map(k => group + '.' + k);
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await inspect();
  const index = process.argv.indexOf('--out');
  if (index >= 0) writeFileSync(process.argv[index + 1], JSON.stringify(result, null, 2) + '\n');
  const current = signature(result.table);
  if (process.argv.includes('--update')) writeFileSync(resolve(root, baseline), JSON.stringify(current, null, 2) + '\n');
  const changes = drift(current, json(baseline));
  const { table } = result;
  console.log(JSON.stringify({ plugins: table.plugins.length, contracts: table.contracts.length, resources: keys(table.resources).length,
    validators: keys(table.validators).length, renderers: keys(table.renderers).length, changes }));
  if (changes.length) process.exitCode = 1;
}
