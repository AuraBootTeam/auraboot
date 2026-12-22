import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { DEFAULT_TEST_ACCOUNT } from '../../helpers/test-accounts';
import { loginViaUI } from '../../helpers/auth-fixtures';
import { ensureSidebarExpanded, waitForDynamicPageLoad } from '../helpers';

type ViewportSpec = {
  key: string;
  width: number;
  height: number;
};

type EntrySpec = {
  key: string;
  path: string;
  href?: string;
  assertReady: (page: Page) => Promise<void>;
};

const VIEWPORTS: ViewportSpec[] = [
  { key: 'desktop', width: 1280, height: 900 },
  { key: 'compact', width: 632, height: 900 },
];

const CORE_ENTRIES: EntrySpec[] = [
  {
    key: 'strategy-studio',
    path: '/decision-ops',
    assertReady: async (page) => {
      await expect(page.getByTestId('decisionops-console')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('decision-definition-list')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('main').first()).toContainText(/策略工作台|规则中心/);
    },
  },
  {
    key: 'studio-editor',
    path: '/decision-ops?tab=studio',
    assertReady: async (page) => {
      await expect(page.getByTestId('strategy-studio')).toBeVisible({ timeout: 15_000 });
    },
  },
  {
    key: 'decision-definitions',
    path: '/p/decisionops_definitions',
    assertReady: async (page) => {
      await waitForDynamicPageLoad(page);
      const main = page.locator('main').first();
      await expect(main).toContainText(/决策定义|决策编码/);
      await expect(page.locator('table').first()).toBeVisible({ timeout: 15_000 });
    },
  },
  {
    key: 'decision-tables',
    path: '/p/decisionops_tables',
    assertReady: async (page) => {
      await waitForDynamicPageLoad(page);
      await expect(
        page.getByTestId('decision-table-workbench-block').or(page.locator('table').first()).first(),
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('main').first()).toContainText(/决策表|决策编码/);
    },
  },
  {
    key: 'condition-fragments',
    path: '/p/decisionops_condition_fragments',
    assertReady: async (page) => {
      await waitForDynamicPageLoad(page);
      await expect(page.getByTestId('condition-fragment-library')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('main').first()).toContainText(/条件片段|片段/);
    },
  },
  {
    key: 'event-policies',
    path: '/decision-ops?tab=policies',
    assertReady: async (page) => {
      await expect(page.getByTestId('doc-tab-policies')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('event-policy-list')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('main').first()).toContainText(/事件策略|新建策略/);
    },
  },
  {
    key: 'execution-logs',
    path: '/decision-ops?tab=logs',
    assertReady: async (page) => {
      await expect(page.getByTestId('doc-tab-logs')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('execution-log-trace-block')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('main').first()).toContainText('执行日志');
    },
  },
];

const BPM_ENTRIES: EntrySpec[] = [
  {
    key: 'sla-config',
    path: '/p/sla_config',
    assertReady: async (page) => {
      await waitForDynamicPageLoad(page);
      const main = page.locator('main').first();
      await expect(main).toContainText(/SLA 配置|目标类型|截止模式/);
      await expect(page.locator('table').first()).toBeVisible({ timeout: 15_000 });
    },
  },
  {
    key: 'sla-monitor',
    path: '/bpm/sla-monitor',
    assertReady: async (page) => {
      await expect(page.getByTestId('sla-dashboard-configs')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('sla-dashboard-active-records')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('sla-strategy-chain')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('heading', { name: 'SLA 监控', exact: true })).toBeVisible();
      await expect(page.getByText('实时 SLA 状态概览', { exact: true })).toBeVisible();
    },
  },
  {
    key: 'bpm-process-management',
    path: '/p/bpm_process_management',
    assertReady: async (page) => {
      await waitForDynamicPageLoad(page);
      const main = page.locator('main').first();
      await expect(main).toContainText(/流程标识|流程名称|流程定义/);
      await expect(page.locator('table').first()).toBeVisible({ timeout: 15_000 });
    },
  },
];

