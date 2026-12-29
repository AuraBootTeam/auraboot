// Exercise the installed CLI in a clean project without a user session.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const client = process.env.AURA_SKILL_CLIENT ?? 'codex';
assert.ok(['codex', 'claude', 'cursor'].includes(client));
const skillsDir = client === 'codex' ? '.agents' : '.' + client;
const root = mkdtempSync(join(tmpdir(), 'auraboot-consumer-'));
const env = { npm_config_cache: process.env.npm_config_cache, PATH: process.env.PATH, HOME: root, CI: 'true', NO_COLOR: '1' };
function run(cmd, args, status = 0, cwd = root) {
  const result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 180_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, status, [cmd, ...args, result.stdout, result.stderr].join(' '));
  return result.stdout;
}
const cli = join(root, 'node_modules/.bin/aura');
const aura = (...args) => run(cli, args);
const json = (...args) => JSON.parse(aura('--agent-mode', ...args));
const read = path => readFileSync(join(root, path), 'utf8');

try {
  const archive = process.argv[2] ? resolve(process.argv[2]) : join(root,
    JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', root], 0, process.cwd()))[0].filename);
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  run('npm', ['install', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', archive]);
  const skills = ['data-modeling', 'dsl-gitops', 'permissions', 'runtime-ops', 'testing', 'ui-builder', 'workflow']
    .map(name => 'auraboot-' + name);
  // Exercise the installed binary, including nested commands and help exits.
  const routes = [];
  function inspectHelp(path) {
    const help = json(...path, '--help');
    assert.equal(help.command, path.join('.') || 'aura');
    assert.equal(help.ok, true);
    assert.equal(help.exitCode, 0);
    assert.equal(help.schemaVersion, 1);
    routes.push(help.command);
    const commands = help.text.split('\nCommands:\n')[1] ?? '';
    for (const [, name] of commands.matchAll(/^  ([a-z][a-z0-9-]*)[ |]/gm)) {
      if (name !== 'help' && !(path[0] === 'mcp' && name === 'serve')) inspectHelp([...path,name]);
    }
  }
  inspectHelp([]);
  assert.ok(routes.includes('plugin.restore-data') && routes.includes('test.generate') && routes.includes('skills.show'));
  console.log('Machine help verified on ' + routes.length + ' routes');
  const discovery = json('skills', 'find', 'testing');
  assert.ok(discovery.matches.some(m => m.name === 'auraboot-testing' && !m.text));
  const section = json('skills', 'show', 'testing', '--section', 'Design checks');
  assert.ok(section.text.includes('test plan') && !section.text.includes('Live acceptance'));
  assert.equal(json('skills', 'install', '--client', client, '--only', 'testing').installed.length, 1);
  assert.equal(json('skills', 'check', '--client', client).report.filter(r => r.installed).length, 1);
  for (const args of [['login'], ['shell'], ['plugin', 'publish'], ['plugin', 'import'],
    ['skills', 'install', '--only', 'workflow,missing'], ['schema', 'get'], ['ops', 'runs', 'show']]) {
    const refused = JSON.parse(run(cli, ['--json', ...args], 1));
    assert.equal(refused.ok, false);
    assert.ok(refused.errors[0].code);
    assert.equal(refused.exitCode, 1);
  }
  assert.equal(json('skills', 'check', '--client', client).report.filter(r => r.installed).length, 1);
  for (let attempt = 0; attempt < 2; attempt++) {
    aura('skills', 'install', '--client', client);
    const { report } = json('skills', 'check', '--client', client);
    for (const name of skills) {
      assert.ok(report.some(r => r.skill === name && r.installed && r.upToDate), name);
    }
  }
  console.log('S01 PASS: packed CLI and public Skills in a clean project');

  const report = (status, ...args) => {
    const value = JSON.parse(run(cli, ['--agent-mode', ...args], status));
    assert.equal(value.schemaVersion, 1);
    assert.equal(value.command, args.slice(0, 2).join('.'));
    assert.equal(value.ok, status === 0);
    assert.equal(value.errors.length, value.errorCount);
    assert.equal(value.warnings.length, value.warningCount);
    return value;
  };
  assert.ok(report(0, 'schema', 'list').names.includes('block.table'));
  assert.equal(report(0, 'schema', 'get', 'bindingRules').schema.type, 'object');
  assert.equal(report(0, 'schema', 'get', 'command', '--examples').examples[0].type, 'create');
  report(1, 'schema', 'get', 'not-a-contract');
  report(0, 'schema', 'export', '--dir', 'exported');
  report(0, 'plugin', 'init', 'tickets', '--ide', '--plugin-id', 'com.acme.tickets',
    '--namespace', 'tickets', '--display-name', 'Tickets', '--plugin-type', 'config');
  for (const [group, action] of [['plugin', 'init'], ['plugin', 'validate'], ['plugin', 'build'], ['dsl', 'plan']]) {
    assert.equal(report(1, group, action, '--unknown-flag').errors[0].code, 'E-USAGE');
  }
  report(1, 'plugin', 'init', 'tickets');
  report(1, 'plugin', 'init', 'invalid', '--namespace', '!!!');
  report(1, 'plugin', 'validate', 'missing');
  report(1, 'dsl', 'plan', 'missing');
  report(1, 'plugin', 'build', 'missing');
  for (const [skill, type] of [['workflow', 'commands'], ['ui-builder', 'pages']]) {
    const text = read(skillsDir + '/skills/auraboot-' + skill + '/SKILL.md');
    const command = text.match(/`aura dsl scaffold ([^`]+)`/)?.[1];
    assert.equal(command, type + ' <model_code>');
    const args = command.replace('<model_code>', 'tickets_sample').split(' ');
    assert.equal(json('dsl', 'scaffold', ...args, '--dir', 'tickets').ok, true);
  }
  assert.deepEqual(json('dsl', 'diagnose', '--dir', 'tickets').data.messages, []);
  report(0, 'plugin', 'validate', 'tickets', '--strict');
  const procurement = join(process.cwd(), '../../examples/procurement');
  env.AURA_CLI_PROJECT = root;
  env.AURA_CLI_VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version;
  run(process.execPath, [join(procurement, 'check-changes.mjs')]);
  console.log('Procurement change checks passed using the installed package');
  assert.equal(json('test','generate',procurement,'--model','pofx_request','--out','approval').files.length,3);
  assert.ok(read('approval/create.test.mjs').includes('pofx:approve_request'));
  assert.ok(read('approval/create.spec.mjs').includes('pofx:create_supplier'));
  assert.equal(json('schema','get','slaConfigs').name,'slaConfig');
  const generated = json('test','generate','tickets','--api');
  assert.deepEqual(generated.files, ['create.test.mjs']);
  assert.ok(read('.aura-tests/create.test.mjs').includes('tickets:create_sample'));
  report(1,'test','run','tickets','--api');
  writeFileSync(join(root,'.aura-tests/create.test.mjs'), 'changed');
  report(1,'test','run','tickets','--api','--yes');
  report(1,'test','generate','tickets','--api');
  const acceptance = json('test', 'plan', 'tickets');
  assert.equal(acceptance.executed, false);
  assert.ok(acceptance.cases.some(c => c.resource === 'tickets_sample_name' && c.input?.[1] === 201));
  assert.ok(acceptance.cases.some(c => c.resource === 'tickets:create_sample' && Array.isArray(c.input)));
  assert.ok(acceptance.cases.some(c => c.resource === 'tickets_sample_list' && c.input === 'list'));
  const links = JSON.parse(read('tickets/.vscode/settings.json'))['json.schemas'];
  for (const { url } of links) assert.equal(read('tickets/' + url), read('exported/' + url.split('/').at(-1)));
  const path = 'tickets/config/commands.json';
  const original = read(path);
  const commands = JSON.parse(original);
  commands[0].inputFields.push('not_bound');
  writeFileSync(join(root, path), JSON.stringify(commands));
  assert.ok(report(1, 'plugin', 'validate', 'tickets', '--strict').errors.some(e => e.code === 'S-INPUT-BINDING'));
  writeFileSync(join(root, path), original);
  report(0, 'plugin', 'validate', 'tickets', '--strict');
  console.log('S04 consumer: strict command input correction passed');
  const plan = report(0, 'dsl', 'plan', 'tickets');
  assert.equal(plan.hasBaseline, false);
  assert.ok(plan.create.includes('models:tickets_sample'));
  const file = 'tickets/config/pages.json';
  const pages = JSON.parse(read(file));
  const column = pages[0].blocks.flatMap(block => block.columns ?? []).find(col => col.dictCode);
  const expected = column.dictCode;
  delete column.dictCode;
  writeFileSync(join(root, file), JSON.stringify(pages));
  assert.ok(report(1, 'plugin', 'validate', 'tickets').errors.some(e => e.code === 'S-PAGE-TABLE-DICT'));
  assert.match(run(cli, ['plugin', 'import', 'tickets', '--dry-run'], 1), /S-PAGE-TABLE-DICT/);
  column.dictCode = expected;
  const args = { command: 'tickets:create_sample', refresh: true };
  pages[0].blocks.push({ id: 'probe', blockType: 'workbench-action-bar',
    actions: [{ code: 'save', onClick: { action: 'command.execute', args } }] });
  const save = () => writeFileSync(join(root, file), JSON.stringify(pages));
  save();
  const invalid = report(1, 'plugin', 'validate', 'tickets');
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some(e => e.code === 'S-WORKBENCH-ACTION' &&
    e.path.endsWith('/actions/0/onClick/args/refresh') && e.expected === 'reload' &&
    e.agentInstruction.includes('reload')));
  assert.deepEqual(report(1, 'plugin', 'build', 'tickets').errors, invalid.errors);
  assert.ok(!existsSync(join(root, 'tickets/dist')));
  delete args.refresh;
  args.reload = ['tasks'];
  save();
  assert.equal(json('plugin', 'validate', 'tickets').ok, true);
  assert.ok(report(0, 'plugin', 'build', 'tickets').outputFile.endsWith('tickets-1.0.0.json'));
  const bundle = JSON.parse(read('tickets/dist/tickets-1.0.0.json'));
  assert.equal(bundle.pluginId, 'com.acme.tickets');
  assert.deepEqual(json('plugin','impact','tickets','--against','tickets').impacts,[]);
  assert.equal(bundle.version, '1.0.0');
  const permission = bundle.permissions[0].code;
  assert.equal(bundle.menus[0].permissionCode, permission);
  for (const command of bundle.commands) assert.deepEqual(command.permissions, [permission]);
  assert.equal(bundle.pages[0].blocks[0].buttons[0].permissionCode, permission);
  assert.equal(bundle.models[0].code, 'tickets_sample');
  assert.deepEqual(bundle.commands.map(c => c.code).sort(),
    ['tickets:create_sample', 'tickets:delete_sample', 'tickets:update_sample']);
  assert.deepEqual(bundle.pages.map(p => p.kind).sort(), ['detail', 'form', 'list']);
  assert.deepEqual(bundle.pages[0].blocks.at(-1).actions[0].onClick.args, args);
  // Generate only the fixture from source. Run all CLI operations through the installed archive.
  run(process.execPath, ['--input-type=module','-e',
    "import {build} from '../../examples/procurement/build-full.mjs';build(process.argv[1],'awardqa','1.0.0',true)",join(root,'award')],0,process.cwd());
  const awardArgs=['award','--api','--suite','award/award-suite.json','--out','award-tests'];
  assert.ok(json('test','generate',...awardArgs).ok);
  assert.equal(JSON.parse(read('award-tests/suite.json')).rows.length,19);
  assert.ok(read('award-tests/create.test.mjs').includes('AURA_TEST_ACTORS'));
  report(1,'test','run',...awardArgs);
  writeFileSync(join(root,'award-tests/suite.json'),'{}');
  report(1,'test','run',...awardArgs,'--yes');
  console.log('Business suite PASS: packed templates, write guard and stale-plan rejection');
  console.log('S02 PASS: installed Skill commands generated a verified bundle');
  console.log('S03 PASS: invalid argument blocked validation and build, repair succeeded');
} finally {
  rmSync(root, { recursive: true, force: true });
}
