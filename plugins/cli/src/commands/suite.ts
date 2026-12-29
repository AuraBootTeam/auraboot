import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import type { PluginFiles } from '../utils/plugin-loader.js';

export class BusinessTests extends Map<string, string> {}
type Row = {
  route?: { rule: string; input: string; branches: Record<string, string> };
  id: string;
  model: string;
  values: Record<string, unknown>;
  path?: string[];
  race?: string[];
  stale?: string;
  rollback?: string;
  protectedField?: string;
  replay?: boolean;
};
type Suite = {
  roles: string[];
  rows: Row[];
  checks: { row: string; field: string; value: string | number }[];
  nativeCascade?: string;
  cascade: string;
  unrelated: string;
};
export function businessSuite(plugin: PluginFiles, suite: Suite) {
  const validator = new Ajv({ strict: false }).compile(
    JSON.parse(readFileSync(new URL('../../templates/business.schema.json', import.meta.url), 'utf8')),
  );
  if (!validator(suite))
    throw Error(
      'Invalid suite at ' + validator.errors?.[0].instancePath + ' ' + validator.errors?.[0].message,
    );
  const get = (k: string) => plugin.resourceFiles.get(k) ?? [];
  const roles = get('roles').filter((r) => suite.roles.includes(r.code));
  if (
    !suite.rows?.length ||
    !roles.length ||
    roles.length !== suite.roles.length ||
    new Set(suite.roles).size !== roles.length
  )
    throw Error('Expected distinct declared roles and nonempty rows');
  const commands = get('commands');
  const permissions = new Set<string>();
  function compile(cmd: any) {
    if (!cmd?.permissions?.length || !/^[\w:-]+$/.test(cmd.code))
      throw Error('Expected a permissioned command');
    for (const permission of cmd.permissions) permissions.add(permission);
    const allowed = roles
      .filter((r) => cmd.permissions.every((p: string) => r.permissions.includes(p)))
      .map((r) => r.code);
    if (allowed.length !== 1) throw Error('Expected one authorized test role for ' + cmd.code);
    return { code: cmd.code, role: allowed[0], state: cmd.stateField, to: cmd.toState };
  }
  const rows = new Map(suite.rows.map((r) => [r.id, r]));
  if (rows.size !== suite.rows.length) throw Error('Duplicate fixture id');
  const ordered: any[] = [],
    seen = new Set<string>(),
    serial = new Set<string>();
  const field = (model: string, name: string) => {
    if (!get('bindings').some((b) => b.modelCode === model && b.fieldCode === name))
      throw Error('Unbound field ' + name);
    return get('fields').find((f) => f.code === name);
  };
  function visit(r: Row, stack: string[]) {
    if (seen.has(r.id)) return;
    if (!/^[a-zA-Z][\w-]*$/.test(r.id) || !/^\w+$/.test(r.model) || stack.includes(r.id))
      throw Error('Invalid or cyclic fixture ' + r.id);
    const select = (type: string) => {
      const matches = commands.filter((c) => c.type === type && c.modelCode === r.model);
      if (matches.length !== 1) throw Error('Expected one ' + type + ' command for ' + r.model);
      return matches[0];
    };
    const creator = select('create');
    const refs: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.values)) {
      const f = field(r.model, k);
      if (!creator.inputFields?.includes(k)) throw Error('Invalid input ' + k);
      if (f.dataType === 'reference') {
        const parent = typeof v === 'string' && rows.get(v);
        if (
          !parent ||
          parent.model !== f.refTarget?.targetModel ||
          (f.refTarget.valueField ?? 'pid') !== 'pid'
        )
          throw Error('Invalid reference ' + k);
        visit(parent, [...stack, r.id]);
        refs[k] = parent.id;
      } else if (!['string', 'number', 'boolean'].includes(typeof v)) throw Error('Expected scalar ' + k);
    }
    const generated: string[] = [];
    for (const k of creator.inputFields ?? []) {
      const f = field(r.model, k);
      if (Object.hasOwn(r.values, k)) continue;
      if (f.dataType === 'text' && (f.constraints?.maxLength ?? 32) >= 12) generated.push(k);
      else throw Error('Supply a fixture for ' + k);
    }
    if (!generated.length) throw Error('Require a generated text marker on ' + r.id);
    const transition = (code: string) => {
      const c = commands.find(
        (c) => c.modelCode === r.model && c.code === code && c.type === 'state_transition',
      );
      if (!c?.stateField || !c.toState) throw Error('Invalid transition ' + code);
      return c;
    };
    const start = (c: any) =>
      creator.autoSetFields?.[c.stateField]?.value ?? field(r.model, c.stateField).defaultValue;
    let state: string | undefined, current: string | undefined;
    const step = (code: string, advance: boolean) => {
      const c = transition(code);
      state ??= c.stateField;
      current ??= start(c);
      if (state !== c.stateField || !c.fromStates?.includes(current))
        throw Error('Unreachable transition ' + code);
      if (advance) current = c.toState;
      return compile(c);
    };
    if (
      r.protectedField &&
      (creator.autoSetFields?.[r.protectedField]?.strategy !== 'fixed_value' ||
        creator.inputFields.includes(r.protectedField))
    )
      throw Error('Expected a server-managed field');
    const rollback = r.rollback ? step(r.rollback, false) : undefined;
    const path = (r.path ?? []).map((code) => {
      const next = step(code, true);
      serial.add(code);
      const invalid = commands.filter(
        (c) =>
          c.modelCode === r.model &&
          c.type === 'state_transition' &&
          c.stateField === next.state &&
          !c.fromStates?.includes(next.to) &&
          c.toState === next.to,
      );
      return { ...next, invalid: invalid.map(compile) };
    });
    if (
      r.protectedField &&
      (path.at(-1)?.state !== r.protectedField ||
        path.at(-1)?.to === creator.autoSetFields[r.protectedField].value)
    )
      throw Error('Expected a controlled state change');
    let route;
    if (r.route) {
      const config = r.route;
      const rule = get('rules').find((x) => x.ruleCode === config.rule);
      if (!rule?.field || typeof r.values[config.input] !== 'number' || !path.length)
        throw Error('Invalid numeric routing rule');
      for (const outcome of [rule.onMatch, rule.otherwise]) {
        const entry = transition(config.branches[outcome]);
        if (!entry.fromStates.includes(start(entry))) throw Error('Branch cannot start at the initial state');
      }
      route = { ...config, fact: rule.field };
    }
    const stale = r.stale ? step(r.stale, false) : undefined;
    if (stale && !path.length) throw Error('Need an earlier version');
    const race = (r.race ?? []).map((code) => step(code, false));
    if (race.some((c) => !serial.has(c.code))) throw Error('Provide serial controls before the race');
    if (race.length && race.length !== 2) throw Error('Expected two concurrent commands');
    const effects = (code: string) =>
      commands.find((c) => c.code === code)?.sideEffects?.flatMap((effect: any) => effect.actions) ?? [];
    const aggregates = effects(select('delete').code).filter(
      (a: any) => a.type === 'aggregate' && a.function === 'sum',
    );
    const rollbackModels: string[] = [
      ...new Set<string>(
        effects(r.rollback ?? '')
          .filter((a: any) => a.type === 'create_record')
          .map((a: any) => a.modelCode),
      ),
    ];
    if (rollback && !rollbackModels.length) throw Error('Need a failing create_record side effect');
    const scopes = roles
      .filter((x) =>
        x.dataScopes?.some(
          (s: any) =>
            s.permissionCode === 'model.' + r.model + '.read' && ['self', 'none'].includes(s.scopeType),
        ),
      )
      .map((x) => x.code);
    ordered.push({
      ...r,
      route,
      scopes,
      rollbackModels,
      aggregates,
      refs,
      generated,
      create: compile(creator),
      remove: compile(select('delete')),
      path,
      stale,
      race,
      rollback,
      readers: roles.filter((x) => x.permissions.includes('model.' + r.model + '.read')).map((x) => x.code),
      fixed: Object.fromEntries(
        Object.entries(creator.autoSetFields ?? {})
          .filter(([, v]: any) => v.strategy === 'fixed_value')
          .map(([k, v]: any) => [k, v.value]),
      ),
    });
    seen.add(r.id);
  }
  for (const r of suite.rows) visit(r, []);
  for (const check of suite.checks) field(rows.get(check.row)?.model ?? '', check.field);
  const tree = new Set([suite.cascade]);
  for (const r of ordered) {
    for (const m of r.rollbackModels)
      if (!ordered.some((row) => row.model === m)) throw Error('Missing rollback control ' + m);
    if (!r.readers.includes(r.create.role)) throw Error('Creator needs readback on ' + r.model);
    if (Object.values(r.refs).some((id) => tree.has(id as string))) tree.add(r.id);
  }
  if (!rows.has(suite.cascade) || tree.size < 2 || !rows.has(suite.unrelated) || tree.has(suite.unrelated))
    throw Error('Expected a cascade and an independent control row');
  const native: string[] = [];
  function descendants(parent: string, links: any[]) {
    for (const link of links) {
      const ref = field(link.childModel, link.parentField);
      if (ref?.refTarget?.targetModel !== rows.get(parent)?.model)
        throw Error('Invalid cascade reference ' + link.parentField);
      const children = ordered.filter(
        (r) => r.model === link.childModel && r.refs[link.parentField] === parent,
      );
      if (!children.length) throw Error('Missing cascade fixtures for ' + link.childModel);
      for (const child of children) {
        if (native.includes(child.id)) throw Error('Ambiguous cascade path');
        native.push(child.id);
        descendants(child.id, link.cascadeDelete ?? []);
      }
    }
  }
  if (suite.nativeCascade) {
    const root = ordered.find((r) => r.id === suite.nativeCascade);
    const links = root && commands.find((c) => c.code === root.remove.code)?.cascadeDelete;
    if (
      root &&
      get('models').find((m) => m.code === root.model)?.extension?.softDelete !== false &&
      links?.length
    )
      throw Error('Native cascade requires explicit hard delete on the fixture parent');
    if (!links?.length) throw Error('Missing native cascade declaration');
    native.push(root.id);
    descendants(root.id, links);
    if (native.some((id) => tree.has(id) || id === suite.unrelated))
      throw Error('Overlapping cleanup controls');
  }
  const grants = Object.fromEntries(
    roles.map((role) => [role.code, [...permissions].filter((p) => role.permissions.includes(p))]),
  );
  const plan = {
    grants,
    native,
    plugin: plugin.manifest.pluginId,
    version: plugin.manifest.version,
    roles: suite.roles,
    rows: ordered,
    checks: suite.checks,
    tree: [...tree],
    control: suite.unrelated,
  };
  const files = new BusinessTests();
  const json = JSON.stringify(plan, null, 2);
  files.set('suite.json', json + '\n');
  files.set(
    'create.test.mjs',
    'const suite=JSON.parse(' +
      JSON.stringify(json) +
      ');\n' +
      readFileSync(new URL('../../templates/business.mjs', import.meta.url), 'utf8'),
  );
  return files;
}
