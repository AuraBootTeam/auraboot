import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalog, installEditorSchemas } from '../../src/dsl/contracts.js';
import { loadDependencies, validateReferences } from '../../src/validation/strict.js';
import { createResult } from '../../src/validation/types.js';
import { loadPlugin } from '../../src/utils/plugin-loader.js';

const contracts = catalog();
const compile = (schema: object) => new Ajv({ strict: false, validateFormats: false }).compile(schema);

describe('offline contracts', () => {
  it('compiles all schemas in isolation including their examples', () => {
    expect(new Set(contracts.names).size).toEqual(contracts.names.length);
    for (const name of contracts.names) {
      const { schema, capability } = contracts.get(name);
      if (!schema) { expect(capability).toBeDefined(); continue; }
      const check = compile(schema);
      for (const example of schema.examples ?? []) expect(check(example), name).toBe(true);
    }
    expect(() => contracts.get('../plugin')).toThrow('Unknown contract');
    expect(contracts.get('bindingRules')).toEqual(contracts.get('bindingRule'));
  });
  it('recognizes the plugin query alias and requires a field identifier', () => {
    const check = compile(contracts.get('namedQuery').schema);
    const query = { code: 'items', fromSql: 'items', outputFields: [{ code: 'name' }] };
    expect(check(query)).toBe(true);
    expect(check({ ...query, outputFields: [{}] })).toBe(false);
    expect(check({ ...query, typo: true })).toBe(false);
  });
  it('rejects an action from another dispatcher while allowing arbitrary state keys', () => {
    const check = compile(contracts.get('block.workbench-action-bar').schema);
    const test = (onClick: object) => check({ id: 'bar', blockType: 'workbench-action-bar', actions: [{ onClick }] });
    expect(test({ action: 'command.execute', args: { command: 'a', refresh: true } })).toBe(false);
    expect(test({ action: 'command.execute', args: { commandCode: 'a', reload: ['orders'] } })).toBe(true);
    expect(test({ action: 'state.set', args: { custom: 1 } })).toBe(true);
  });
  it('exports self-contained IDE schemas for actual plugin file paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'aura-ide-'));
    try {
      installEditorSchemas(root);
      const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'));
      const associations = read('.vscode/settings.json')['json.schemas'];
      expect(associations).toHaveLength(30);
      for (const item of associations) {
        const schema = read(item.url);
        const check = compile(schema);
        if (item.fileMatch[0] === '/config/fields.json') {
          expect(check([{ code: 'name' }])).toBe(false);
          expect(check([{ code: 'name', dataType: 'text' }])).toBe(true);
        }
      }
      expect(() => installEditorSchemas(root)).toThrow('EEXIST');
    } finally { rmSync(root, { recursive: true }); }
  });
});

