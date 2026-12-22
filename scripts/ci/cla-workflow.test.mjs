import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/cla.yml', import.meta.url), 'utf8'));
const job = workflow.jobs.cla;
const [storage, assistant] = job.steps;

test('an unconfigured signature store cannot yield a successful CLA check', () => {
  assert.equal(storage.env.CONFIGURED, "${{ secrets.CLA_SIGNATURES_TOKEN != '' }}");
  assert.equal(storage['continue-on-error'], undefined);
  assert.equal(storage.if, undefined);
  for (const configured of ['', 'false', 'true']) {
    const result = spawnSync('/bin/sh', ['-c', storage.run], {
      env: { CONFIGURED: configured }, encoding: 'utf8',
    });
    assert.equal(result.status, configured === 'true' ? 0 : 1);
    if (result.status) assert.match(result.stdout, /::error::/);
  }
});

test('CLA runs on PR changes and explicit PR comments only', () => {
  assert.deepEqual(workflow.on.pull_request_target.types, ['opened', 'reopened', 'closed', 'synchronize']);
  assert.deepEqual(workflow.on.issue_comment.types, ['created']);
  assert.match(job.if, /github.event.issue.pull_request != null/);
  assert.match(job.if, /github.event.comment.body == 'recheck'/);
  assert.ok(job.if.includes("github.event.comment.body == '" + assistant.with['custom-pr-sign-comment'].trim() + "'"));
});

test('the privileged job only runs a pinned bot and a static configuration check', () => {
  assert.deepEqual(workflow.permissions, {});
  assert.equal(job.steps.length, 2);
  assert.equal(job.env, undefined);
  assert.doesNotMatch(storage.run, /\$\{\{/);
  assert.match(assistant.uses, /^contributor-assistant\/github-action@[a-f0-9]{40}$/);
  assert.equal(assistant.env.PERSONAL_ACCESS_TOKEN, '${{ secrets.CLA_SIGNATURES_TOKEN }}');
  assert.equal(assistant.with['remote-repository-name'], 'cla-signatures');
  assert.equal(assistant.with['remote-organization-name'], 'AuraBootTeam');
  assert.equal(assistant.with['path-to-signatures'], 'signatures/v1/cla.json');
  assert.equal(assistant.with.allowlist, 'dependabot[bot],renovate[bot],github-actions[bot]');
});

test('review guidance routes mixed PRs to maintainers without automatic individual exemptions', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const policy = read('CLA.md');
  const guide = read('CONTRIBUTING.md');
  const template = read('.github/PULL_REQUEST_TEMPLATE.md');
  assert.match(policy, /^## Who needs to sign$/m);
  assert.match(policy, /company owns the relevant rights and authorizes submission/);
  assert.match(policy, /does not extend to external contributions or third-party material/);
  assert.match(guide, /substantive external contributions, verify a signed CLA/);
  for (const entry of [guide, template]) assert.match(entry, /CLA\.md#who-needs-to-sign/);
  const prompt = assistant.with['custom-notsigned-prcomment'];
  assert.match(prompt, /verify coverage privately/);
  assert.doesNotMatch(prompt, /auto-approved/);
});