// Keep direct legacy pages under test. Only published menus belong in the sidebar.
const coreOnly = process.env.AURA_CORE_ONLY === '1' && !process.env.AURA_BPM_PROJECT_ROOT;
const ENTRIES = coreOnly ? CORE_ENTRIES : [...CORE_ENTRIES, ...BPM_ENTRIES];
const NAV_ENTRIES = ENTRIES.filter(({ key }) => !['studio-editor', 'decision-definitions', 'decision-tables'].includes(key));

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

// Do not rely on the metadata Trace suite having already created a rule.
async function prepareRuleList(page: Page) {
  await page.goto('/decision-ops', { waitUntil: 'domcontentloaded' });
  const empty = page.getByTestId('ddl-empty');
  const list = page.getByTestId('decision-definition-list');
  await expect(empty.or(list)).toBeVisible({ timeout: 15_000 });
  if (await empty.isVisible()) {
    await expect(empty).toHaveText('暂无决策定义');
    const response = await page.request.post('/api/decision/definitions', {
      data: {
        decisionCode: 'ux_entry_' + Date.now(),
        decisionName: '规则中心入口回归',
        description: 'Unpublished rule for the isolated navigation test',
        scopeType: 'GOVERNANCE',
        ownerModule: 'decision',
        enabled: true,
      },
    });
    expect(response.ok()).toBe(true);
    expect(String((await response.json()).code)).toBe('0');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(list).toContainText('规则中心入口回归', { timeout: 15_000 });
  }
  await expect(list).toBeVisible({ timeout: 15_000 });
}

async function assertSidebarContainsRuleCenterEntries(page: Page) {
  await page.goto('/home', { waitUntil: 'domcontentloaded' });
  await ensureSidebarExpanded(page);
  const nav = page.locator('nav, aside, [role="navigation"]').first();
  if (coreOnly) {
    for (const entry of BPM_ENTRIES) {
      await expect(nav.locator(`a[href="${entry.href ?? entry.path}"]`)).toHaveCount(0);
    }
  }
  for (const entry of NAV_ENTRIES) {
    const href = entry.href ?? entry.path;
    await expect(nav.locator(`a[href="${href}"]`).first(), `missing sidebar href ${href}`).toBeAttached({
      timeout: 10_000,
    });
  }
}

async function assertNoFatalOrRawFallback(page: Page, entry: EntrySpec, viewport: ViewportSpec) {
  const body = page.locator('body');
  await expect(body, `${entry.key}/${viewport.key} should not crash`).not.toContainText(
    /Oops|Cannot read properties|TypeError|ReferenceError|Page Unavailable|Access forbidden|Unauthorized/i,
  );
  await expect(body, `${entry.key}/${viewport.key} should not show raw i18n keys`).not.toContainText(
    /\$i18n:|menu\.[a-z0-9_.-]+|model\.[a-z0-9_.-]+\.label/i,
  );
}

