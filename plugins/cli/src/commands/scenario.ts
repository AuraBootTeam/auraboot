import { readFileSync } from 'node:fs';
import type { PluginFiles } from '../utils/plugin-loader.js';

// The runner forwards the two scoped identities only for relational checks.
export class RelatedTests extends Map<string, string> {}

type Fixture = {
  model: string;
  code: string;
  permissions: string[];
  fields: { code: string; value?: number | string; length?: number; ref?: string; label?: string }[];
};
export function scenario(plugin: PluginFiles, model: string, browser: boolean, api: boolean) {
  const get = (name: string) => plugin.resourceFiles.get(name) ?? [];
  const commands = get('commands');
  const fields = new Map(get('fields').map((f) => [f.code, f]));
  const states = commands.filter((c) => c.modelCode === model && c.type === 'state_transition');
  const models: Fixture[] = [];
  function create(code: string, stack: string[] = []): Fixture {
    if (stack.includes(code))
      throw new Error('Circular required reference: ' + [...stack, code].join(' -> '));
    const prior = models.find((s) => s.model === code);
    if (prior) return prior;
    const candidates = commands.filter((c) => c.modelCode === code && c.type === 'create');
    if (candidates.length !== 1) throw new Error('Expected one create command for ' + code);
    const cmd = candidates[0];
    const inputs: Fixture['fields'] = [];
    for (const binding of get('bindings').filter((b) => b.modelCode === code)) {
      const f = fields.get(binding.fieldCode);
      if (!f) throw new Error('Missing field ' + binding.fieldCode);
      if (!binding.required && !f.constraints?.required) continue;
      if (!cmd.inputFields?.includes(f.code)) {
        if (f.defaultValue != null || cmd.computedFields?.[f.code] || cmd.autoSetFields?.[f.code]) continue;
        throw new Error('Missing required command input ' + f.code);
      }
      const ref = f.refTarget?.targetModel ?? f.referenceModelCode;
      if (
        f.dataType === 'reference' &&
        ref &&
        (!f.refTarget?.valueField || f.refTarget.valueField === 'pid')
      ) {
        create(ref, [...stack, code]);
        inputs.push({ code: f.code, ref, label: f.refTarget?.targetField });
      } else if (f.dataType === 'text' && (f.constraints?.maxLength ?? 12) >= 6) {
        inputs.push({ code: f.code, length: Math.min(12, f.constraints?.maxLength ?? 12) });
      } else if (['decimal', 'integer', 'number'].includes(f.dataType)) {
        const value = Math.max(f.constraints?.min ?? 1, f.dataType === 'decimal' ? 1.25 : 3);
        if (value > (f.constraints?.max ?? Infinity)) throw new Error('No numeric fixture for ' + f.code);
        inputs.push({ code: f.code, value });
      } else if (f.dictCode) {
        const value = get('dicts').find((d) => d.code === f.dictCode)?.items?.[0]?.value;
        if (value == null) throw new Error('Missing dictionary value ' + f.code);
        inputs.push({ code: f.code, value });
      } else throw new Error('Provide a custom fixture for ' + f.code);
    }
    const fixture = { model: code, code: cmd.code, permissions: cmd.permissions ?? [], fields: inputs };
    models.push(fixture);
    return fixture;
  }
  const parent = create(model);
  const primary = parent.fields.find((f) => f.length)?.code;
  const list = get('pages').find((p) => p.modelCode === model && p.kind === 'list');
  const path = get('menus').find((m) => m.pageKey === list?.pageKey)?.path;
  if (browser && (!primary || !/^\/p\/[\w-]+$/.test(path)))
    throw new Error('Browser scenario requires a text title and list menu.');
  let flow;
  if (states.length) {
    const defaults = commands.find((c) => c.code === parent.code)?.autoSetFields;
    const initialValue = (field: string) =>
      defaults?.[field]?.strategy === 'fixed_value' ? defaults[field].value : fields.get(field)?.defaultValue;
    const starts = states.filter((c) => c.fromStates?.includes(initialValue(c.stateField)));
    if (starts.length !== 1) throw new Error('Expected one transition from the initial state.');
    const submit = starts[0];
    const state = submit?.stateField;
    const initial = initialValue(state);
    const decisions = states.filter((c) => c.stateField === state && c.fromStates?.includes(submit?.toState));
    const reject = decisions.filter((c) => submit.fromStates.includes(c.toState));
    const approve = decisions.filter((c) => !submit.fromStates.includes(c.toState));
    if (
      !submit ||
      !initial ||
      !submit.fromStates?.includes(initial) ||
      reject.length > 1 ||
      approve.length !== 1 ||
      !approve[0].permissions?.length ||
      !submit.permissions?.length
    )
      throw new Error('Expected an unambiguous submit, reject, resubmit and approve state graph.');
    const childRules = submit.validation?.rules?.filter((r: any) => r.type === 'has_children') ?? [];
    const children = childRules.map((r: any) => {
      const child = create(r.childModel);
      const count = Math.max(2, r.minCount ?? 1);
      if (
        !Number.isSafeInteger(count) ||
        count > 20 ||
        !child.fields.some((f) => f.code === r.parentField && f.ref === model)
      )
        throw new Error('Unsupported child relation or count for ' + r.childModel);
      const cmd = commands.find((c) => c.code === child.code);
      const sums = (cmd.sideEffects ?? [])
        .flatMap((s: any) => s.actions ?? [])
        .filter((a: any) => a.type === 'aggregate' && a.targetModel === model)
        .map((a: any) => {
          const factors = cmd.computedFields?.[a.childField]?.match(/^\s*(\w+)\s*\*\s*(\w+)\s*$/);
          if (
            a.function !== 'sum' ||
            a.parentFk !== r.parentField ||
            !factors ||
            !factors
              .slice(1)
              .every((code: string) =>
                child.fields.some((f) => f.code === code && typeof f.value === 'number'),
              )
          )
            throw new Error('Unsupported aggregate for ' + a.parentField);
          return { subtotal: a.childField, total: a.parentField, factors: factors.slice(1) };
        });
      return { model: r.childModel, count, sums };
    });
    if (browser && !list?.blocks?.some((b: any) => b.columns?.some((col: any) => col.field === state)))
      throw new Error('Browser approval checks require a visible state column.');
    const label = get('dicts')
      .find((d) => d.code === fields.get(state)?.dictCode)
      ?.items?.find((i: any) => i.value === approve[0].toState);
    const transition = (c: any) => ({ code: c.code, to: c.toState, permissions: c.permissions ?? [] });
    flow = {
      state,
      initial,
      children,
      submit: transition(submit),
      reject: reject.length ? transition(reject[0]) : undefined,
      approve: transition(approve[0]),
      label: label?.['label:zh-CN'] ?? label?.label ?? approve[0].toState,
    };
  }
  const files = new RelatedTests();
  const template = (file: string) =>
    readFileSync(new URL('../../templates/' + file, import.meta.url), 'utf8');
  const source =
    'const fixture = ' +
    JSON.stringify({ model, models, primary, path, flow }, null, 2) +
    ';\n' +
    template('relations.mjs');
  if (api)
    files.set(
      'create.test.mjs',
      source +
        "\nimport test from 'node:test';\ntest('related records and transitions for ' + fixture.model, async () => { await exercise(); });\n",
    );
  if (browser) {
    files.set('create.spec.mjs', source + template('relations-browser.mjs'));
    files.set('playwright.config.mjs', template('playwright.config.mjs'));
  }
  return files;
}
