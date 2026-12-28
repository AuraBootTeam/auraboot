import { it, expect } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from 'ajv';
import { catalog, extendedResources } from '../../src/dsl/contracts.js';
import { validateStructural } from '../../src/validation/structural.js';
import { loadPlugin } from '../../src/utils/plugin-loader.js';
import { buildExtendedManifest, assertImportable } from '../../src/commands/publish.js';

const contracts = catalog();
it.each(extendedResources)('loads, validates and bundles %s', (name, file, key) => {
  const schema = contracts.get(name).schema;
  expect(contracts.get(file).schema).toEqual(schema);
  expect(contracts.get(key).schema).toEqual(schema);
  const sample = schema.examples[0];
  const dir = mkdtempSync(join(tmpdir(), 'extended-'));
  try {
    mkdirSync(join(dir, 'config'));
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({ namespace: 'ext', pluginId: 'org.example.ext', version: '1.0.0' }),
    );
    if (key === 'rules') {
      mkdirSync(join(dir, 'rules'));
      writeFileSync(join(dir, 'rules/check.drl'), 'rule "Check" when then end');
    }
    const path = join(dir, 'config', file + '.json');
    writeFileSync(path, JSON.stringify([sample]));
    const plugin = loadPlugin(dir);
    const result = validateStructural(plugin);
    expect(result.valid, JSON.stringify(result.messages)).toBe(true);
    const output = buildExtendedManifest(plugin);
    expect(output[key]).toHaveLength(1);
    const validate = new Ajv({ strict: false }).compile(schema);
    expect(validate(output[key][0])).toBe(true);
    if (['rules', 'slaConfigs'].includes(key))
      expect(() => assertImportable(output)).not.toThrow();
    const wrong = { ...sample };
    delete wrong[schema.required[0]];
    writeFileSync(path, JSON.stringify([wrong]));
    expect(validateStructural(loadPlugin(dir)).valid).toBe(false);
    expect(validate({ ...sample, [schema.required[0]]: ' ' })).toBe(false);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
it('validates the published SLA package and rejects competing rule sources', () => {
  const data = JSON.parse(
    readFileSync('../project-management/examples/acceptance-workflow.bpm-package.json', 'utf8'),
  );
  const check = new Ajv({ strict: false }).compile(contracts.get('sla').schema);
  expect(data.slaConfigs.length).toBeGreaterThan(0);
  for (const row of data.slaConfigs) expect(check(row), JSON.stringify(check.errors)).toBe(true);
  const rule = new Ajv({ strict: false }).compile(contracts.get('rules').schema);
  expect(rule({ ruleCode: 'abc', ruleContent: 'a', ruleContentFile: 'a.drl' })).toBe(false);
  expect(rule({ ruleCode: 'abc', ruleContentFile: '../bad' })).toBe(false);
});
