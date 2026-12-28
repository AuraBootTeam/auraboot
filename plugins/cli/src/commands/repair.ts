import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Command } from 'commander';
import { loadPlugin } from '../utils/plugin-loader.js';
import { validateStructural } from '../validation/structural.js';
import { validateSemantic } from '../validation/semantic.js';
import { validateGovernance } from '../validation/governance.js';
import { loadDependencies } from '../validation/dependencies.js';
import { addMessage, mergeResults } from '../validation/types.js';
import { localFailure, localReport } from '../output/local-report.js';
import { catalog } from '../dsl/contracts.js';

type Patch = { file: string; op: 'move' | 'add' | 'replace' | 'remove'; path: string; from?: string; value?: unknown };
type Options = { safe?: boolean; dryRun?: boolean; out?: string; dependency?: string[] };
type Document = { path: string; file: string; before: string; data: any };

function documents(dir: string, kind: string): Document[] {
  const path = join(dir, 'config', kind);
  if (existsSync(path) && existsSync(path + '.json')) throw new Error('Ambiguous directory and flat file: ' + kind);
  const paths = existsSync(path) ? readdirSync(path).filter(n => n.endsWith('.json')).map(n => join(path, n))
    : existsSync(path + '.json') ? [path + '.json'] : [];
  return paths.map(path => {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw new Error('Expected regular plugin file: ' + path);
    const before = readFileSync(path, 'utf8');
    const data = JSON.parse(before, (_, value) => {
      if (typeof value === 'number' && !Number.isSafeInteger(value) && Number.isInteger(value)) {
        throw new Error('Unsafe numeric identifier. Store 64-bit IDs as strings before editing.');
      }
      return value;
    });
    return { path, file: relative(dir, path), data, before };
  });
}

function replaceFile(path: string, text: string) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: lstatSync(path).mode });
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}

