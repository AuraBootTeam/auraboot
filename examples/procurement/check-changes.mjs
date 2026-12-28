// Offline edits in disposable copies. The process is an analysis fixture only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from './build-full.mjs';

const root = mkdtempSync(join(tmpdir(), 'purchase-impact-'));
const run = (args, expected = 0) => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../../plugins/cli/dist/index.js', import.meta.url)), '--json', 'plugin', ...args],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, expected, result.stderr + result.stdout.slice(-300));
  return JSON.parse(result.stdout);
};
try {
  const old = join(root, 'before'),
    next = join(root, 'after');
  for (const dir of [old, next]) build(dir, 'poqa');
  const file = (name) => join(next, 'config', name + '.json');
  const read = (name) => JSON.parse(readFileSync(file(name), 'utf8'));
  const save = (name, value) => writeFileSync(file(name), JSON.stringify(value));
  run(['validate', next, '--strict']);
  const commands = read('commands'),
    computed = commands.find((c) => c.computedFields).computedFields;
  const correct = computed.poqa_subtotal;
  const errors = [];
  for (const [expression, code] of [
    ['poqa_quantity * missing', 'S-FIELD-SCOPE'],
    ['sum(poqa_price)', 'S-EXPRESSION-FUNCTION'],
    ['poqa_quantity * true', 'S-EXPRESSION-TYPE'],
    ['poqa_quantity * null', 'S-EXPRESSION-NULL'],
    ['poqa_quantity *', 'S-EXPRESSION'],
  ]) {
    computed.poqa_subtotal = expression;
    save('commands', commands);
    const issue = run(['validate', next, '--strict'], 1).errors.find((e) => e.code === code);
    assert.match(issue.message, /offset \d+/);
    assert.match(issue.path, /computedFields\/poqa_subtotal$/);
    errors.push(code);
  }
  computed.poqa_subtotal = correct;
  save('commands', commands);
  run(['validate', next, '--strict']);
  const fields = read('fields');
  fields.find((f) => f.code === 'poqa_pay_cents').constraints.min = 1;
  save('fields', fields);
  commands.find((c) => c.code === 'poqa:pay').fromStates = ['pending'];
  save('commands', commands);
  const permissions = read('permissions');
  permissions.find((p) => p.code === 'POQA.request.authorize')['name:en'] = 'Authorize payment';
  save('permissions', permissions);
  const process = [
    {
      key: 'pay_flow',
      designerJson: {
        nodes: [{ id: 'pay', data: { commandCodes: ['poqa:pay', 'poqa:approve_payment'] } }],
        edges: [],
      },
    },
  ];
  save('processes', process);
  writeFileSync(join(old, 'config/processes.json'), JSON.stringify(process));
  const { impacts } = run(['impact', next, '--against', old]);
  assert.equal(impacts.length, 3);
  const verify = (id, target, length = 1) => {
    const via = impacts.find((r) => r.id === id)?.affected.find((a) => a.target === target)?.via;
    assert.ok(via?.length >= length, id + ' -> ' + target);
  };
  verify('field:poqa_pay_cents', 'page:poqa_payment_list');
  verify('field:poqa_pay_cents', 'integration:payment-receiver');
  verify('command:poqa:pay', 'process:pay_flow');
  verify('command:poqa:pay', 'integration:payment-receiver');
  verify('permission:POQA.request.authorize', 'process:pay_flow', 2);
  verify('permission:POQA.request.authorize', 'role:poqa_director');
  verify('permission:POQA.request.authorize', 'page:poqa_request_list');
  verify('permission:POQA.request.authorize', 'command:poqa:approve_payment');
  console.log(JSON.stringify({ errors, changes: impacts.map((r) => [r.id, r.affected.length]) }));
} finally {
  rmSync(root, { recursive: true, force: true });
}
