import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// Use the same authenticated context as the product suite, with each engine's real user agent.
const source = base.projects?.find((p) => p.name === 'chromium');
if (!source) throw new Error('Use the standard web profile for report output checks');
if (!['oss', 'enterprise'].includes(process.env.REPORT_QUALITY_EDITION ?? ''))
  throw new Error('Specify REPORT_QUALITY_EDITION=oss or enterprise');
if (process.env.REPORT_SNAPSHOT_TEST !== '1' || process.env.REPORT_EXPORT_TEST !== '1')
  throw new Error('Enable the snapshot and export test fixtures');

const access = process.env.REPORT_ACCESS_GATE === '1';
const complex = process.env.REPORT_C05 === '1';
if (access && complex) throw new Error('Select one report gate per invocation');
if (!access && !complex) process.env.REPORT_SEAL_GATE = '1';

export default defineConfig({
  ...base,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  projects: (['chromium', 'firefox', 'webkit'] as const).map((browserName) => ({
    ...source,
    name: browserName,
    dependencies: [],
    testMatch: /designer\/report-(grid|dataset)\.spec\.ts$/,
    grep: complex
      ? / P1 C05 /
      : access
        ? / C03 three reader surfaces /
        : browserName === 'chromium'
          ? / (A02 |A03 |A06 |DA01 |GC08 |R12 compare|PG06 |PG02 |PG03 |PG05 |PG07 )/
          : / A03 (Block|CellGrid) /,
    use: { ...source.use, browserName, defaultBrowserType: browserName, userAgent: undefined },
  })),
});
