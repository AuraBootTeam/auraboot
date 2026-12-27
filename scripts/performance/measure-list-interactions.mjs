// Run serially against an isolated M0 showcase fixture. Do not persist cookies or response bodies.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { installHomeReadiness } from './home-readiness.mjs';
import { sqlSnapshot, sqlDelta } from './sql-snapshot.mjs';
import { interactionBudget } from './check-home-budget.mjs';

const { chromium } = createRequire(new URL('../../web-admin/package.json', import.meta.url))('@playwright/test');
const { PERF_WEB_BASE: baseURL, PERF_STORAGE_STATE: storageState, PERF_OUTPUT: output } = process.env;
const count = Number(process.env.PERF_SAMPLES ?? 22);
if (!baseURL || !storageState || !output || !process.env.PERF_SQL_DATABASE || !Number.isInteger(count) || count < 20) {
  throw new Error('Set PERF_WEB_BASE, PERF_STORAGE_STATE, PERF_OUTPUT, PERF_SQL_DATABASE and >=20 samples');
}
const browser = await chromium.launch({ args: ['--no-proxy-server'] });
const samples = [];
try {
  for (let i = 0; i <= count; i++) {
    const sample = {};
    for (const home of [true, false]) {
      const context = await browser.newContext({ baseURL, storageState, locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      let errors = 0, requests = 0, listRequests = 0;
      page.on('pageerror', () => errors++);
      page.on('response', r => { if (r.status() >= 400) errors++; });
      page.on('request', r => {
        requests++;
        if (new URL(r.url()).pathname === '/api/dynamic/showcase_all_fields/list') listRequests++;
      });
      if (home) await page.addInitScript(installHomeReadiness);
      else await page.addInitScript(() => {
        window.commits = 0;
        window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
          supportsFiber: true, inject: () => 1, onCommitFiberRoot: () => window.commits++,
          onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
        };
        new MutationObserver(() => {
          const rows = document.querySelectorAll('[data-testid^="table-row-"]');
          if (rows.length === 20 && rows[0].offsetHeight && rows[0].innerText.trim() &&
              !rows[0].innerText.includes('PERF baseline')) window.readyAt ??= performance.now();
        }).observe(document, { subtree: true, childList: true, characterData: true });
      });
      let before = sqlSnapshot();
      await page.goto(home ? '/home' : '/p/showcase_all_fields', { waitUntil: 'commit' });
      const ready = await page.waitForFunction(() => window.__perfHome?.ready || window.readyAt);
      // Include late effects and duplicate reads, without charging this observation window to readiness.
      await page.waitForTimeout(home ? 500 : 1000);
      sample[home ? 'home' : 'list'] = { ms: await ready.jsonValue(), requests, errors, sql: sqlDelta(before, sqlSnapshot()) };
      if (!home) for (const op of ['search', 'large']) {
        before = sqlSnapshot();
        requests = listRequests = 0;
        await page.evaluate(op => {
          window.commits = 0;
          window.elapsed = null;
          document.addEventListener(op === 'search' ? 'input' : 'change', () => {
            const start = performance.now();
            const observer = new MutationObserver(() => {
              const row = i => document.querySelector('[data-testid="table-row-' + i + '"]');
              if (!row(0)?.offsetHeight || !row(0).textContent.includes('PERF baseline')) return;
              if (op === 'search' ? !row(19)?.offsetHeight : !row(0).hasAttribute('data-index') || !row(12)?.offsetHeight) return;
              window.elapsed = performance.now() - start;
              observer.disconnect();
            });
            observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
          }, { capture: true, once: true });
        }, op);
        const response = page.waitForResponse(r => {
          const url = new URL(r.url());
          return url.pathname === '/api/dynamic/showcase_all_fields/list' && url.searchParams.get('keyword') === 'PERF';
        });
        if (op === 'search') {
          const input = page.getByTestId('list-search-input');
          await input.fill('PERF');
          await input.press('Enter');
        } else await page.getByTestId('pagination-page-size').selectOption('100');
        const data = (await (await response).json()).data;
        if (data.total !== null || !data.hasNext) throw new Error('Expected an uncounted page');
        if (data.records.length !== (op === 'large' ? 100 : 20)) throw new Error('Unexpected response size');
        await page.waitForFunction(() => window.elapsed);
        await page.waitForTimeout(op === 'search' ? 360 : 150);
        sample[op] = { ...await page.evaluate(() => ({ ms: window.elapsed, commits: window.commits })),
          requests, listRequests, errors, sql: sqlDelta(before, sqlSnapshot()) };
      }
      await context.close();
    }
    if (i > 0) samples.push(sample);
    writeFileSync(output, JSON.stringify(samples));
  }
  console.log(interactionBudget(samples));
} finally {
  await browser.close();
}
