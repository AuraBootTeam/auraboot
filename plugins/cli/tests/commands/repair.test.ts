import { afterEach, expect, it } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { repair } from '../../src/commands/repair.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'repair-'));
  roots.push(root);
  const dir = join(root, 'input'), out = join(root, 'output');
  cpSync('../golden-path', dir, { recursive: true });
  const file = join(dir, 'config/pages/gp_task_list.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const args: any = { command: 'gp:create_task', refresh: ['items'] };
  data.blocks.push({ id: 'test', blockType: 'workbench-action-bar', actions: [{ onClick: { action: 'command.execute', args } }] });
  const save = (content: object = data) => writeFileSync(file, JSON.stringify(content));
  return { dir, out, file, data, save, args };
}
it('previews, safely applies and rechecks an action and column projection', () => {
  const { dir, data, save, file } = fixture();
  delete data.blocks.flatMap((b: any) => b.columns ?? []).find((c: any) => c.field === 'gp_task_status').dictCode;
  save();
  const before = readFileSync(file, 'utf8');
  const proposal = repair(dir, false, { dryRun: true });
  expect(proposal.data.patches.map(p => p.op)).toEqual(['move', 'add']);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(repair(dir, false, { safe: true }).data.applied).toBe(true);
  expect(repair(dir, false, {}).data.patches).toEqual([]);
});
it('keeps conflicts and boolean refresh values untouched', () => {
  const { dir, args, file, save } = fixture();
  for (const value of [{ refresh: true }, { refresh: ['a'], reload: ['b'] }]) {
    Object.assign(args, value);
    save();
    const before = readFileSync(file, 'utf8');
    expect(repair(dir, false, { safe: true }).data).toMatchObject({ applied: false, manual: [expect.anything()] });
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
});
it('migrates a wrapped legacy page into a validated copy and rejects future versions', () => {
  const { dir, out, data, file, save } = fixture();
  const { kind, layout, blocks, ...rest } = data;
  delete rest.schemaVersion;
  save({ ...rest, dslSchema: { pageType: kind, layout, blocks, schemaVersion: 3 } });
  const before = readFileSync(file, 'utf8');
  const result = repair(dir, true, { out });
  expect(result.validation.valid, JSON.stringify(result.validation.messages)).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(repair(out, true, {}).data.patches).toEqual([]);
  expect(() => repair(dir, true, { out })).toThrow('new output');
  save({ ...data, schemaVersion: 99 });
  expect(repair(dir, true, { out: out + '2' }).validation.valid).toBe(false);
  expect(existsSync(out + '2')).toBe(false);
});
