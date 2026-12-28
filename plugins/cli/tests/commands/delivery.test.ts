import { it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compare, checkVersion, digest } from '../../src/commands/delivery.js';
import { diagnose, trace } from '../../src/commands/diagnostics.js';
import { renderTests } from '../../src/commands/test-generate.js';
import { loadPlugin } from '../../src/utils/plugin-loader.js';
import { fingerprint } from '../../src/dsl/state.js';

const sample = '../../examples/procurement';
it('classifies destructive, migration and grant changes with composite identities', () => {
  const binding = { modelCode: 'x', fieldCode: 'title' };
  const desired = {
    modelFieldBindings: [binding],
    fields: [{ code: 'title', dataType: 'text' }],
    roles: [{ code: 'ops', permissions: ['read', 'edit'] }],
  };
  const changes = compare(desired, {
    model_field_binding: [binding, { ...binding, fieldCode: 'owner' }],
    field: [{ code: 'title', dataType: 'decimal' }],
    role: [{ code: 'ops', permissions: ['read'] }],
  });
  expect(changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: 'delete', key: 'x/owner' }),
      expect.objectContaining({ action: 'update', risks: ['migration'] }),
      expect.objectContaining({ action: 'update', risks: ['permission-expansion'] }),
    ]),
  );
  expect(() => compare({ modelFieldBindings: [binding, binding] }, {})).toThrow('Ambiguous');
  expect(() => compare({ unknown: [{}] }, {})).toThrow('Cannot verify');
  expect(
    Object.keys(fingerprint(loadPlugin(sample)).resources).filter((k) => k.startsWith('bindings:')),
  ).toHaveLength(12);
});
it('flags removed field limits without treating nullable DTO defaults as drift', () => {
  const field = { code: 'title', constraints: { required: true } };
  const remote = (maxLength: number | null) => ({
    field: [{ code: field.code, constraints: { ...field.constraints, maxLength } }],
  });
  expect(compare({ fields: [field] }, remote(null))).toEqual([]);
  expect(compare({ fields: [field] }, remote(100))).toEqual([
    { type: 'field', key: 'title', action: 'update', fields: ['constraints'], risks: ['migration'] },
  ]);
});
it('pins platform and object content, preserving array order', () => {
  const want = { version: '1.2.0', minPlatformVersion: '1.0.0', maxPlatformVersion: '2.0.0' };
  checkVersion(want, '1.0.0');
  for (const version of [undefined, '0.9.0', 'unknown', '2.0.1'])
    expect(() => checkVersion(want, version)).toThrow('Incompatible');
  expect(() => checkVersion({ ...want, dslVersion: 2 }, '1.0.0')).toThrow('Unsupported');
  expect(digest({ x: 1, y: 2 })).toBe(digest({ y: 2, x: 1 }));
  expect(digest([1, 2])).not.toBe(digest([2, 1]));
});
it('limits trace output to recognized metadata from the requested id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-'));
  const id = 'abcdef1234567890';
  const file = join(dir, 'backend.log');
  try {
    writeFileSync(
      file,
      '[0' +
        id +
        ',ignored] Completed 200\n[' +
        id +
        ',span] Executing command: demo:update secret=hidden\n[' +
        id +
        ',span] failed at phase post_execution: FIELD_WRITE_DENIED\n',
    );
    const receipt = await trace(id, file);
    expect(receipt).toMatchObject({
      commandCode: 'demo:update',
      matchedLines: 2,
      failedPhase: 'post_execution',
      failureCode: 'FIELD_WRITE_DENIED',
    });
    expect(JSON.stringify(receipt)).not.toContain('hidden');
    await expect(trace('../secret', file)).rejects.toThrow('Trace-Id');
    await expect(trace('1111111111111111', file)).rejects.toThrow('not found');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
it('matches page and permission paths and generates related record fixtures', () => {
  const page = diagnose(sample, 'page', 'pofx_supplier_list');
  expect(page.validation.valid).toBe(true);
  expect(page.data.commands).toContainEqual(
    expect.objectContaining({ code: 'pofx:create_supplier', roles: ['pofx_buyer'] }),
  );
  expect(diagnose(sample, 'command', 'pofx:approve_request').data.commands[0].roles).toEqual([
    'pofx_reviewer',
  ]);
  expect(renderTests(sample, {}).size).toBe(3);
  const tests = renderTests(sample, { model: 'pofx_request' });
  for (const name of ['create.test.mjs', 'create.spec.mjs']) {
    for (const code of ['create_supplier', 'create_line', 'approve_request', 'reject_request']) {
      expect(tests.get(name)).toContain('pofx:' + code);
    }
  }
  expect(renderTests(sample, { model: 'pofx_line', api: true }).get('create.test.mjs')).toContain(
    'pofx:create_request',
  );
});

it('rejects cycles, ambiguous approval routes and unsupported arithmetic before running', async () => {
  const { scenario } = await import('../../src/commands/scenario.js');
  const plugin = loadPlugin(sample);
  const fields = plugin.resourceFiles.get('fields')!;
  const cmds = plugin.resourceFiles.get('commands')!;
  const render = () => scenario(plugin, 'pofx_request', false, true);
  const vendor = fields.find((f) => f.code === 'pofx_vendor');
  vendor.refTarget.targetModel = 'pofx_request';
  expect(render).toThrow('Circular required reference');
  vendor.refTarget.targetModel = 'pofx_supplier';
  cmds.push({ ...cmds.find((c) => c.code === 'pofx:approve_request'), code: 'alternative' });
  expect(render).toThrow('unambiguous');
  cmds.pop();
  cmds.find((c) => c.code === 'pofx:create_line').computedFields.pofx_subtotal = 'calculate()';
  expect(render).toThrow('Unsupported aggregate');
});