function fixture() {
  const plugin = loadPlugin('../golden-path');
  plugin.manifest.pluginId = 'org.example.consumer';
  plugin.resourceFiles = new Map<string, any[]>([
    ['models', [{ code: 'order' }, { code: 'vendor' }]],
    ['fields', [{ code: 'owner', dataType: 'reference', extension: { refModelCode: 'vendor' } },
      { code: 'state', dictCode: 'states' }]],
    ['dicts', [{ code: 'states' }]],
    ['bindings', [{ modelCode: 'order', fieldCode: 'owner' }, { modelCode: 'order', fieldCode: 'state' }]],
    ['commands', [{ code: 'add', modelCode: 'order', inputFields: ['owner'], permissions: ['write'] }]],
    ['permissions', [{ code: 'write' }]],
    ['pages', [{ modelCode: 'order', blocks: [{ permissionCode: 'write', action: 'command.execute',
      args: { command: 'add', inputFieldsSource: { endpoint: '/api/orders' } } }] }]],
  ]);
  return plugin;
}
function check(plugin: ReturnType<typeof fixture>, deps: string[] = []) {
  const result = createResult();
  validateReferences(plugin, result, loadDependencies(plugin, deps));
  return result.messages;
}
describe('S04 cross-resource mutations', () => {
  it.each([
    ['fields', 0, 'extension', { refModelCode: 'absent' }, 'S-UNKNOWN-MODELS'],
    ['fields', 1, 'dictCode', 'absent', 'S-UNKNOWN-DICTS'],
    ['bindings', 0, 'fieldCode', 'state', 'S-UNBOUND-FIELD'],
    ['commands', 0, 'inputFields', ['absent'], 'S-INPUT-BINDING'],
    ['commands', 0, 'permissions', ['absent'], 'S-UNKNOWN-PERMISSIONS'],
    ['pages', 0, 'blocks', [{ commandCode: 'absent' }], 'S-UNKNOWN-COMMANDS'],
    ['pages', 0, 'blocks', [{ action: 'command.execute', args: { inputFields: [], inputFieldsSource: {} } }], 'S-INPUT-SOURCE'],
  ] as const)('detects and repairs %s[%i].%s', (type, index, key, bad, code) => {
    const plugin = fixture();
    const record = plugin.resourceFiles.get(type)![index];
    const original = record[key];
    record[key] = bad;
    expect(check(plugin)).toContainEqual(expect.objectContaining({
      code, severity: 'error', path: expect.stringMatching(/^\//), agentInstruction: expect.any(String),
    }));
    record[key] = original;
    expect(check(plugin)).toEqual([]);
  });
  it('requires an explicitly declared plugin for external references', () => {
    const root = mkdtempSync(join(tmpdir(), 'aura-dep-'));
    try {
      const plugin = fixture();
      plugin.resourceFiles.get('fields')![0].extension.refModelCode = 'gp_task';
      expect(check(plugin)[0].code).toBe('S-UNKNOWN-MODELS');
      writeFileSync(join(root, 'plugin.json'), '{"pluginId":"undeclared"}');
      expect(() => check(plugin, [root])).toThrow('Undeclared dependency');
      plugin.manifest.dependencies = [loadPlugin('../golden-path').manifest.pluginId];
      expect(check(plugin, ['../golden-path'])).toEqual([]);
    } finally { rmSync(root, { recursive: true }); }
  });
});

describe('behavioral references', () => {
  function sample() {
    const app = fixture();
    const get = (key: string) => app.resourceFiles.get(key)![0];
    app.resourceFiles.set('roles', [{ code: 'buyer', permissions: ['write'] }]);
    app.resourceFiles.set('processes', [{ key: 'review', extension: { modelCode: 'order' },
      designerJson: { nodes: [{ id: 'start' }, { id: 'review', data: { assigneeType: 'role', assigneeValue: 'buyer', commandCodes: ['add'] } }],
        edges: [{ source: 'start', target: 'review' }] } }]);
    app.resourceFiles.get('fields')!.push({code:'qty',dataType:'integer'});
    app.resourceFiles.get('bindings')!.push({modelCode:'order',fieldCode:'qty'});
    get('commands').computedFields = { state: 'qty * 2' };
    get('commands').bpmTrigger = { processKey: 'review' };
    get('commands').toState = 'draft';
    get('commands').stateField = 'state';
    get('dicts').items = [{ value: 'draft' }];
    get('fields').refTarget = { targetModel: 'vendor', valueField: 'pid' };
    get('pages').dataSources = { rows: { type: 'namedQuery', queryCode: 'list' } };
    get('pages').blocks[0].dataSource = 'rows';
    app.resourceFiles.set('named-queries', [{ code: 'list' }]);
    return { app, get };
  }
  it.each([
    ['commands', 'computedFields', { state: 'missing * 2' }, 'S-FIELD-SCOPE'],
    ['commands', 'computedFields', { state: '(qty * 2' }, 'S-EXPRESSION'],
    ['commands', 'computedFields', { state: 'qty + 2', qty: 'state * 3' }, 'S-EXPRESSION-CYCLE'],
    ['commands', 'sideEffects', [{actions:[{type:'aggregate',childModel:'order',childField:'missing'}]}], 'S-FIELD-SCOPE'],
    ['commands', 'sideEffects', [{actions:[{type:'create_record',modelCode:'order',fields:{missing:1}}]}], 'S-FIELD-SCOPE'],
    ['commands', 'validation', {rules:[{type:'has_children',childModel:'order',parentField:'missing'}]}, 'S-FIELD-SCOPE'],
    ['commands', 'toState', 'bogus', 'S-STATE-VALUE'],
    ['commands', 'bpmTrigger', { processKey: 'other' }, 'S-WORKFLOW-TRIGGER'],
    ['fields', 'refTarget', { targetModel: 'vendor', targetField: 'owner' }, 'S-FIELD-SCOPE'],
    ['roles', 'permissions', ['other'], 'S-ROLE-GRANT'],
    ['processes', 'designerJson', { nodes: [], edges: [{ source: 'bad' }] }, 'S-WORKFLOW-EDGE'],
    ['pages', 'dataSources', { rows: { type: 'namedQuery', queryCode: 'missing' } }, 'S-DATASOURCE-QUERY'],
    ['pages', 'blocks', [{ dataSource: 'missing' }], 'S-DATASOURCE-ID'],
    ['pages', 'blocks', [{ dataSource: { type: 'api', endpoint: 'https://other.invalid' } }], 'S-DATASOURCE-API'],
    ['pages', 'blocks', [{ blockType: 'sub-table', modelCode: 'vendor', foreignKey: 'state' }], 'S-FIELD-SCOPE'],
  ] as const)('validates %s/%s with a control', (resource, key, bad, code) => {
    const { app, get } = sample();
    expect(check(app)).toEqual([]);
    get(resource)[key] = bad;
    expect(check(app)).toContainEqual(expect.objectContaining({ code, path: expect.stringMatching(/^\//), agentInstruction: expect.any(String) }));
  });
});
