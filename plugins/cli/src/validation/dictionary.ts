import type { PluginFiles } from '../utils/plugin-loader.js';
import { addMessage, type ValidationResult } from './types.js';

// Mirrors PageSchemaValidator.validateColumnDictProjection for model-bound tables.
function external(source: any) {
  return typeof source === 'string' ? !!source.trim() :
    ['api', 'namedQuery'].includes(source?.type) || String(source?.params?.datasourceId ?? '').startsWith('nq:');
}
export function validateTableDictionaries(plugin: PluginFiles, result: ValidationResult) {
  const dictionaries = new Set(plugin.resourceFiles.get('dicts')?.map(d => d.code).filter(Boolean));
  const byField = new Map(plugin.resourceFiles.get('fields')?.map(f => [f.code, f.dictCode ?? f.extension?.dictCode]));
  function walk(node: any, path: string) {
    if (!node || typeof node !== 'object') return;
    if ((node.blockType ?? node.type) === 'table') {
      const nested = node.table && typeof node.table === 'object' && !Array.isArray(node.columns);
      const table = nested ? node.table : node;
      if (!external(node.dataSource) && !external(table.dataSource) && Array.isArray(table.columns)) {
        table.columns.forEach((column: any, i: number) => {
          const expected = byField.get(column?.field);
          if (!expected || expected === column.dictCode || dictionaries.has(column.dictCode)) return;
          addMessage(result, {
            code: 'S-PAGE-TABLE-DICT', category: 'semantic', severity: 'error', expected,
            path: path + (nested ? '/table' : '') + '/columns/' + i + '/dictCode',
            message: 'Table column ' + column.field + ' lacks its dictionary ' + expected,
            agentInstruction: 'Set column.dictCode to ' + expected + ' or a locally declared override.',
          });
        });
      }
    }
    for (const [key, child] of Object.entries(node)) walk(child, path + '/' + key);
  }
  (plugin.resourceFiles.get('pages') ?? []).forEach((page, i) => {
    if (!external(page.extension?.dataSource)) walk(page, '/pages/' + i);
  });
}