async function assertNoPageHorizontalOverflow(page: Page, entry: EntrySpec, viewport: ViewportSpec) {
  const metrics = await page.evaluate(() => ({
    width: window.innerWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  const overflow = Math.max(metrics.documentScrollWidth, metrics.bodyScrollWidth) - metrics.width;
  expect(overflow, `${entry.key}/${viewport.key} page horizontal overflow`).toBeLessThanOrEqual(2);
}

async function captureEntry(page: Page, testInfo: TestInfo, entry: EntrySpec, viewport: ViewportSpec) {
  await page.screenshot({
    path: testInfo.outputPath(`rule-center-main-entry-${entry.key}-${viewport.key}.png`),
    fullPage: true,
  });
}

async function assertSidebarIsInsideViewport(page: Page) {
  await expect
    .poll(
      async () => {
        const box = await page.getByTestId('sidebar').boundingBox();
        return box ? Math.round(box.x) : -999;
      },
      { message: 'compact sidebar should slide into the viewport' },
    )
    .toBeGreaterThanOrEqual(-1);
}

async function clearSidebarCollapsedPreference(page: Page) {
  await page.evaluate(() => {
    localStorage.removeItem('sidebar-collapsed');
  });
}

async function waitForHeaderHydrated(page: Page) {
  await expect(page.locator('header[data-hydrated="true"]')).toBeVisible({ timeout: 15_000 });
}

test('RC-UX-01: rule center main entries stay usable in desktop and compact Chinese layouts @golden', async ({
  page,
}, testInfo) => {
  await loginViaUI(page, DEFAULT_TEST_ACCOUNT.email, DEFAULT_TEST_ACCOUNT.password);
  await expect(page).not.toHaveURL(/\/login(?:$|\?)/);
  // Finish the home redirect and hydrate before starting the next document navigation.
  await waitForHeaderHydrated(page);
  await prepareRuleList(page);
  await assertSidebarContainsRuleCenterEntries(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    for (const entry of ENTRIES) {
      await page.goto(entry.path, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(new RegExp(`${entry.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[?#])`), {
        timeout: 15_000,
      });
      await entry.assertReady(page);
      await assertNoFatalOrRawFallback(page, entry, viewport);
      await assertNoPageHorizontalOverflow(page, entry, viewport);
      await captureEntry(page, testInfo, entry, viewport);
    }
  }
});

test('RC-UX-01: compact shell sidebar exposes rule center entries without horizontal overflow @smoke', async ({
  page,
}, testInfo) => {
  await loginViaUI(page, DEFAULT_TEST_ACCOUNT.email, DEFAULT_TEST_ACCOUNT.password);
  await expect(page).not.toHaveURL(/\/login(?:$|\?)/);
  // Finish the home redirect and hydrate before starting the next document navigation.
  await waitForHeaderHydrated(page);
  await prepareRuleList(page);
  await clearSidebarCollapsedPreference(page);
  await page.setViewportSize({ width: 632, height: 900 });
  await page.goto('/home', { waitUntil: 'domcontentloaded' });
  await waitForHeaderHydrated(page);

  const toggle = page.getByTestId('header-sidebar-toggle');
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('sidebar-mobile-backdrop')).toBeVisible({ timeout: 10_000 });
  await assertSidebarIsInsideViewport(page);

  const sidebar = page.getByTestId('sidebar');
  const strategyStudioLink = sidebar.locator('a[href="/decision-ops"]').first();
  await expect(strategyStudioLink).toBeVisible({ timeout: 10_000 });
  await expect(sidebar).toContainText('规则中心');
  await page.screenshot({
    path: testInfo.outputPath('rule-center-shell-sidebar-compact.png'),
    fullPage: true,
  });

  if (coreOnly) {
    for (const entry of BPM_ENTRIES) {
      await expect(sidebar.locator(`a[href="${entry.href ?? entry.path}"]`)).toHaveCount(0);
    }
  }
  for (const entry of NAV_ENTRIES) {
    const href = entry.href ?? entry.path;
    const link = sidebar.locator(`a[href="${href}"]`).first();
    await expect(link, `missing compact sidebar href ${href}`).toBeAttached({ timeout: 10_000 });
    await link.scrollIntoViewIfNeeded();
    await expect(link, `compact sidebar href ${href} should be visible after scroll`).toBeVisible();
  }

  await strategyStudioLink.click();
  await expect(page).toHaveURL(/\/decision-ops(?:$|[?#])/, { timeout: 15_000 });
  await expect(page.getByTestId('decision-definition-list')).toBeVisible({ timeout: 15_000 });
  await assertNoPageHorizontalOverflow(page, ENTRIES[0], { key: 'compact-shell', width: 632, height: 900 });
});
