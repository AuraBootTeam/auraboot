import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import type { measureReportCost } from './report-cost';
import { token, release, read, checksum, download, workbook } from './report-output-c05';

// Observe actual browser inputs within one task segment. Never collect field
// values, DOM labels, coordinates, user identities or background HTTP traffic.
export async function beginSegment(page: Page, name: string) {
  if (process.env.REPORT_E08 !== '1') return async () => {};
  const meter = await page.evaluateHandle(() => {
    const counts = { pointer: 0, edit: 0 };
    const edits = new Set<EventTarget>();
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    document.addEventListener('pointerdown', () => counts.pointer++, options);
    document.addEventListener(
      'input',
      (e) => {
        if (
          e.target instanceof HTMLInputElement &&
          ['checkbox', 'radio', 'file'].includes(e.target.type)
        )
          return;
        if (e.target && !edits.has(e.target)) {
          edits.add(e.target);
          counts.edit++;
        }
      },
      options,
    );
    return { controller, counts };
  });
  const start = performance.now();
  return async () => {
    const ms = performance.now() - start;
    const counts = await meter.evaluate((m) => {
      m.controller.abort();
      return m.counts;
    });
    await meter.dispose();
    expect(counts.pointer + counts.edit).toBeGreaterThan(0);
    test.info().annotations.push({
      type: 'report-ux',
      description: JSON.stringify({ name, ms, ...counts }),
    });
    writeFileSync(
      test.info().outputPath('ux-' + name + '.json'),
      JSON.stringify({ name, ms, ...counts }),
    );
  };
}

type Measure = Parameters<Parameters<typeof measureReportCost>[1]>[0];
export async function ladder(
  measure: Measure,
  client: APIRequestContext,
  denied: APIRequestContext,
  pid: string,
) {
  await release(client, pid, 1);
  const library = '/api/report-library';
  const governance = '/api/report-portal/stewards';
  const run = await client.post('/api/report-runs', {
    headers: token(),
    data: { pid, revision: 1, publication: 1, parameters: {} },
  });
  expect([200, 202]).toContain(run.status());
  const runId = (await run.json()).data.runId;
  await expect
    .poll(async () => (await read(client, '/api/report-runs/' + runId)).state, { timeout: 30000 })
    .toBe('SUCCEEDED');
  const path = '/api/report-runs/' + runId + '/exports?format=xlsx';
  const jobs = new Set<string>();
  const expanded = process.env.REPORT_F123 === '1';
  const diagnostics: number[][] = [];
  const exportFile = async () => {
    const submitted = await client.post(path, { headers: token() });
    expect([200, 202]).toContain(submitted.status());
    const job = (await submitted.json()).data.jobId;
    await submitted.dispose();
    expect(job).toBeTruthy();
    expect(jobs.has(job)).toBe(false);
    jobs.add(job);
    const url = '/api/report-jobs/' + job;
    await expect
      .poll(async () => (await read(client, url)).state, { timeout: 30000, intervals: [300, 500] })
      .toBe('SUCCEEDED');
    const start = performance.now();
    const file = await download(client, job);
    const downloaded = performance.now();
    const result = await client.get(url);
    const status = (await result.json()).data;
    const validating = performance.now();
    expect(status.checksum).toBe(checksum(file));
    const output = workbook(file).join(' ');
    expect(output).toContain('Line 24');
    expect(output).toContain('300');
    if (expanded) {
      expect(status.queueMs).toBeGreaterThanOrEqual(0);
      expect(status.processingMs).toBeGreaterThanOrEqual(0);
      diagnostics.push([
        status.queueMs,
        status.processingMs,
        downloaded - start,
        performance.now() - validating,
      ]);
    }
    return result;
  };
  for (const n of [1, 2, 4]) {
    const match = (items: { pid: string }[]) =>
      expect(items.filter((item) => item.pid === pid)).toHaveLength(1);
    if (process.env.REPORT_G05 !== '1') {
      await measure('catalog', () => client.get(library), match, n);
      await measure(
        'stewards',
        () => client.get(governance),
        (items) => {
          expect(items.length).toBeLessThanOrEqual(50);
          expect(items.length).toBeGreaterThan(0);
          expect(new Set(items.map((x: { pid: string }) => x.pid)).size).toBe(items.length);
        },
        n,
      );
    }
    await measure('xlsx', exportFile, (r) => expect(r.runId).toBe(runId), n, expanded ? 30 : 10);
    const forbidden = await Promise.all([
      denied.get(library),
      denied.get(governance),
      denied.post(path, { headers: token() }),
      denied.get('/api/report-artifacts/' + [...jobs].at(-1) + '/content'),
    ]);
    for (const response of forbidden) {
      expect(response.status()).toBe(403);
      expect(await response.text()).not.toContain(pid);
    }
  }
  expect(jobs.size).toBe(expanded ? 231 : 91);
  if (expanded) writeFileSync(test.info().outputPath('stages.json'), JSON.stringify(diagnostics));
}
