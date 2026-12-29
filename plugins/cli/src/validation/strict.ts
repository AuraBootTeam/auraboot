import { checkBehavior } from './behavior.js';
export { loadDependencies } from './dependencies.js';
import { buildResourceIndex } from '../utils/resource-index.js';
import { type PluginFiles } from '../utils/plugin-loader.js';
import { commandInputSourceErrors } from './command-input-source-contract.mjs';
import { addMessage, type ValidationResult } from './types.js';

export function validateReferences(plugin: PluginFiles, result: ValidationResult, dependencies: PluginFiles[]) {
  const local = buildResourceIndex(plugin);
  checkBehavior(plugin, dependencies, result);
  const indices = [local, ...dependencies.map(buildResourceIndex)];
  function error(code: string, path: string, message: string, agentInstruction: string) {
    addMessage(result, { code, path, message, agentInstruction, severity: 'error', category: 'semantic' });
  }
  function reference(kind: 'models' | 'dicts' | 'permissions' | 'commands', value: unknown, path: string) {
    if (typeof value !== 'string' || !value || indices.some(index => index[kind].has(value))) return;
    error('S-UNKNOWN-' + kind.toUpperCase(), path, 'Unresolved ' + kind + ' reference: ' + value,
      'Use a declared code from ' + kind + ' or supply its declared plugin with --dependency.');
  }
  function bound(model: string, field: string, path: string) {
    if (indices.some(idx => idx.bindingsByModel.get(model)?.some(b => b.fieldCode === field))) return;
    error('S-INPUT-BINDING', path, field + ' is not bound to ' + model,
      'Bind the field to this model or remove it from the command inputs.');
  }
  local.raw.fields.forEach((field, i) => {
    const path = '/fields/' + i;
    if (!local.bindingsByField.has(field.code)) {
      error('S-UNBOUND-FIELD', path + '/code', 'Unbound field ' + field.code, 'Add a model field binding.');
    }
    reference('dicts', field.dictCode, path + '/dictCode');
    reference('dicts', field.extension?.dictCode, path + '/extension/dictCode');

    const targets = [['referenceModelCode', field.referenceModelCode], ['refTarget/targetModel', field.refTarget?.targetModel],
      ['extension/refModelCode', field.extension?.refModelCode], ['extension/referenceModel', field.extension?.referenceModel]];
    if (field.dataType === 'reference' && !targets.some(([, value]) => value)) {
      error('S-REFERENCE-TARGET', path, 'Missing reference target', 'Set referenceModelCode to a model code.');
    }
    for (const [key, value] of targets) reference('models', value, path + '/' + key);
  });
  local.raw.commands.forEach((cmd, i) => {
    const path = '/commands/' + i;
    if (Array.isArray(cmd.permissions)) cmd.permissions.forEach((code: string, j: number) =>
      reference('permissions', code, path + '/permissions/' + j));
    if (Array.isArray(cmd.inputFields)) cmd.inputFields.forEach((field: string, j: number) => {
      if (typeof field === 'string' && !Object.hasOwn(cmd.inputSchema?.properties ?? {}, field)) {
        bound(cmd.modelCode, field, path + '/inputFields/' + j);
      }
    });
  });
  for (const [i, rule] of (plugin.resourceFiles.get('bindingRules') ?? []).entries()) {
    reference('commands', rule.commandCode, '/bindingRules/' + i + '/commandCode');
    reference('models', rule.targetModel, '/bindingRules/' + i + '/targetModel');
  }
  local.raw.menus.forEach((menu, i) => reference('permissions', menu.permissionCode, '/menus/' + i + '/permissionCode'));

  function walk(node: any, path: string) {
    if (!node || typeof node !== 'object') return;
    reference('permissions', node.permissionCode, path + '/permissionCode');
    reference('commands', node.commandCode, path + '/commandCode');
    if (node.action === 'command.execute') reference('commands', node.args?.command, path + '/args/command');
    if (node.action === 'command.execute' || node.type === 'command' || node.type === 'state_transition' ||
        String(node.type ?? '').startsWith('bulk')) {
      for (const message of commandInputSourceErrors(node)) {
        error('S-INPUT-SOURCE', path, message, 'Use one command.execute input mode with a same-origin /api/ source.');
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (['payload', 'context', 'example', 'defaultValue'].includes(key)) continue;
      walk(child, path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'));
    }
  }
  local.raw.pages.forEach((page, i) => {
    const dsl = page.dslSchema ?? page.dsl_schema ?? page;
    reference('models', dsl.modelCode ?? page.modelCode, '/pages/' + i + '/modelCode');
    walk(page, '/pages/' + i);
  });
}
