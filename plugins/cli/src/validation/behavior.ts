import {expression,valueType} from './expression.js';
import type { PluginFiles } from '../utils/plugin-loader.js';
import { buildResourceIndex } from '../utils/resource-index.js';
import { addMessage, type ValidationResult } from './types.js';

const system = new Set(['pid', 'id', 'created_at', 'updated_at', 'created_by', 'updated_by', 'row_version', 'tenant_id']);
const list = (value: any): any[] => Array.isArray(value) ? value : [];
const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

export function checkBehavior(plugin: PluginFiles, deps: PluginFiles[], result: ValidationResult) {
  const files = [plugin, ...deps];
  const indices = files.map(buildResourceIndex);
  const local = indices[0];
  const resources = (key: string) => files.flatMap(p => p.resourceFiles.get(key) ?? []);
  const roles = new Set(resources('roles').map(r => r.code));
  const processes = new Map(resources('processes').map(p => [p.key, p]));
  const queries = new Set(resources('named-queries').map(q => q.code));
  function issue(code: string, path: string, message: string, agentInstruction: string) {
    addMessage(result, { code, path, message, agentInstruction, severity: 'error', category: 'semantic' });
  }
  function field(model: string, name: string, path: string) {
    if (!name || system.has(name) || indices.some(index => index.bindingsByModel.get(model)?.some(b => b.fieldCode === name))) return;
    issue('S-FIELD-SCOPE', path, name + ' is outside model ' + model, 'Use a field bound to ' + model + '.');
  }
  function model(code: string, path: string) {
    if (code && !indices.some(index => index.models.has(code))) issue('S-MODEL-SCOPE', path,
      'Unknown model ' + code, 'Declare the model locally or include its dependency.');
  }
  function command(code: string, target: string, path: string) {
    const item = indices.map(idx => idx.commands.get(code)).find(Boolean);
    if (!item || (target && item.modelCode !== target)) issue('S-COMMAND-SCOPE', path,
      'Command does not resolve for this model: ' + code, 'Select an existing command for ' + target + '.');
  }
  local.raw.fields.forEach((f, i) => {
    const target = f.refTarget?.targetModel;
    if (target) for (const k of ['targetField', 'valueField']) field(target, f.refTarget[k], '/fields/' + i + '/refTarget/' + k);
  });
  local.raw.models.forEach((m, i) => {
    model(m.parentModelCode, '/models/' + i + '/parentModelCode');
    field(m.code, m.extension?.titleField, '/models/' + i + '/extension/titleField');
  });
  (plugin.resourceFiles.get('roles') ?? []).forEach((role, i) => {
    list(role.permissions).forEach((grant, j) => {
      const code = typeof grant === 'string' ? grant : grant?.permissionCode;
      if (code && !plugin.manifest.requiredPermissions?.includes(code) && !indices.some(idx => idx.permissions.has(code))) {
        issue('S-ROLE-GRANT', '/roles/' + i + '/permissions/' + j, 'Unknown grant ' + code,
          'Resolve the permission against the local manifest or declared dependencies.');
      }
    });
  });
  (plugin.resourceFiles.get('processes') ?? []).forEach((process, i) => {
    const root = '/processes/' + i;
    const target = process.extension?.modelCode;
    model(target, root + '/extension/modelCode');
    const graph = process.designerJson;
    if (!Array.isArray(graph?.nodes)) return;
    const ids = new Set();
    graph.nodes.forEach((n: any, j: number) => {
      const path = root + '/designerJson/nodes/' + j;
      if (!n.id || ids.has(n.id)) issue('S-WORKFLOW-NODE', path + '/id', 'Missing or duplicate node ID', 'Assign a unique ID.');
      ids.add(n.id);
      const data = n.data;
      if (data?.assigneeType === 'role' && !roles.has(data.assigneeValue)) {
        issue('S-WORKFLOW-ROLE', path + '/data/assigneeValue', 'Unknown assignee role', 'Choose a declared approver role.');
      }
      list(data?.commandCodes).forEach((code, k) => command(code, target, path + '/data/commandCodes/' + k));
    });
    list(graph.edges).forEach((edge, j) => {
      for (const key of ['source', 'target']) if (!ids.has(edge[key])) issue('S-WORKFLOW-EDGE',
        root + '/designerJson/edges/' + j + '/' + key, 'Edge references an unknown node', 'Use an ID in designerJson.nodes.');
    });
  });
  local.raw.commands.forEach((cmd, i) => {
    const config = { ...cmd.executionConfig, ...cmd };
    const at = (key: string) => '/commands/' + i + '/' + (Object.hasOwn(cmd, key) ? '' : 'executionConfig/') + key;
    const target = cmd.modelCode;
    if (config.bpmTrigger) {
      const process = processes.get(config.bpmTrigger.processKey);
      if (!process || (process.extension?.modelCode && process.extension.modelCode !== target)) {
        issue('S-WORKFLOW-TRIGGER', at('bpmTrigger') + '/processKey', 'Missing or incompatible process', 'Use a process key for ' + target + '.');
      }
    }
    if (config.stateField) {
      field(target, config.stateField, at('stateField'));
      const f = indices.map(idx => idx.fields.get(config.stateField)).find(Boolean);
      const dict = indices.map(idx => idx.dicts.get(f?.dictCode ?? f?.extension?.dictCode)).find(Boolean);
      if (dict?.items?.length) {
        const state = (value: any, path: string) => {
          if (value != null && !dict.items.some((entry: any) => entry.value === value)) issue('S-STATE-VALUE',
            path, 'State outside dictionary ' + dict.code, 'Use an explicit value from ' + dict.code + '.');
        };
        state(config.toState, at('toState'));
        list(config.fromStates).forEach((v, j) => state(v, at('fromStates') + '/' + j));
      }
    }
    const graph = new Map<string, string[]>();
    for (const [name, exp] of Object.entries(config.computedFields ?? {})) {
      const path = at('computedFields') + '/' + pointer(name);
      field(target, name, path);
      graph.set(name,checkExpression(exp,path,scope(name)??{kind:'unknown'}));
    }
    function scope(name:string) {
      if(system.has(name))return {kind:'unknown'};
      const binding=indices.flatMap(idx=>idx.bindingsByModel.get(target)??[]).find(b=>b.fieldCode===name);
      if(!binding)return undefined;
      return valueType(indices.map(idx=>idx.fields.get(name)).find(Boolean),binding.required);
    }
    function checkExpression(exp:unknown,path:string,expected:ReturnType<typeof valueType>,payloadOnly=false){
      return expression(exp,name=>payloadOnly && Array.isArray(config.inputFields) && !config.inputFields.includes(name)
        ? undefined : scope(name),expected,(code,message,fix)=>issue(code,path,message,fix));
    }
    list(config.stateTransitionRules).forEach((rule,j)=>{
      const key=rule.guard!=null?'guard':'condition';
      if(rule[key]!=null)checkExpression(rule[key],at('stateTransitionRules')+'/'+j+'/'+key,{kind:'boolean'},true);
    });
    const resolved = new Set<string>();
    function visit(name: string, stack: string[]) {
      if (resolved.has(name) || !graph.has(name)) return;
      if (stack.includes(name)) return issue('S-EXPRESSION-CYCLE', at('computedFields') + '/' + pointer(name),
        [...stack, name].join(' -> '), 'Break the computed field dependency cycle.');
      for (const ref of graph.get(name)!) visit(ref, [...stack, name]);
      resolved.add(name);
    }
    for (const name of graph.keys()) visit(name, []);
    list(config.validation?.rules).forEach((rule,j) => {
      if (rule.type !== 'has_children') return;
      const path = at('validation') + '/rules/' + j;
      model(rule.childModel,path + '/childModel');
      field(rule.childModel,rule.parentField,path + '/parentField');
    });
    list(config.sideEffects).forEach((effect, j) => {
      const path = at('sideEffects') + '/' + j;
      if(effect.condition)checkExpression(effect.condition,path+'/condition',{kind:'boolean'});
      list(effect.actions).forEach((action,k) => {
        const base = path + '/actions/' + k;
        if (action.type === 'aggregate') {
          model(action.targetModel,base + '/targetModel');
          model(action.childModel,base + '/childModel');
          field(action.targetModel,action.parentField,base + '/parentField');
          field(action.childModel,action.childField,base + '/childField');
          field(action.childModel,action.parentFk,base + '/parentFk');
        }
        if (action.type === 'create_record') {
          model(action.modelCode,base + '/modelCode');
          for (const key of Object.keys(action.fields ?? {})) field(action.modelCode,key,base + '/fields/' + pointer(key));
        }
      });
      if (effect.targetModel) {
        model(effect.targetModel, path + '/targetModel');
        for (const key of Object.keys(effect.fieldMap ?? {})) field(effect.targetModel, key, path + '/fieldMap/' + pointer(key));
      }
    });
  });
  local.raw.pages.forEach((page, i) => {
    const root = '/pages/' + i;
    const dsl = page.dslSchema ?? page.dsl_schema ?? page;
    const declarations = Object.entries(dsl.dataSources ?? {});
    const sources = new Set(declarations.map(([key, source]: [string, any]) => source.id ?? key));
    function inspect(node: any, path: string, scope: string) {
      if (!node || typeof node !== 'object') return;
      const src = node.dataSource;
      if (typeof src === 'string' && src && !sources.has(src)) issue('S-DATASOURCE-ID',
        path + '/dataSource', 'Unknown page data source ' + src, 'Use a declared dataSources ID.');
      if (src?.modelCode) model(src.modelCode, path + '/dataSource/modelCode');
      if (src?.type === 'namedQuery' && !queries.has(src.queryCode)) issue('S-DATASOURCE-QUERY',
        path + '/dataSource/queryCode', 'Unknown named query', 'Use a declared named query code.');
      if (src?.type === 'api' && !/^\/api\/(?!.*(?:\.\.|\\))/.test(src.endpoint ?? '')) issue('S-DATASOURCE-API',
        path + '/dataSource/endpoint', 'Expected a same-origin API path', 'Use a relative /api/ endpoint.');
      const target = node.childModel ?? node.subTable?.childModel ?? node.modelCode ?? src?.modelCode ?? scope;
      if (node.blockType === 'sub-table' || node.childModel) {
        model(target, path + '/modelCode');
        field(target, node.foreignKey, path + '/foreignKey');
        for (const key of ['createCommandCode', 'updateCommandCode', 'deleteCommandCode']) {
          if (node[key]) command(node[key], target, path + '/' + key);
        }
      }
      if (node.childModel) model(node.childModel, path + '/childModel');
      const owned = typeof src !== 'string' && !['api', 'namedQuery', 'static'].includes(src?.type) && target;
      if (owned) for (const key of ['columns', 'fields']) {
        list(node[key]).forEach((item, j) => {
          if (item?.field && item.field !== 'actions' && typeof item.field === 'string' && !item.field.includes('.')) field(target, item.field, path + '/' + key + '/' + j + '/field');
        });
      }
      for (const [key, child] of Object.entries(node)) {
        if (!['payload', 'example', 'context', 'dataSource'].includes(key)) inspect(child, path + '/' + pointer(key), owned || '');
      }
    }
    inspect(dsl, root, dsl.modelCode ?? page.modelCode);
    declarations.forEach(([key, s]) => inspect({ dataSource: s }, root + '/dataSources/' + pointer(key), ''));
  });
}
