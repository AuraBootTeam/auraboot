// Run serially against an isolated M0 showcase fixture. Do not persist cookies or response bodies.
import { loadavg } from 'node:os';
import { wireSnapshot } from './wire-snapshot.mjs';
import { createRequire } from 'node:module';
import { openSync, closeSync, writeFileSync } from 'node:fs';
import { installHomeReadiness } from './home-readiness.mjs';
import { sqlSnapshot, sqlDelta } from './sql-snapshot.mjs';
import { interactionBudget } from './check-home-budget.mjs';

const { chromium } = createRequire(new URL('../../web-admin/package.json', import.meta.url))('@playwright/test');
const { PERF_WEB_BASE: baseURL, PERF_STORAGE_STATE: storageState, PERF_OUTPUT: output, PERF_WIRE_LOG: meter } = process.env;
const count = Number(process.env.PERF_SAMPLES ?? 22);
if (!meter || !baseURL || !storageState || !output || !process.env.PERF_SQL_DATABASE || !Number.isInteger(count) || count < 20) {
  throw new Error('Set PERF_WIRE_LOG, PERF_WEB_BASE, PERF_STORAGE_STATE, PERF_OUTPUT, PERF_SQL_DATABASE and >=20 samples');
}
const browser = await chromium.launch({ args: ['--no-proxy-server'] });
const samples = [];
const log = openSync(meter, 'r');
try {
  for (let i = 0; i <= count; i++) {
    const sample = {};
    for (const home of [true, false]) {
      const context = await browser.newContext({ baseURL, storageState, locale: 'zh-CN', viewport: { width: 1440, height: 1000 } });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      const taskMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value * 1000;
      let errors = 0, requests, listRequests, api, canceled, before, wire, cpu;
      page.on('pageerror', () => errors++);
      page.on('requestfailed', r => {
        if (r.failure()?.errorText === 'net::ERR_ABORTED') canceled.push(r.resourceType() + (new URL(r.url()).pathname === '/p/showcase_all_fields/new.data' ? '-create-route' : ''));
        else errors++;
      });
      page.on('response', r => { if (r.status() >= 400) errors++; });
      page.on('request', r => {
        requests++;
        const path = new URL(r.url()).pathname;
        if (path.startsWith('/api/')) api++;
        if (path === '/api/dynamic/showcase_all_fields/list') listRequests++;
      });
      async function begin() {
        requests = listRequests = api = 0;
        canceled = [];
        before = sqlSnapshot();
        cpu = await taskMs();
        wire = wireSnapshot(log);
      }
      async function finish(ms) {
        const commits = await page.evaluate(() => window.commits);
        return { ms, commits, requests, listRequests, api, errors, canceled: canceled.length, canceledTypes: canceled, load: loadavg()[0],
          taskMs: await taskMs() - cpu, ...wire(), sql: sqlDelta(before, sqlSnapshot()) };
      }
      if (home) await page.addInitScript(installHomeReadiness);
      await page.addInitScript(home => {
        window.commits = 0;
        window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
          supportsFiber: true, inject: () => 1, onCommitFiberRoot: () => window.commits++,
          onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
        };
        if (home) return;
        new MutationObserver(() => {
          const rows = document.querySelectorAll('[data-testid^="table-row-"]');
          if (rows.length === 20 && rows[0].offsetHeight && rows[0].innerText.trim() &&
              !rows[0].innerText.includes('PERF baseline')) window.readyAt ??= performance.now();
        }).observe(document, { subtree: true, childList: true, characterData: true });
      }, home);
      await begin();
      await page.goto(home ? '/home' : '/p/showcase_all_fields', { waitUntil: 'commit' });
      const ready = await page.waitForFunction(() => window.__perfHome?.ready || window.readyAt);
      // Include late effects and duplicate reads, without charging this observation window to readiness.
      await page.waitForTimeout(home ? 500 : 1000);
      sample[home ? 'home' : 'list'] = {
        ...await finish(await ready.jsonValue()),
        ttfb: await page.evaluate(() => performance.getEntriesByType('navigation')[0].responseStart),
      };
      let first;
      if (!home) for (const op of ['search', 'next', 'previous', 'large', 'form']) {
        await begin();
        await page.evaluate(op => {
          window.commits = 0;
          window.elapsed = null;
          const previous = document.querySelector('[data-testid="table-row-0"]')?.innerText;
          document.addEventListener(op === 'search' ? 'keydown' : op === 'large' ? 'change' : 'click', () => {
            const start = performance.now();
            const observer = new MutationObserver(() => {
              const row = i => document.querySelector('[data-testid="table-row-' + i + '"]');
              if (op === 'form') {
                if (!['#sc_name', '#sc_quantity', '#sc_price', '[data-testid="form-btn-submit"]']
                  .every(selector => document.querySelector(selector)?.offsetHeight)) return;
              } else {
                if ((op === 'next' || op === 'previous') && row(0)?.innerText === previous) return;
                if (!row(0)?.offsetHeight || !row(0).textContent.includes('PERF baseline')) return;
                if (op !== 'large' ? !row(19)?.offsetHeight : !row(0).hasAttribute('data-index') || !row(12)?.offsetHeight) return;
              }
              window.elapsed = performance.now() - start;
              observer.disconnect();
            });
            observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
          }, { capture: true, once: true });
        }, op);
        if (op === 'form') {
          // Observe the router's own reader. Cloning or draining another stream changes cancellation.
          await page.evaluate(() => {
            const fetch = window.fetch;
            const route = window.createRoute = { requests: 0, chunks: 0, eof: false };
            window.fetch = async function (...args) {
              const url = new URL(args[0]?.url ?? args[0], location.href);
              if (url.origin !== location.origin || url.pathname !== '/p/showcase_all_fields/new.data')
                return fetch.apply(this, args);
              route.requests++;
              const response = await fetch.apply(this, args);
              route.status = response.status;
              if (!response.body) return response;
              const pipe = response.body.pipeThrough.bind(response.body);
              response.body.pipeThrough = (...options) => {
                const stream = pipe(...options);
                const getReader = stream.getReader.bind(stream);
                stream.getReader = (...params) => {
                  const reader = getReader(...params);
                  const read = reader.read.bind(reader);
                  reader.read = async (...params) => {
                    const result = await read(...params);
                    if (result.done) route.eof = true;
                    else if (result.value?.length) route.chunks++;
                    return result;
                  };
                  return reader;
                };
                return stream;
              };
              return response;
            };
          });
          const initial = page.waitForResponse(r =>
            new URL(r.url()).pathname === '/api/dynamic/showcase_all_fields_form/page-initial');
          await page.getByTestId('toolbar-btn-create').click();
          if ((await (await initial).json()).code !== '0') throw new Error('Form initialization failed');
          await page.waitForFunction(() => window.elapsed);
          await page.waitForTimeout(850);
          if (!await page.locator('#sc_name').isEditable()) throw new Error('Form not editable');
          sample.form = await finish(await page.evaluate(() => window.elapsed));
          sample.form.editable = true;
          sample.form.route = await page.evaluate(() => window.createRoute);
          continue;
        }
        const response = page.waitForResponse(r => {
          const url = new URL(r.url());
          return url.pathname === '/api/dynamic/showcase_all_fields/list' && url.searchParams.get('keyword') === 'PERF';
        });
        if (op === 'search') {
          const input = page.getByTestId('list-search-input');
          await input.fill('PERF');
          await input.press('Enter');
        } else if (op === 'next') await page.getByTestId('pagination-next').click();
        else if (op === 'previous') await page.getByTestId('pagination-prev').click();
        else await page.getByTestId('pagination-page-size').selectOption('100');
        const data = (await (await response).json()).data;
        if (data.total !== null || !data.hasNext) throw new Error('Expected an uncounted page');
        if (data.records.length !== (op === 'large' ? 100 : 20)) throw new Error('Unexpected response size');
        if (op === 'search') first = new Set(data.records.map(r => r.pid));
        if (op === 'next' && data.records.some(r => first.has(r.pid))) throw new Error('Repeated first page');
        if (op === 'previous' && data.records.some(r => !first.has(r.pid))) throw new Error('Incorrect previous page');
        await page.waitForFunction(() => window.elapsed);
        await page.waitForTimeout(op === 'search' ? 360 : 150);
        if (!(await page.getByTestId('table-row-0').innerText()).includes(data.records[0].sc_name))
          throw new Error('Stale rendered row');
        sample[op] = await finish(await page.evaluate(() => window.elapsed));
      }
      await context.close();
    }
    if (i > 0) samples.push(sample);
    writeFileSync(output, JSON.stringify(samples));
  }
  console.log(interactionBudget(samples));
} finally {
  closeSync(log);
  await browser.close();
}
