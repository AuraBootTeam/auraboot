import { it, expect } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { renderTests } from '../src/commands/test-generate.js';
import { loadPlugin } from '../src/utils/plugin-loader.js';
import { validateStructural } from '../src/validation/structural.js';

function fixture(run: (input: any, generate: () => any, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'award-'));
  try {
    execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      "import {build} from '../../examples/procurement/build-full.mjs'; build(process.argv[1],'pqa','1.0.0',true)",
      dir,
    ]);
    const suite = join(dir, 'award-suite.json');
    const input = JSON.parse(readFileSync(suite, 'utf8'));
    run(
      input,
      () => {
        writeFileSync(suite, JSON.stringify(input));
        return renderTests(dir, { suite, api: true });
      },
      dir,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
it('orders fixtures, compiles graph, controls and role scopes without credentials', () =>
  fixture((input, generate, dir) => {
    const files = generate();
    const plan = JSON.parse(files.get('suite.json'));
    expect(validateStructural(loadPlugin(dir)).valid).toBe(true);
    expect(plan.native).toEqual(['both', 'split2', 'lot3']);
    expect(plan.tree).toEqual(['serial', 'split1', 'lot1', 'lot2']);
    expect(plan.rows.filter((r: any) => r.race.length)).toHaveLength(2);
    expect(plan.rows.find((r: any) => r.id === 'serial').scopes).toEqual(['pqa_quality']);
    expect(plan.rows.filter((r: any) => r.route)).toHaveLength(6);
    expect(generate()).toEqual(files);
    const commands = join(dir, 'config', 'commands.json');
    const data = JSON.parse(readFileSync(commands, 'utf8'));
    data.find((c: any) => c.cascadeDelete).cascadeDelete[0].cascadeDelete[0].parentField = 'invalid';
    writeFileSync(commands, JSON.stringify(data));
    expect(generate).toThrow('Unbound field');
  }));
it('rejects bad changes before writing any test records', () =>
  fixture((input, generate) => {
    const row = (name: string) => input.rows.find((r: any) => r.id === name);
    const original = structuredClone(input);
    const bad = (edit: () => void, reason: string) => {
      edit();
      expect(generate).toThrow(reason);
      Object.assign(input, structuredClone(original));
    };
    bad(() => (row('serial').path = ['pqa:confirm']), 'Unreachable');
    bad(() => (row('serial').values.pqa_bidder = 'paper'), 'Invalid reference');
    bad(() => (row('serial').values.pqa_phase = 'approved'), 'Invalid input');
    bad(() => (row('one').route.rule = 'missing'), 'Invalid numeric routing');
    bad(() => (row('one').typo = true), 'Invalid suite');
    bad(() => row('race').race.pop(), 'two concurrent');
    bad(() => input.roles.pop() && input.roles.splice(2, 1), 'authorized test role');
    bad(() => input.rows.push(row('serial')), 'Duplicate');
    bad(() => (input.unrelated = 'lot1'), 'independent');
    bad(() => (input.nativeCascade = 'serial'), 'Overlapping cleanup');
    bad(() => (input.nativeCascade = 'paper'), 'Missing native');
  }));