export function repair(dir: string, migration: boolean, options: Options) {
  if ((options.safe || options.out) && options.dryRun) throw new Error('Choose preview or apply, not both.');
  const source = realpathSync(dir);
  const plugin = loadPlugin(source);
  const deps = loadDependencies(plugin, options.dependency ?? []);
  const version = catalog().get('page').schema.properties.schemaVersion.const;
  const patches: Patch[] = [];
  const manual: { file: string; path: string; reason: string }[] = [];
  if ((plugin.manifest.dslVersion ?? 1) !== 1) manual.push({ file: 'plugin.json', path: '/dslVersion', reason: 'Unsupported manifest DSL version.' });
  const docs = [...documents(source, 'pages'), ...documents(source, 'automations')];
  for (const doc of docs) {
    const file = doc.file;
    const page = file.startsWith('config' + sep + 'pages');
    const items = Array.isArray(doc.data) ? doc.data : [doc.data];
    const patch = (value: Omit<Patch, 'file'>) => patches.push({ file, ...value });
    function change(obj: any, path: string, key: string, value: any) {
      patch({ op: Object.hasOwn(obj, key) ? 'replace' : 'add', path: path + '/' + key, value });
      obj[key] = value;
    }
    function move(obj: any, path: string, from: string, key: string) {
      if (Object.hasOwn(obj, key)) return manual.push({ file, path, reason: 'Conflicting ' + from + ' and ' + key });
      patch({ op: 'move', from: path + '/' + from, path: path + '/' + key });
      obj[key] = obj[from];
      delete obj[from];
    }
    function walk(node: any, path: string) {
      if (!node || typeof node !== 'object') return;
      if (migration && node.blockType === 'bpm-panel') change(node, path, 'blockType', 'workflow-panel');
      if ((node.blockType ?? node.type) === 'workbench-action-bar' && Array.isArray(node.actions)) {
        node.actions.forEach((button: any, index: number) => {
          const click = button?.onClick, args = click?.args;
          if (click?.action !== 'command.execute' || !args || !Object.hasOwn(args, 'refresh')) return;
          const at = path + '/actions/' + index + '/onClick/args';
          const ids = Array.isArray(args.refresh) ? args.refresh : [args.refresh];
          if (!ids.length || !ids.every((id: unknown) => typeof id === 'string' && id.trim())) {
            manual.push({ file, path: at, reason: 'Choose the data source IDs to reload.' });
          } else move(args, at, 'refresh', 'reload');
        });
      }
      for (const [key, child] of Object.entries(node)) {
        if (['payload', 'context', 'example', 'defaultValue', 'args', 'data', 'body'].includes(key)) continue;
        walk(child, path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'));
      }
    }
    items.forEach((item: any, index: number) => {
      const path = Array.isArray(doc.data) ? '/' + index : '';
      if (!page) {
        if (migration && item.triggerType === 'on_bpm_event') change(item, path, 'triggerType', 'on_workflow_event');
        return;
      }
      if (migration) {
        for (const wrapper of ['dslSchema', 'dsl_schema']) {
          if (!Object.hasOwn(item, wrapper)) continue;
          const nested = item[wrapper];
          if (!nested || typeof nested !== 'object' || Array.isArray(nested) ||
              Object.keys(nested).some(key => Object.hasOwn(item, key) || ['__proto__', 'prototype', 'constructor'].includes(key))) {
            manual.push({ file, path, reason: 'Review duplicate or invalid wrapper properties.' });
            return;
          }
          for (const [key, value] of Object.entries(nested)) {
            const token = key.replaceAll('~', '~0').replaceAll('/', '~1');
            patch({ op: 'move', from: path + '/' + wrapper + '/' + token, path: path + '/' + token });
            item[key] = value;
          }
          patch({ op: 'remove', path: path + '/' + wrapper });
          delete item[wrapper];
        }
        if (item.pageType) move(item, path, 'pageType', 'kind');
        if (item.schemaVersion !== version) {
          if (![undefined, 1, 2, 3].includes(item.schemaVersion) || !item.layout || !Array.isArray(item.blocks) || !item.kind) {
            manual.push({ file, path, reason: 'Unknown or incomplete page version. Re-author against the current page schema.' });
            return;
          }
          change(item, path, 'schemaVersion', version);
        }
      }
      walk(item, path);
    });
  }
  for (const kind of ['pages', 'automations']) {
    plugin.resourceFiles.set(kind, docs.filter(d => d.file.startsWith('config' + sep + kind))
      .flatMap(d => Array.isArray(d.data) ? d.data : [d.data]));
  }
  const pages = docs.filter(d => d.file.startsWith('config' + sep + 'pages')).flatMap(doc =>
    (Array.isArray(doc.data) ? doc.data : [doc.data]).map((item: any, index: number) =>
      ({ doc, item, base: Array.isArray(doc.data) ? '/' + index : '' })));
  for (const issue of validateSemantic(plugin, deps).messages) {
    if (issue.code !== 'S-PAGE-TABLE-DICT' || !issue.path || !issue.expected) continue;
    const parts = issue.path.split('/').slice(2);
    const { doc, item, base } = pages[Number(parts.shift())];
    const path = base + '/' + parts.join('/');
    parts.pop();
    const column = parts.reduce((value, key) => value[key], item);
    if (Object.hasOwn(column, 'dictCode')) {
      manual.push({ file: doc.file, path, reason: 'Review explicit dictionary override.' });
      continue;
    }
    column.dictCode = issue.expected;
    patches.push({ file: doc.file, op: 'add', path, value: issue.expected });
  }
  const validation = validateStructural(plugin);
  if (validation.valid) mergeResults(validation, validateSemantic(plugin, deps));
  if (validation.valid) mergeResults(validation, validateGovernance(plugin));
  for (const item of manual) addMessage(validation, { category: 'semantic', severity: 'error', code: 'E-MANUAL',
    path: item.file + item.path, message: item.reason, agentInstruction: 'Resolve the ambiguity manually and retry.' });
  const changed = docs.filter(doc => patches.some(p => p.file === doc.file));
  const apply = Boolean(options.safe || options.out) && validation.valid;
  if (apply) {
    const dest = options.out ? resolve(options.out) : source;
    if (options.out && (existsSync(dest) || dest === source || dest.startsWith(source + sep) ||
      realpathSync(dirname(dest)) !== dirname(dest) && resolve(realpathSync(dirname(dest)), basename(dest)).startsWith(source + sep))) {
      throw new Error('Use a new output directory outside the source tree.');
    }
    let stage: string | undefined;
    const written: Document[] = [];
    try {
      if (options.out) {
        stage = mkdtempSync(join(dirname(dest), '.aura-migrate-'));
        cpSync(source, stage, { recursive: true, filter: path => {
          if (['.git', 'node_modules', 'dist', '.aura', '.env'].includes(basename(path))) return false;
          if (lstatSync(path).isSymbolicLink()) throw new Error('Cannot migrate symlink ' + path);
          return true;
        } });
      }
      for (const doc of changed) {
        const path = join(stage ?? source, doc.file);
        if (readFileSync(path, 'utf8') !== doc.before) throw new Error('Source changed: ' + doc.file);
        replaceFile(path, JSON.stringify(doc.data, null, 2) + '\n');
        written.push(doc);
      }
      const actual = loadPlugin(stage ?? source);
      if (!validateStructural(actual).valid || !validateSemantic(actual, deps).valid || !validateGovernance(actual).valid) {
        throw new Error('Verification failed after writing the proposed changes.');
      }
      if (stage) renameSync(stage, dest);
    } catch (err) {
      if (!stage) for (const doc of written.reverse()) replaceFile(doc.path, doc.before);
      throw err;
    } finally { if (stage) rmSync(stage, { recursive: true, force: true }); }
  }
  return { validation, data: { patches, manual, applied: apply, pageVersion: version, output: apply ? options.out ?? source : null } };
}

export function registerRepair(plugin: Command) {
  for (const migration of [false, true]) {
    const name = migration ? 'migrate' : 'fix';
    const command = plugin.command(name + ' [dir]').description(migration ? 'Migrate a legacy DSL copy' : 'Preview deterministic corrections')
      .option('--dry-run', 'Report proposed JSON patches without writing (default)')
      .option('--dependency <dir>', 'Declared dependency directory', (s: string, prev: string[]) => [...prev, s], []);
    if (migration) command.option('--out <dir>', 'Write a validated copy to a new directory');
    else command.option('--safe', 'Apply only when every change is unambiguous and validation succeeds');
    command.action((dir, opts) => {
      try {
        const { validation, data } = repair(dir ?? '.', migration, opts);
        localReport('plugin.' + name, data, validation);
      } catch (err) { localFailure('plugin.' + name, migration ? 'E-MIGRATE' : 'E-FIX', err); }
    });
  }
}
