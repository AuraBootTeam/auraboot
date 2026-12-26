import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
// Derive edition from a live backend capability, independently of the requested profile.
let receipt: string | undefined;
test.beforeEach(async ({ request }, info) => {
  const run = process.env.REPORT_JOURNEY_RUN;
  if (!run) return;
  if (!receipt) {
    const res = await request.get('/api/report-definitions/quality/rules');
    expect(res.ok()).toBe(true);
    const flag = (await res.json()).data.editable;
    expect(typeof flag).toBe('boolean');
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const build = createHash('sha256')
      .update(readFileSync(process.env.REPORT_JOURNEY_ARTIFACT!))
      .digest('hex');
    receipt = JSON.stringify({ edition: flag ? 'enterprise' : 'oss', commit, build, run });
  }
  info.annotations.push({ type: 'report-run', description: receipt });
});

test.beforeEach(async ({ page }, info) => {
  if (process.env.REPORT_F08 !== '1') return;
  const record = (method: string, url: string, status: number) => {
    const path = new URL(url).pathname.split('/').slice(1, 3);
    const category = path[0] === 'api' && /^[a-z-]+$/.test(path[1]) ? path[1] : 'other';
    info.annotations.push({
      type: 'report-http',
      description: JSON.stringify({ method, category, status }),
    });
  };
  page.on('requestfailed', (r) => record(r.method(), r.url(), 0));
  page.on('response', (r) => {
    if (r.status() >= 400) record(r.request().method(), r.url(), r.status());
  });
});
