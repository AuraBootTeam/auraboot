import { amountColumns } from '../utils/amountColumns';
import type { DslBlockV3 } from '../types';

// The bound model owns the data type. A concrete control takes precedence over
// type inference. Keep imported metadata on disk even when it has no editor.
const choices = new Set(['select', 'multiselect', 'radio']);
const dictionaries = new Set(['input', 'select', 'multiselect', 'radio', 'treeselect', 'cascadeselect']);
const placeholders = new Set([
  'input', 'textarea', 'select', 'multiselect', 'date', 'timerangepicker',
  'number', 'moneyinput', 'treeselect', 'userselect', 'memberpicker',
  'organizationselect', 'aifield',
]);
const helpers = new Set(['workflow-panel', 'activity-timeline', 'field-history', 'ai-fill-banner']);

export function appliesToForm(block: DslBlockV3, key: string): boolean {
  if (block.blockType==='repeater' && key==='props.lineAmount') {
    return amountColumns(block,'en-US').filter(c=>c.numeric).length>=2;
  }
  if (block.blockType === 'field') {
    const props = block.props ?? {};
    const component = String(props.component || 'input').toLowerCase();
    const picker = component === 'picker';
    const mode = props.pickerDataSource ?? 'static';
    if (key === 'props.dataType') return false;
    if (key === 'props.dictCode') return dictionaries.has(component);
    if (key === 'props.options') return picker ? mode === 'static' : choices.has(component) && !props.dictCode;
    if (key === 'props.placeholder') return picker ? !props.searchable : placeholders.has(component);
    if (picker) {
      if (key === 'props.pickerSource') return mode === 'model';
      if (key === 'props.pickerQueryCode' || key === 'props.pickerParameters') return mode === 'named-query';
      if (key === 'props.searchParameter') return mode === 'named-query' && !!props.searchable;
      if (key === 'props.searchPlaceholder') return !!props.searchable;
      if (key === 'props.searchField') return mode !== 'static' && !!props.searchable;
      if (['props.pageSize', 'props.displayField', 'props.valueField'].includes(key)) return mode !== 'static';
    }
  }
  if (helpers.has(block.blockType)) {
    const source = block.dataSource ?? {};
    const mode = source.type ?? (source.queryCode ? 'namedQuery' : source.query ? 'query-builder' : 'static');
    const named = mode === 'namedQuery' || mode === 'named-query';
    if (key === 'dataSource.executionMode') return named || mode === 'query-builder';
    if (key === 'dataSource.query') return mode === 'query-builder';
    if (['dataSource.queryCode', 'dataSource.parameters', 'dataSource.page', 'dataSource.size'].includes(key))
      return named;
    // Workflow actions are supplied by the task provider, not authored buttons.
    if (block.blockType === 'workflow-panel' && key === 'props.actions') return false;
  }
  return true;
}

// The advanced editor edits a projection. A missing key in the visible JSON
// deletes that setting only. Imported/plugin keys must survive every edit.
export function formJsonKeys(paths: string[], section: string): string[] {
  return [...new Set(paths.filter(path => path.startsWith(section + '.')).map(path => path.slice(section.length + 1).split('.')[0]))];
}

function projectJson(value: unknown, keys: string[], visible = true) {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => keys.includes(key) === visible));
}

// Nested groups (currently formPresentation) have their own field allowlist.
// JSON-valued leaves such as options and query parameters are user data.
export function formJsonProjection(paths: string[], section: string, source: unknown) {
  const keys = formJsonKeys(paths, section);
  const visible = projectJson(source, keys);
  for (const [key, value] of Object.entries(visible)) {
    const children = formJsonKeys(paths, section + '.' + key);
    if (children.length) visible[key] = projectJson(value, children);
  }
  return visible;
}

export function mergeFormJson(
  paths: string[], section: string, source: unknown, edited: Record<string, unknown> = {},
) {
  const keys = formJsonKeys(paths, section);
  const unsupported = Object.keys(edited).filter(key => !keys.includes(key));
  const value = { ...projectJson(source, keys, false), ...edited };
  for (const key of keys) {
    const children = formJsonKeys(paths, section + '.' + key);
    if (!children.length) continue;
    const nested = edited[key];
    if (nested !== undefined && (!nested || typeof nested !== 'object' || Array.isArray(nested))) {
      unsupported.push(key);
      continue;
    }
    const hidden = projectJson(projectJson(source, keys)[key], children, false);
    unsupported.push(...Object.keys(nested ?? {}).filter(name => !children.includes(name))
      .map(name => key + '.' + name));
    if (nested || Object.keys(hidden).length) value[key] = { ...hidden, ...nested };
  }
  return { unsupported, value: Object.keys(value).length ? value : undefined };
}
