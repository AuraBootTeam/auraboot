import { requireRuntimeUrl } from '../../helpers/environments';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { utils as XLSXUtils, write } from 'xlsx';
import { expect, test } from '../../fixtures';
import { FixtureCleanupJournal, immutableQuoteArtifactCleanup, internalQuoteSnapshotCleanup, verifyQuoteFixtureDatabase, type FixtureRow } from './fixture-cleanup';
import { loginViaUI } from '../../helpers/auth-fixtures';
import {
  clickRowActionByLocator,
  ensureSidebarExpanded,
  findRowInPaginatedList,
  waitForDynamicPageLoad,
} from '../helpers';

export type CreatedRows = {
  quoteId: string;
  quoteCode: string;
  rows: Array<{ model: string; pid: string }>;
};

const fixtureJournals = new WeakMap<Page, FixtureCleanupJournal>();

export function fixtureJournal(page: Page): FixtureCleanupJournal {
  let journal = fixtureJournals.get(page);
  if (!journal) {
    const origin = requireRuntimeUrl('base');
    if (!origin) throw new Error('PLAYWRIGHT_BASE_URL is required before fixture creation');
    if (page.url().startsWith('http') && new URL(page.url()).origin !== new URL(origin).origin) {
      throw new Error('Fixture page belongs to a different runtime origin');
    }
    journal = new FixtureCleanupJournal(test.info().outputPath(`fixture-cleanup-${randomUUID()}.json`), origin);
    fixtureJournals.set(page, journal);
  }
  return journal;
}

export function trackFixtureRow(page: Page, rows: CreatedRows['rows'], row: FixtureRow): void {
  fixtureJournal(page).track(row);
  rows.push(row);
}

export async function cleanupTrackedFixtureRows(page: Page): Promise<void> {
  const journal = fixtureJournals.get(page);
  if (journal) await journal.cleanup(page.request);
}

export type DynamicFilter = {
  fieldName: string;
  operator: string;
  value: unknown;
};

export type BomPriceManualReviewSeed = CreatedRows & {
  lineId: string;
  mpn: string;
  suggestedEvidenceId: string;
  failedEvidenceId: string;
};

export type BomPriceYunhanSeed = CreatedRows & {
  lineId: string;
  mpn: string;
  capturedEvidenceId: string;
  unitPrice: number;
  sku: string;
};

export type BomPriceLadderMoqSeed = CreatedRows & {
  // Line whose demand qty spans multiple ladder tiers -> the drawer must show the 阶梯价 tier table.
  ladderLineId: string;
  ladderEvidenceId: string;
  ladderMpn: string;
  // Line whose demand qty is below MOQ -> the drawer must show the 起订提醒 over-buy warning, with
  // the effective spend computed from the MOQ-tier ladder price (not the low-qty unit price).
  moqLineId: string;
  moqEvidenceId: string;
  moqMpn: string;
};

export type BomWorkbenchSeed = CreatedRows & {
  projectId: string;
  taskId: string;
  standardLineId: string;
  directLineId: string;
  rawLineId: string;
  canonicalLineId: string;
  matchResultId: string;
  primaryEvidenceId: string;
  secondaryEvidenceId: string;
  exportRevisionId: string;
  candidateCode: string;
  secondaryCandidateCode: string;
  marker: string;
};

type QuoteLineSeed = {
  sourceRef: string;
  sourceRowNo: number;
  description: string;
  refdes: string;
  mpn: string;
  packageName: string;
  qty: number;
  qtyPerSet?: number;
  itemType?: string;
  unitCost?: number;
  lineCost?: number;
  linePrice?: number;
  smtPoints: number;
  thtPoints: number;
  boardWidthMm?: number;
  boardHeightMm?: number;
  boardAreaMm2?: number;
  gerberParseStatus?: string;
  gerberValidationStatus?: string;
  gerberValidationMessages?: string[];
  gerberInspection?: Record<string, unknown>;
};

export const GERBER_RUNTIME_TOP_FILE_ID = '01KV22CQ7PKX3W50Y7MM575ACK';
export const GERBER_RUNTIME_BOTTOM_FILE_ID = '01KV22CQ7PKX3W50Y7MM575ACM';
export const QUOTE_ROLE_TEST_PASSWORD = 'Test2026x';

export type QuoteRoleUser = {
  key: string;
  email: string;
  displayName: string;
  password: string;
  roleCodes: string[];
};

export type MenuSnapshotItem = {
  code: string;
  path: string;
  permissionCode: string;
  name: string;
};

export type RoleSnapshot = {
  roleCodes: string[];
  permissionCodes: string[];
  menuCodes: string[];
  menuPaths: string[];
  menus: MenuSnapshotItem[];
};

export type CommandProbeResult = {
  status: number;
  body: Record<string, unknown>;
  text: string;
};

export function isTransientViteDynamicImportIssue(text: string): boolean {
  return (
    /Failed to fetch dynamically imported module:\s+https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/app\//i.test(
      text,
    ) ||
    /React Router caught the following error during render.*Failed to fetch dynamically imported module/i.test(
      text,
    )
  );
}

export async function clickSidebarPage(page: Page, href: string, label: RegExp): Promise<void> {
  const nav = page.locator('nav, aside, [role="navigation"]').first();
  const link = nav
    .locator(`a[href="${href}"]`)
    .or(nav.getByRole('link', { name: label }))
    .first();
  await expect(link).toBeVisible({ timeout: 10_000 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await link.scrollIntoViewIfNeeded();
    await link.click();
    const navigated = await page
      .waitForURL((url) => url.pathname === href, { timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    if (navigated) break;
    if (attempt === 1) {
      await expect.poll(() => new URL(page.url()).pathname).toBe(href);
    }
  }
  await waitForDynamicPageLoad(page, 20_000);
  const main = page.locator('main');
  const contentLoaded = await expect(main)
    .toContainText(label, { timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (!contentLoaded) {
    // Fresh Vite runtimes can force a one-time dependency-optimization reload after menu entry.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDynamicPageLoad(page, 20_000);
    await expect(main).toContainText(label, { timeout: 20_000 });
  }
}

export async function openQuoteDetailFromList(page: Page, created: CreatedRows): Promise<void> {
  expect(created.quoteId, 'quote id is required to open quote detail').toBeTruthy();
  expect(created.quoteCode, 'quote code is required to find the quote row').toBeTruthy();

  // A caller already on the list must use its visible row, without repeating the home journey.
  if (new URL(page.url()).pathname !== '/p/qo_quote_common') {
    await page.goto('/dashboards', { waitUntil: 'domcontentloaded' });
    await ensureSidebarExpanded(page);
    await clickSidebarPage(page, '/p/qo_quote_common', /报价单|Quotes/i);
  }

  const row = await findRowInPaginatedList(page, created.quoteCode, 20_000);
  await Promise.all([
    page
      .waitForURL((url) => url.pathname === `/p/qo_quote_common/view/${created.quoteId}`, {
        timeout: 20_000,
      }),
    clickRowActionByLocator(page, row, 'view', '查看'),
  ]);
  await waitForDynamicPageLoad(page, 20_000);
  // Header metadata loads independently from the detail shell. Its arrival can
  // move the tabs after a pointer target was measured, so await this record's header.
  await expect(page.locator('main')).toContainText(created.quoteCode, { timeout: 20_000 });
}

export async function openQuoteCreateFormFromList(page: Page): Promise<void> {
  await page.goto('/dashboards', { waitUntil: 'domcontentloaded' });
  await ensureSidebarExpanded(page);
  await clickSidebarPage(page, '/p/qo_quote_common', /报价单|Quotes/i);

  const createButton = page
    .getByTestId('toolbar-btn-create')
    .or(page.getByRole('button', { name: /新建报价|Create/i }))
    .first();
  await expect(createButton).toBeVisible({ timeout: 20_000 });
  await Promise.all([
    page
      .waitForURL((url) => url.pathname === '/p/qo_quote_common/new', { timeout: 20_000 })
      .catch(() => null),
    createButton.click(),
  ]);
  await waitForDynamicPageLoad(page, 20_000);
}

export async function prepareReviewedCorrectedBomUpload(
  page: Page,
  filePath: string,
): Promise<Locator> {
  const uploadButton = page.getByTestId('toolbar-btn-upload_corrected_bom');
  await expect(uploadButton).toBeVisible({ timeout: 20_000 });
  await uploadButton.click();

  const uploadDialog = page.getByTestId('form-dialog');
  await expect(uploadDialog).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('bom-upload-review-file-corrected_bom_file_id').setInputFiles(filePath);
  await expect(page.getByTestId('bom-upload-review-grid')).toBeVisible({ timeout: 15_000 });
  await expect(uploadDialog.getByTestId('form-dialog-submit')).toBeEnabled();
  return uploadDialog;
}

/** Current public upload journey: quote create form, explicit column review, real files. */
export async function createQuoteFromReviewedBom(page: Page, created: CreatedRows, filePath: string) {
  await openQuoteCreateFormFromList(page);
  for (const [field, model, labelField] of [
    ['qo_quote_crm_account_id', 'crm_account_common', 'crm_acc_name'],
    ['qo_quote_project_id', 'req_requirement_set_pcba_bom', 'bom_project_name'],
  ]) {
    const id = created.rows.find((row) => row.model === model)?.pid;
    expect(id, `fixture ${model}`).toBeTruthy();
    const trigger = page.getByTestId(`select-trigger-${field}`);
    await expect(trigger).toBeVisible();
    await trigger.click();
    const record = await readDynamicRecord(page, model, id!);
    const label = String(record[labelField]);
    expect(record[labelField], `fixture ${model} business label`).toBeTruthy();
    const searched = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === `/api/dynamic/${model}/list` && url.searchParams.get('keyword') === label;
    });
    await trigger.fill(label);
    const response = await searched;
    expect(response.status(), 'reference search uses the scoped model API').toBe(200);
    expect(String((await response.json()).code)).toBe('0');
    await page.locator(`[role="option"][data-value="${id}"]`).first().click();
  }
  const paste = '%FSLAX24Y24*%\n%MOMM*%\n%TF.FileFunction,Paste,Top*%\n%ADD10C,0.600*%\nD10*\nX000000Y000000D03*\nM02*\n';
  for (const [field, file] of [
    ['gerber_source_file', { name: 'review-board.zip', mimeType: 'application/zip',
      buffer: miniZip([{ name: 'board.gtp', content: paste }]) }],
    ['cpl_source_file', { name: 'review-cpl.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Designator,Mid X,Mid Y,Layer\nR1,0,0,Top\n') }],
  ] as const) {
    const pending = page.waitForResponse((r) => r.url().includes('/api/file/upload') && r.request().method() === 'POST');
    await page.getByTestId(`form-field-${field}`).locator('input[type="file"]').first().setInputFiles(file);
    const response = await pending;
    expect(response.ok()).toBe(true);
    expect(String((await response.json()).code)).toBe('0');
  }
  await page.getByTestId('bom-upload-review-file-corrected_bom_file').setInputFiles(filePath);
  await expect(page.getByTestId('bom-upload-review-grid')).toBeVisible();
  await expect(page.getByTestId('form-btn-save')).toBeEnabled();
  const pending = page.waitForResponse((r) => r.url().includes('/api/meta/commands/execute/qo_quote_common:create') && r.request().method() === 'POST');
  await page.getByTestId('form-btn-save').click();
  const response = await pending;
  const request = response.request().postDataJSON();
  const payload = request.payload ?? request.params?.payload;
  expect(payload.bom_selected_columns.length, 'reviewed column roles travel with the create command').toBeGreaterThan(0);
  const body = await response.json();
  expect(response.ok(), JSON.stringify(body)).toBe(true);
  expect(String(body.code), JSON.stringify(body)).toBe('0');
  const id = String(body.data?.data?.recordId ?? body.data?.data?.quoteId ?? '');
  expect(id, 'create command returns persisted quote').toBeTruthy();
  created.quoteId = id;
  fixtureJournal(page).track({ model: 'qo_quote_common', pid: id });
  const record = await readDynamicRecord(page, 'qo_quote_common', id);
  created.quoteCode = String(record.qo_quote_code ?? '');
  expect(created.quoteCode).toBeTruthy();
  return { body, request };
}

const BOM_INTERNAL_FIXTURE_MODELS = [
  'req_requirement_set_pcba_bom',
  'bom_conversion_task_pcba',
  'bom_raw_line_pcba',
  'bom_standard_line_pcba',
  'bom_match_result_pcba',
  'bom_match_evidence',
  'bom_review_decision',
  'bom_export_revision',
];

const MODEL_FIXTURE_ACTIONS = ['read', 'create', 'update', 'delete', 'export', 'import'];

// Data scaffolds deliberately use raw CRUD. This opt-in fixture list is not a product role preset.
export const QUOTE_BOM_FIXTURE_MODELS = [
  ...BOM_INTERNAL_FIXTURE_MODELS,
  'ab_team', 'bom_material_master', 'bom_source_format_profile',
  'crm_account_common', 'crm_contact_common', 'crm_customer_request_pcba_rfq',
  'qo_cost_assumption_common', 'qo_cost_gap_common', 'qo_cost_item_common',
  'qo_cost_scenario_common', 'qo_cost_scenario_tier_common',
  'qo_offline_material_price_common', 'qo_price_evidence_common', 'qo_process_fee_rule_hit_common',
  'qo_quote_common', 'qo_quote_customer_attachment_common', 'qo_quote_line_common',
  'qo_quote_send_audit_common', 'qo_rfq_source_attachment_common',
  'qo_supplier_request_common', 'qo_supplier_request_line_common', 'req_requirement_line_pcba_bom',
];

export function makeQuoteRoleUser(key: string, uid: string, roleCodes: string[]): QuoteRoleUser {
  const normalized = key.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return {
    key,
    email: `e2e-${normalized}-${uid}@e2e.local`,
    displayName: `E2E ${key} ${uid.slice(-8)}`.slice(0, 50),
    password: QUOTE_ROLE_TEST_PASSWORD,
    roleCodes,
  };
}

export async function ensureQuoteRoleUser(page: Page, user: QuoteRoleUser): Promise<void> {
  const resp = await page.request.post('/api/admin/users', {
    data: {
      email: user.email,
      displayName: user.displayName,
      initialPassword: user.password,
      roleCodes: user.roleCodes,
      sendInviteEmail: false,
    },
    timeout: 20_000,
  });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok()) {
    // Fixed smoke accounts keep the gate reproducible on an already-used stack:
    // re-provisioning an existing user is a no-op, not a failure. Role codes are
    // only asserted on the fresh-create path; wrong roles on a reused user
    // surface as functional failures in the permission matrices themselves.
    const text = JSON.stringify(body);
    expect(
      resp.status() === 409 || /already exists|已存在/i.test(text),
      `create role user ${user.key} (${user.email}) HTTP ${resp.status()}: ${text.slice(0, 800)}`,
    ).toBe(true);
    return;
  }

  const assignedRoles = Array.isArray((body as any).data?.assignedRoles)
    ? (body as any).data.assignedRoles.map(String)
    : [];
  for (const roleCode of user.roleCodes) {
    expect(
      assignedRoles,
      `create role user ${user.key} should assign role ${roleCode}; response=${JSON.stringify(body).slice(0, 800)}`,
    ).toContain(roleCode);
  }
}

export async function openQuoteRolePage(
  browser: Browser,
  user: QuoteRoleUser,
): Promise<{ context: BrowserContext; page: Page }> {
  const baseURL = requireRuntimeUrl('base');
  const context = await browser.newContext({
    baseURL,
    locale: 'zh-CN',
    extraHTTPHeaders: { Referer: `${baseURL}/` },
    storageState: { cookies: [], origins: [] },
  });
  const page = await context.newPage();
  await loginViaUI(page, user.email, user.password);
  return { context, page };
}

function extractPermissionCodes(permissions: Record<string, unknown>): string[] {
  const permissionCodes = permissions.permissionCodes;
  if (Array.isArray(permissionCodes)) {
    return permissionCodes.map(String).sort();
  }
  const permissionObjects = permissions.permissions;
  if (Array.isArray(permissionObjects)) {
    return permissionObjects
      .map((permission) => String((permission as Record<string, unknown>).code ?? ''))
      .filter(Boolean)
      .sort();
  }
  return [];
}

function flattenMenuData(items: unknown[]): MenuSnapshotItem[] {
  const result: MenuSnapshotItem[] = [];
  const visit = (menuItems: unknown[]) => {
    for (const item of menuItems) {
      const menu = item as Record<string, unknown>;
      result.push({
        code: String(menu.code ?? ''),
        path: String(menu.path ?? ''),
        permissionCode: String(menu.permissionCode ?? menu.permission_code ?? ''),
        name: String(menu.name ?? ''),
      });
      const children = menu.children ?? menu.submenu;
      if (Array.isArray(children)) {
        visit(children);
      }
    }
  };
  visit(items);
  return result;
}

export async function fetchRoleSnapshot(page: Page): Promise<RoleSnapshot> {
  const meResp = await page.request.get('/api/auth/me', { timeout: 15_000 });
  const meBody = await meResp.json().catch(() => ({}));
  expect(
    meResp.ok(),
    `/api/auth/me HTTP ${meResp.status()}: ${JSON.stringify(meBody).slice(0, 800)}`,
  ).toBe(true);

  const permissions = ((meBody as any).data?.permissions ?? {}) as Record<string, unknown>;
  const roles = Array.isArray(permissions.roles) ? permissions.roles : [];
  const roleCodes = roles
    .map((role) => String((role as Record<string, unknown>).code ?? ''))
    .filter(Boolean)
    .sort();
  const permissionCodes = extractPermissionCodes(permissions);

  const menuResp = await page.request.get('/api/menu/user', { timeout: 15_000 });
  const menuBody = await menuResp.json().catch(() => ({}));
  expect(
    menuResp.ok(),
    `/api/menu/user HTTP ${menuResp.status()}: ${JSON.stringify(menuBody).slice(0, 800)}`,
  ).toBe(true);
  const menuRoot = Array.isArray((menuBody as any).data) ? (menuBody as any).data : [];
  const menus = flattenMenuData(menuRoot);

  return {
    roleCodes,
    permissionCodes,
    menus,
    menuCodes: menus
      .map((menu) => menu.code)
      .filter(Boolean)
      .sort(),
    menuPaths: menus
      .map((menu) => menu.path)
      .filter(Boolean)
      .sort(),
  };
}

function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function probeCommand(
  page: Page,
  commandCode: string,
  payload: Record<string, unknown> = {},
  targetRecordId?: string,
  operationType?: string,
): Promise<CommandProbeResult> {
  const data: Record<string, unknown> = { payload };
  if (targetRecordId) data.targetRecordId = targetRecordId;
  if (operationType) data.operationType = operationType;
  const resp = await page.request.post(
    `/api/meta/commands/execute/${encodeURIComponent(commandCode)}`,
    {
      data,
      timeout: 20_000,
    },
  );
  const text = await resp.text();
  return { status: resp.status(), text, body: parseJsonObject(text) };
}

export function isPermissionDeniedResult(result: CommandProbeResult): boolean {
  const code = String((result.body as any).code ?? (result.body as any).status ?? '');
  if (result.status === 403 || code === '403' || code === '10403') {
    return true;
  }
  return /Access forbidden|Access denied|Forbidden|required permission|permission denied|缺少权限|无权限|没有权限|not authorized/i.test(
    result.text,
  );
}

export async function expectCommandDenied(
  page: Page,
  commandCode: string,
  payload: Record<string, unknown> = {},
  targetRecordId?: string,
  operationType?: string,
): Promise<void> {
  const result = await probeCommand(page, commandCode, payload, targetRecordId, operationType);
  expect(result.status, `${commandCode} must not fail with a server error`).toBeLessThan(500);
  expect(
    isPermissionDeniedResult(result),
    `${commandCode} should be denied, got HTTP ${result.status}: ${result.text.slice(0, 800)}`,
  ).toBe(true);
}

export async function expectCommandNotDenied(
  page: Page,
  commandCode: string,
  payload: Record<string, unknown> = {},
  targetRecordId?: string,
  operationType?: string,
): Promise<CommandProbeResult> {
  const result = await probeCommand(page, commandCode, payload, targetRecordId, operationType);
  expect(result.status, `${commandCode} must not fail with a server error`).toBeLessThan(500);
  expect(
    isPermissionDeniedResult(result),
    `${commandCode} should pass permission gate, got HTTP ${result.status}: ${result.text.slice(0, 800)}`,
  ).toBe(false);
  return result;
}

export async function pollAsyncTaskResult(page: Page, taskCode: string): Promise<Record<string, unknown>> {
  const terminal = new Set(['completed', 'failed', 'cancelled']);
  let resultData: Record<string, unknown> = {};

  await expect
    .poll(
      async () => {
        const resp = await page.request.get(`/api/async-tasks/${encodeURIComponent(taskCode)}`, {
          timeout: 15_000,
        });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok()) {
          return `http:${resp.status()}:${JSON.stringify(body).slice(0, 500)}`;
        }
        const task = ((body as any).data ?? {}) as Record<string, unknown>;
        const status = String(task.status ?? '').toLowerCase();
        if (terminal.has(status)) {
          if (status === 'completed') {
            resultData = ((task as any).resultData ?? {}) as Record<string, unknown>;
            return 'completed';
          }
          return `terminal:${status}:${JSON.stringify(task).slice(0, 800)}`;
        }
        return status || 'pending';
      },
      {
        timeout: 180_000,
        intervals: [1000, 1500, 2000, 3000],
        message: `async task ${taskCode} should complete`,
      },
    )
    .toBe('completed');

  return resultData;
}

export async function executeCommand(
  page: Page,
  commandCode: string,
  payload: Record<string, unknown> = {},
  targetRecordId?: string,
  operationType?: string,
): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = { payload };
  if (targetRecordId) {
    // deployed builds resolve the target via targetRecordPid; keep both for compatibility
    data.targetRecordId = targetRecordId;
    data.targetRecordPid = targetRecordId;
  }
  if (operationType) data.operationType = operationType;
  // Strict CAS contract (#1752): existing-target mutations must carry the
  // expectedVersion observed by the caller. Most command codes prefix their
  // model code, so the current row_version can be resolved automatically.
  const normalizedOperation = (operationType ?? '').toUpperCase();
  if (targetRecordId && (normalizedOperation === 'UPDATE' || normalizedOperation === 'DELETE')) {
    const model = commandCode.split(':')[0];
    if (model && model !== commandCode) {
      // The prefix is only a guess: bom:update_material targets bom_material_master,
      // and reading a guessed-but-wrong model fails closed with a model-permission
      // 403. CAS is opt-in per command (executionConfig.casRequired), so the pre-read
      // is an optimization, not a contract — when it cannot resolve, send the command
      // without expectedVersion and let a structured CAS_VERSION_REQUIRED conflict
      // fail loudly instead of blocking non-CAS commands here.
      const record = await readDynamicRecord(page, model, targetRecordId).catch(() => null);
      const rowVersion = Number(record?.row_version ?? record?.rowVersion);
      if (Number.isFinite(rowVersion)) {
        data.expectedVersion = rowVersion;
      }
    }
  }
  const resp = await page.request.post(`/api/meta/commands/execute/${commandCode}`, {
    data,
    timeout: 30_000,
  });
  const body = await resp.json().catch(() => ({}));
  expect(
    resp.ok(),
    `${commandCode} HTTP ${resp.status()}: ${JSON.stringify(body).slice(0, 500)}`,
  ).toBe(true);
  expect(String((body as any).code), `${commandCode} should return code=0`).toBe('0');
  const commandData = ((body as any).data?.data ?? {}) as Record<string, unknown>;
  if (commandData.async === true && typeof commandData.taskCode === 'string') {
    return pollAsyncTaskResult(page, commandData.taskCode);
  }
  // some handlers return recordPid instead of recordId — normalize so callers can rely on recordId
  if (commandData.recordId === undefined && commandData.recordPid !== undefined) {
    commandData.recordId = commandData.recordPid;
  }
  return commandData;
}

export function yunhanMockControlUrl(): string {
  const controlUrl = String(process.env.YUNHAN_MOCK_CONTROL_URL ?? '').replace(/\/$/, '');
  expect(
    controlUrl,
    'YUNHAN_MOCK_CONTROL_URL is required; release E2E must not consume live Yunhan quota',
  ).toBeTruthy();
  return controlUrl;
}

export async function setYunhanMockScenario(page: Page, scenario: string): Promise<void> {
  const controlUrl = yunhanMockControlUrl();
  const response = await page.request.post(
    `${controlUrl}/__control/scenario/${encodeURIComponent(scenario)}`,
  );
  const body = await response.text();
  expect(
    response.ok(),
    `switch Yunhan mock to ${scenario}: HTTP ${response.status()} ${body}`,
  ).toBe(true);
}

export async function dynamicCreate(
  page: Page,
  model: string,
  data: Record<string, unknown>,
  rows: CreatedRows['rows'],
): Promise<string> {
  fixtureJournal(page);
  if (model === 'qo_price_evidence_common' && !data.qo_pe_quote_id && data.qo_pe_quote_line_id) {
    // Evidence rows must carry the denormalized quote anchor: the record-share row
    // surface (extension.recordShare) grants collaborators visibility through the quote
    // root, and rows created without the anchor stay invisible to them. Read the anchor
    // from the line itself so the value is correct regardless of seeding order.
    const lineResp = await page.request.get(`/api/dynamic/qo_quote_line_common/${data.qo_pe_quote_line_id}`);
    const lineBody = await lineResp.json().catch(() => ({}));
    const lineRecord = ((lineBody as any).data?.data ?? (lineBody as any).data ?? {}) as Record<string, unknown>;
    const quoteId = lineRecord.qo_ql_quote_id;
    if (quoteId) data.qo_pe_quote_id = String(quoteId);
  }
  const resp = await page.request.post(`/api/dynamic/${model}/create`, {
    data,
    timeout: 15_000,
  });
  const body = await resp.json().catch(() => ({}));
  expect(
    resp.ok(),
    `${model} create HTTP ${resp.status()}: ${JSON.stringify(body).slice(0, 500)}`,
  ).toBe(true);
  const record = ((body as any).data?.data ?? (body as any).data ?? body) as Record<
    string,
    unknown
  >;
  const pid = String(record.pid ?? record.recordId ?? record.id ?? '');
  expect(pid, `${model} create should return pid`).toBeTruthy();
  trackFixtureRow(page, rows, { model, pid });
  return pid;
}

async function createCustomerRequest(
  page: Page,
  data: Record<string, unknown>,
  rows: CreatedRows['rows'],
): Promise<string> {
  fixtureJournal(page);
  const result = await executeCommand(
    page,
    'crm:create_customer_request',
    data,
    undefined,
    'create',
  );
  const pid = String(result.recordId ?? result.recordPid ?? result.pid ?? result.id ?? '');
  expect(pid, 'crm:create_customer_request should return customer request id').toBeTruthy();
  trackFixtureRow(page, rows, { model: 'crm_customer_request_common', pid });
  return pid;
}

function extractRecords(body: unknown): Record<string, unknown>[] {
  const root = body as any;
  const data = root?.data?.data ?? root?.data ?? root;
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (Array.isArray(data?.records)) return data.records as Record<string, unknown>[];
  if (Array.isArray(data?.data)) return data.data as Record<string, unknown>[];
  if (Array.isArray(data?.list)) return data.list as Record<string, unknown>[];
  if (Array.isArray(data?.items)) return data.items as Record<string, unknown>[];
  return [];
}

export async function readDynamicRecord(
  page: Page,
  model: string,
  pid: string,
): Promise<Record<string, unknown>> {
  const resp = await page.request.get(`/api/dynamic/${model}/${pid}`, { timeout: 15_000 });
  const body = await resp.json().catch(() => ({}));
  expect(
    resp.ok(),
    `${model}/${pid} HTTP ${resp.status()}: ${JSON.stringify(body).slice(0, 500)}`,
  ).toBe(true);
  const record = ((body as any).data?.data ?? (body as any).data ?? body) as Record<
    string,
    unknown
  >;
  expect(record?.pid ?? record?.id, `${model}/${pid} should return a record`).toBeTruthy();
  return record;
}

export async function queryDynamicRecords(
  page: Page,
  model: string,
  filters: DynamicFilter[],
  options: { pageSize?: number; timeout?: number } = {},
): Promise<Record<string, unknown>[]> {
  const filtersParam = encodeURIComponent(JSON.stringify(filters));
  const pageSize = options.pageSize ?? 50;
  const resp = await page.request.get(
    `/api/dynamic/${model}/list?pageNum=1&pageSize=${pageSize}&filters=${filtersParam}`,
    { timeout: options.timeout ?? 15_000 },
  );
  const body = await resp.json().catch(() => ({}));
  expect(
    resp.ok(),
    `${model} list HTTP ${resp.status()}: ${JSON.stringify(body).slice(0, 500)}`,
  ).toBe(true);
  expect(String(body.code), `${model} list must succeed before interpreting an empty result`).toBe('0');
  return extractRecords(body);
}

export async function queryNamedDataSourceRecords(
  page: Page,
  queryCode: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  const search = new URLSearchParams({
    datasourceId: `nq:${queryCode}`,
    valueField: 'pid',
    labelField: 'name',
    format: 'records',
  });
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) search.set(key, String(value));
  }

  const resp = await page.request.get(`/api/datasource/list?${search.toString()}`, {
    timeout: 15_000,
  });
  const body = await resp.json().catch(() => ({}));
  expect(
    resp.ok(),
    `${queryCode} datasource HTTP ${resp.status()}: ${JSON.stringify(body).slice(0, 500)}`,
  ).toBe(true);
  expect(String((body as any).code), `${queryCode} datasource should return code=0`).toBe('0');
  return extractRecords(body);
}

/** Remove only this fixture's immutable outputs in its numbered nonproduction database. */
export async function cleanupImmutableQuoteArtifacts(created: CreatedRows) {
  const artifactIds = [...new Set(created.rows.filter(row => row.model === 'ab_document_artifact').map(row => row.pid))];
  if (!artifactIds.length) return { artifactIds, deletedIds: [] as string[] };
  const { client, database } = await openPgClient();
  try {
    const query = immutableQuoteArtifactCleanup(database, created.quoteId, artifactIds);
    await client.query('BEGIN');
    try {
      await verifyQuoteFixtureDatabase(client, database);
      const result = await client.query(query.text, query.values);
      const deletedIds = result.rows.map(row => String(row.pid));
      expect([...deletedIds].sort(), 'Only exact owned quote artifact fixtures may be purged').toEqual([...artifactIds].sort());
      await client.query('COMMIT');
      return { database, quoteId: created.quoteId, artifactIds, deletedIds };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally { await client.end(); }
}

export async function cleanupRows(page: Page, created: CreatedRows): Promise<void> {
  const journal = fixtureJournal(page);
  const rows = [...created.rows];
  if (created.quoteId) {
    rows.push({ model: 'qo_quote_common', pid: created.quoteId });
  }
  for (const row of rows) journal.track(row);
  const snapshots = rows.filter(row => ['qo_bom_import_row_common', 'qo_bom_import_common'].includes(row.model));
  if (snapshots.length) {
    const { client, database } = await openPgClient();
    try {
      await client.query('BEGIN');
      try {
        await verifyQuoteFixtureDatabase(client, database);
        // Purge rows before their import headers, independently of fixture insertion order.
        for (const row of [...snapshots].sort((a, b) =>
          Number(a.model === 'qo_bom_import_common') - Number(b.model === 'qo_bom_import_common'))) {
          const query = internalQuoteSnapshotCleanup(database, created.quoteId, row);
          await client.query(query.text, query.values);
          const remaining = await client.query(query.absenceText, [row.pid]);
          expect(remaining.rows, 'Exact internal fixture must be absent; foreign quote/tenant rows are never purged').toHaveLength(0);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally { await client.end(); }
  }
  await journal.cleanup(page.request, rows);
}

async function cleanupAfterSeedFailure(page: Page, created: CreatedRows, original: unknown): Promise<void> {
  try {
    await cleanupRows(page, created);
  } catch (cleanupError) {
    throw new AggregateError([original, cleanupError], 'Fixture creation and cleanup both failed');
  }
}

async function fetchTenantAdminRole(page: Page): Promise<Record<string, unknown>> {
  const resp = await page.request.get('/api/roles?keyword=tenant_admin&pageNum=1&pageSize=50', {
    timeout: 15_000,
  });
  const body = await resp.json().catch(() => ({}));
  expect(
    resp.ok(),
    `tenant_admin role lookup HTTP ${resp.status()}: ${JSON.stringify(body).slice(0, 500)}`,
  ).toBe(true);
  const roles = Array.isArray((body as any).data?.records) ? (body as any).data.records : [];
  const role = roles.find((item: Record<string, unknown>) => item.code === 'tenant_admin');
  expect(
    role,
    `tenant_admin role should exist: ${JSON.stringify(body).slice(0, 800)}`,
  ).toBeTruthy();
  return role as Record<string, unknown>;
}

async function fetchModelPermissionPids(page: Page, modelCodes: string[], actions = MODEL_FIXTURE_ACTIONS, requireRegistered = false): Promise<string[]> {
  const permissions: Array<Record<string, unknown>> = [];
  for (const resourceType of ['model', 'MODEL']) {
    const permissionsResp = await page.request.get(
      `/api/permissions/resource-type/${resourceType}`,
      { timeout: 15_000 },
    );
    const permissionsBody = await permissionsResp.json().catch(() => ({}));
    expect(
      permissionsResp.ok(),
      `${resourceType} permission list HTTP ${permissionsResp.status()}: ${JSON.stringify(permissionsBody).slice(0, 500)}`,
    ).toBe(true);
    if (Array.isArray((permissionsBody as any).data)) {
      permissions.push(...((permissionsBody as any).data as Array<Record<string, unknown>>));
    }
  }
  // Plugin-imported model.<m>.<action> permissions can carry a blank resource_type
  // (permissions.json "type":"API" since plugins R2), so the resource-type scan misses them
  // and a blind create would 422 "already exists". Merge the full permission tree by code.
  const treeResp = await page.request.get('/api/permissions/tree', { timeout: 15_000 });
  const treeBody = await treeResp.json().catch(() => ({}));
  if (treeResp.ok()) {
    const flatten = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(flatten);
        return;
      }
      if (node && typeof node === 'object') {
        const record = node as Record<string, unknown>;
        if (record.code && record.pid) permissions.push(record);
        Object.values(record).forEach((value) => {
          if (value && typeof value === 'object') flatten(value);
        });
      }
    };
    flatten((treeBody as any).data);
  }
  const byCode = new Map(
    permissions
      .map((permission) => [String(permission.code ?? ''), String(permission.pid ?? '')] as const)
      .filter(([code, pid]) => code && pid),
  );

  const out = new Set<string>();
  for (const modelCode of modelCodes) {
    for (const action of actions) {
      const code = `model.${modelCode}.${action}`;
      let pid = byCode.get(code);
      if (requireRegistered) expect(pid, `${code}: fixture permissions must already be registered by model import`).toBeTruthy();
      if (!pid) {
        const createResp = await page.request.post('/api/permissions', {
          data: {
            code,
            name: `E2E ${modelCode} ${action}`,
            description: `E2E fixture permission for ${modelCode}.${action}`,
            resourceType: 'model',
            resourceCode: modelCode,
            action,
            source: 'e2e',
            sourceRef: 'quoteops-bom-workbench-golden',
          },
          timeout: 15_000,
        });
        const createBody = await createResp.json().catch(() => ({}));
        expect(
          createResp.ok(),
          `${code} permission create HTTP ${createResp.status()}: ${JSON.stringify(createBody).slice(0, 500)}`,
        ).toBe(true);
        pid = String((createBody as any).data?.pid ?? '');
        expect(pid, `${code} created permission should expose pid`).toBeTruthy();
        byCode.set(code, pid);
      }
      out.add(pid);
    }
  }
  return [...out];
}

export async function ensureTenantAdminRegisteredPermissions(page: Page, codes: string[]): Promise<void> {
  const treeResponse = await page.request.get('/api/permissions/tree');
  expect(treeResponse.ok(), 'registered permission tree must be readable').toBe(true);
  const tree = await treeResponse.json();
  const byCode = new Map<string, string>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(collect);
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (node.code && node.pid) byCode.set(String(node.code), String(node.pid));
    Object.values(node).forEach(collect);
  };
  collect(tree.data);
  const required = codes.map((code) => {
    expect(byCode.has(code), `${code} must be imported; fixtures cannot invent it`).toBe(true);
    return byCode.get(code)!;
  });
  const role = await fetchTenantAdminRole(page);
  const endpoint = `/api/roles/${encodeURIComponent(String(role.pid))}/permissions`;
  const currentResponse = await page.request.get(endpoint);
  expect(currentResponse.ok()).toBe(true);
  const current = (await currentResponse.json()).data;
  expect(Array.isArray(current)).toBe(true);
  const existing = current.map(String) as string[];
  const missing = required.filter((pid) => !existing.includes(pid));
  if (!missing.length) return;
  const response = await page.request.post(endpoint, { data: [...existing, ...missing] });
  expect(response.ok(), 'prepare the authorized admin fixture through the role API').toBe(true);
  expect(String((await response.json()).code)).toBe('0');
}

export async function ensureTenantAdminModelPermissions(
  page: Page,
  modelCodes: string[] = BOM_INTERNAL_FIXTURE_MODELS,
  actions = MODEL_FIXTURE_ACTIONS,
  requireRegistered = false,
): Promise<void> {
  const role = await fetchTenantAdminRole(page);
  const rolePid = String(role.pid ?? '');
  expect(rolePid, 'tenant_admin role should expose pid').toBeTruthy();

  const currentResp = await page.request.get(
    `/api/roles/${encodeURIComponent(rolePid)}/permissions`,
    {
      timeout: 15_000,
    },
  );
  const currentBody = await currentResp.json().catch(() => ({}));
  expect(
    currentResp.ok(),
    `tenant_admin permission lookup HTTP ${currentResp.status()}: ${JSON.stringify(currentBody).slice(0, 500)}`,
  ).toBe(true);
  const currentPids = Array.isArray((currentBody as any).data)
    ? (currentBody as any).data.map(String)
    : [];
  const currentSet = new Set(currentPids);
  const neededPids = await fetchModelPermissionPids(page, modelCodes, actions, requireRegistered);
  const missing = neededPids.filter((pid) => !currentSet.has(pid));
  if (missing.length === 0) return;

  const assignResp = await page.request.post(
    `/api/roles/${encodeURIComponent(rolePid)}/permissions`,
    {
      data: [...currentPids, ...missing],
      timeout: 20_000,
    },
  );
  const assignBody = await assignResp.json().catch(() => ({}));
  expect(
    assignResp.ok(),
    `tenant_admin permission assignment HTTP ${assignResp.status()}: ${JSON.stringify(assignBody).slice(0, 500)}`,
  ).toBe(true);
}

export function createCorrectedBomWorkbook(filePath: string, thirdMpn = ''): string {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const workbook = XLSXUtils.book_new();
  // Standard BOM shape (matches StandardBomTemplateWriter / ImportCorrectedBomHandler's
  // requireStandardBomFormat): free-form preamble on rows 1-3, the fixed 12-column
  // header on row 4 (index 3), data from row 5. Non-standard uploads are now rejected.
  // Material code -> mpn, 用量 -> qty, 规格描述 -> description via the handler's aliases.
  const worksheet = XLSXUtils.aoa_to_sheet([
    ['Acme PCB Manufacturing Co., Ltd.', '', '', '', '', '', '', '', '', '', '', ''],
    ['型号: E2E', '', '', '', '', '', '', '', '', '', '', ''],
    ['发行日期: 2026-01-01', '', '', '', '', '', '', '', 'PCBA 编码: E2E', '', '', ''],
    [
      '序号',
      '层级',
      '物料编码',
      '物料名称',
      '规格描述',
      '单位',
      '用量',
      '位置',
      '工段',
      '品牌/制造商',
      '原料号',
      '备注',
    ],
    [
      '1',
      '1',
      'RC0603FR-0710KL',
      '10K resistor',
      '10K resistor 0603',
      'pcs',
      7600,
      'R1,R2',
      '',
      '',
      '',
      '',
    ],
    ['2', '1', 'STM32F103C8T6', 'MCU', 'LQFP48 MCU', 'pcs', 200, 'U1', '', '', '', ''],
    ['3', '1', thirdMpn, thirdMpn ? 'MLCC capacitor' : 'missing mpn row', '0603', 'pcs', 10, 'C1', '', '', '', ''],
  ]);
  XLSXUtils.book_append_sheet(workbook, worksheet, 'BOM');
  const bytes = write(workbook, { bookType: 'xlsx', type: 'buffer' });
  writeFileSync(filePath, bytes);
  return filePath;
}

export async function seedQuoteScaffold(
  page: Page,
  marker: string,
  lines: QuoteLineSeed[],
  factoryClass = 'consumer',
): Promise<CreatedRows> {
  fixtureJournal(page);
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  const quoteCode = `QO-E2E-${marker}-${suffix}`;
  const created: CreatedRows = { quoteId: '', quoteCode, rows: [] };

  try {
    const accountResult = await executeCommand(
      page,
      'crm:create_account',
      {
        crm_acc_name: `E2E ${marker} Customer ${suffix}`,
        crm_acc_industry: 'electronics',
        crm_acc_rating: 'A',
      },
      undefined,
      'create',
    );
    const accountId = String(accountResult.recordId ?? accountResult.pid ?? accountResult.id ?? '');
    expect(accountId, 'crm:create_account should return account id').toBeTruthy();
    trackFixtureRow(page, created.rows, { model: 'crm_account_common', pid: accountId });

    const projectId = await dynamicCreate(
      page,
      'req_requirement_set_pcba_bom',
      {
        bom_project_name: `E2E ${marker} Project ${suffix}`,
        bom_project_customer_id: accountId,
        bom_project_quality_level: 'industrial',
        bom_pcba_code: `PCBA-${marker}-${suffix}`,
        bom_project_remark: `Seeded by QuoteOps ${marker} E2E`,
      },
      created.rows,
    );

    const customerRequestId = await createCustomerRequest(
      page,
      {
        crm_cr_title: `E2E ${marker} request ${suffix}`,
        crm_cr_account_id: accountId,
        crm_cr_type: 'pcba_quote',
        crm_cr_priority: 'normal',
        crm_cr_source_channel: 'other',
      },
      created.rows,
    );
    let pcbaRfqId = await dynamicCreate(
      page,
      'crm_customer_request_pcba_rfq',
      {
        crm_crq_code: `PCBA-RFQ-E2E-${marker}-${suffix}`,
        crm_customer_request_id: customerRequestId,
        crm_crq_product_model: `E2E-BOARD-${marker}-${suffix}`,
        crm_crq_board_count: 3,
        crm_crq_board_layer: 4,
        crm_crq_pcba_qty: 3,
        crm_crq_assembly_type: 'SMT',
        crm_crq_delivery_class: 'standard',
        crm_crq_dfm_status: 'pending',
        crm_crq_bom_status: 'pending',
      },
      created.rows,
    );
    const quoteId = await dynamicCreate(
      page,
      'qo_quote_common',
      {
        qo_quote_customer: `E2E ${marker} Customer ${suffix}`,
        qo_quote_code: quoteCode,
        qo_quote_status: 'draft',
        qo_quote_version_no: 1,
        qo_quote_set_count: 1,
        qo_quote_price_factor: 100,
        qo_quote_crm_account_id: accountId,
        qo_quote_project_id: projectId,
        qo_quote_customer_request_id: customerRequestId,
        qo_quote_tax_rate: 0.13,
        qo_quote_factory_class: factoryClass,
        qo_quote_industry: 'pcba',
        // required since the corrected-BOM-at-create contract (#1107); dynamic insert runs
        // no import side effect, so a fixture file id (same pattern as the rsa rows) is enough
        corrected_bom_file: `e2e-corrected-bom-${suffix}`,
      },
      created.rows,
    );
    created.quoteId = quoteId;

    await dynamicCreate(
      page,
      'qo_rfq_source_attachment_common',
      {
        qo_rsa_rfq_id: pcbaRfqId,
        qo_rsa_type: 'raw_bom',
        qo_rsa_filename: `bom-${suffix}.xlsx`,
        qo_rsa_file_id: `e2e-raw-bom-${suffix}`,
        qo_rsa_version_no: 1,
        qo_rsa_parse_status: 'parsed',
        qo_rsa_validation_status: 'passed',
        qo_rsa_uploaded_at: new Date().toISOString(),
      },
      created.rows,
    );
    await dynamicCreate(
      page,
      'qo_rfq_source_attachment_common',
      {
        qo_rsa_rfq_id: pcbaRfqId,
        qo_rsa_type: 'gerber_package',
        qo_rsa_filename: `gerber-${suffix}.zip`,
        qo_rsa_file_id: `e2e-gerber-${suffix}`,
        qo_rsa_version_no: 1,
        qo_rsa_parse_status: 'parsed',
        qo_rsa_validation_status: 'passed',
        qo_rsa_uploaded_at: new Date().toISOString(),
      },
      created.rows,
    );

    for (const line of lines) {
      await dynamicCreate(
        page,
        'qo_quote_line_common',
        {
          qo_ql_quote_id: quoteId,
          qo_ql_item_type: line.itemType ?? 'component',
          qo_ql_source_ref: line.sourceRef,
          qo_ql_source_row_no: line.sourceRowNo,
          qo_ql_description: line.description,
          qo_ql_refdes: line.refdes,
          qo_ql_mpn: line.mpn,
          qo_ql_package: line.packageName,
          qo_ql_qty_per_set: line.qtyPerSet ?? line.qty,
          qo_ql_qty: line.qty,
          qo_ql_unit: 'PCS',
          qo_ql_unit_cost: line.unitCost ?? 0,
          qo_ql_line_cost: line.lineCost ?? 0,
          qo_ql_line_price: line.linePrice ?? 0,
          qo_ql_smt_points: line.smtPoints,
          qo_ql_tht_points: line.thtPoints,
          ...(line.boardWidthMm !== undefined ? { qo_ql_board_width_mm: line.boardWidthMm } : {}),
          ...(line.boardHeightMm !== undefined
            ? { qo_ql_board_height_mm: line.boardHeightMm }
            : {}),
          ...(line.boardAreaMm2 !== undefined ? { qo_ql_board_area_mm2: line.boardAreaMm2 } : {}),
          ...(line.gerberParseStatus ? { qo_ql_gerber_parse_status: line.gerberParseStatus } : {}),
          ...(line.gerberValidationStatus
            ? { qo_ql_gerber_validation_status: line.gerberValidationStatus }
            : {}),
          ...(line.gerberValidationMessages
            ? { qo_ql_gerber_validation_messages: line.gerberValidationMessages }
            : {}),
          ...(line.gerberInspection ? { qo_ql_gerber_inspection: line.gerberInspection } : {}),
          qo_ql_risk: 'ok',
          qo_ql_validation_status: 'confirmed',
        },
        created.rows,
      );
    }

    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

/**
 * A non-standard / templateless customer BOM: header on row 1 (index 0), arbitrary column order and
 * Chinese names — NOT the fixed 12-column standard deliverable. The upload entry auto-detects this as
 * a "quick" import (qo_bi_source_mode='quick'), captures the raw columns for the Yunhan upload-bom lane
 * (qo_bi_raw_head / qo_bir_raw_cells), and parses lines via header-scan + Chinese-alias detection.
 * The first row mirrors the reported edge case: package is blank, while the description contains a
 * standalone 0201 token. Process-fee matching must still resolve the fixed-point resistor rule from
 * the combined line content. The remaining rows exercise real Yunhan upload-bom lookup results.
 *
 * <p><b>The leading unnamed, entirely empty column is load-bearing, not sloppiness.</b> Real exported
 * customer BOMs routinely carry one (a spacer or a dropped index column), and Yunhan rejects the
 * <em>whole</em> upload with `203001103 生成bom失败` if any `excel_head` entry is blank — verified
 * against the live API on 2026-07-22, where an 83-line quote consequently got no prices at all while
 * this golden stayed green, because the fixture's every column happened to be named. The client
 * sanitises such columns before upload; keeping one here is what makes that sanitisation falsifiable
 * (remove it from the client and the Yunhan evidence assertions below go red).
 */
export function createNonStandardBomWorkbook(filePath: string, mpnSuffix = ''): string {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const workbook = XLSXUtils.book_new();
  const worksheet = XLSXUtils.aoa_to_sheet([
    ['', '位号', '规格描述', '封装', '数量', '品牌', '料号'],
    ['', 'R1,R2,R3', '240Ω ±1% 1/20W 0201', '', 3, '', `WMF2400TEE${mpnSuffix}`],
    ['', 'R4,R5', '10kΩ ±1% 贴片电阻', '0603', 2, 'YAGEO', `RC0603FR-0710KL${mpnSuffix}`],
    ['', 'C1', '0.1uF 50V X7R 贴片电容', '0603', 1, 'SAMSUNG', `CL10B104KB8NNNC${mpnSuffix}`],
    ['', 'D1', '开关二极管', 'SOD-123', 10, 'MDD', `1N4148W${mpnSuffix}`],
  ]);
  XLSXUtils.book_append_sheet(workbook, worksheet, 'BOM');
  const bytes = write(workbook, { bookType: 'xlsx', type: 'buffer' });
  writeFileSync(filePath, bytes);
  return filePath;
}

export async function seedQuoteForCorrectedBomUpload(page: Page): Promise<CreatedRows> {
  return seedQuoteScaffold(page, 'CBOM', [], 'consumer');
}

export async function openPgClient(): Promise<{ client: import('pg').Client; database: string }> {
  const { Client } = await import('pg');
  // The Quote/BOM golden stack DB is exposed via POSTGRES_* (runtime env file, sourced by
  // the gate runner); fall back to the standard libpq PG* vars. The PG_HOST/PG_PORT/PG_USER/
  // PG_DB/PGPASSWORD env-contract vars are intentionally NOT read here (test-env-lint owns them).
  const host = process.env.POSTGRES_HOST ?? process.env.PGHOST ?? '127.0.0.1';
  const port = Number(process.env.POSTGRES_PORT ?? process.env.PGPORT ?? '5432');
  const database = process.env.POSTGRES_DB ?? process.env.PGDATABASE;
  if (!database) {
    // Never default to the shared aura_boot DB: this helper runs UPDATE ... SET created_by,
    // and pointing it at the shared canonical DB could clobber a concurrent session's data.
    // The gate runner exports POSTGRES_DB from the runtime env file; standalone runs must too.
    throw new Error(
      'openPgClient: set POSTGRES_DB / PGDATABASE to the golden-stack DB ' +
        '(refusing to fall back to the shared aura_boot DB for an owner-reassign UPDATE).',
    );
  }
  const user = process.env.POSTGRES_USER ?? process.env.PGUSER ?? process.env.USER ?? 'auraboot';
  const password = process.env.POSTGRES_PASSWORD ?? process.env.PG_PASSWORD;
  const client = new Client({ host, port, database, user, password });
  await client.connect();
  return { client, database };
}

/**
 * Reassign `created_by` (owner) of specific dynamic records to a target user, by email.
 *
 * Golden-only seed helper. The platform intentionally never lets you set `created_by` via
 * API (system audit field), so seeding a *self-scoped* fixture for a non-admin role requires
 * a direct owner rewrite on the physical `mt_<model>` table. Direct SQL is authorized for
 * golden seed data (coordinator 2026-07-04). Throws loudly if the PG connection is wrong or
 * the update touches ≠1 row, so a misconfigured stack fails HERE (clear message) instead of
 * later as a confusing "role cannot see its own seeded task".
 */
export async function reassignRecordOwnerByEmail(
  targets: Array<{ model: string; pid: string }>,
  ownerEmail: string,
): Promise<void> {
  const { client, database } = await openPgClient();
  try {
    const uid = await client.query('SELECT id FROM ab_user WHERE email = $1 ORDER BY id LIMIT 1', [
      ownerEmail,
    ]);
    const ownerId = uid.rows[0]?.id;
    if (!ownerId) {
      throw new Error(
        `reassignRecordOwnerByEmail: no ab_user for email ${ownerEmail} (db=${database})`,
      );
    }
    for (const { model, pid } of targets) {
      if (!/^[a-z0-9_]+$/.test(model)) {
        throw new Error(`reassignRecordOwnerByEmail: unsafe model name ${model}`);
      }
      const res = await client.query(`UPDATE mt_${model} SET created_by = $1 WHERE pid = $2`, [
        ownerId,
        pid,
      ]);
      if (res.rowCount !== 1) {
        throw new Error(
          `reassignRecordOwnerByEmail: expected 1 updated row of mt_${model} pid=${pid}, got ${res.rowCount} ` +
            `— is PG pointed at the golden stack DB? (db=${database})`,
        );
      }
    }
  } finally {
    await client.end();
  }
}

export async function seedBomWorkbench(
  page: Page,
  opts: { ownerEmail?: string; candidateCodes?: [string, string] } = {},
): Promise<BomWorkbenchSeed> {
  fixtureJournal(page);
  await ensureTenantAdminModelPermissions(page);
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  const marker = `E2E-BOM-${suffix}`;
  const created = {
    quoteId: '',
    quoteCode: '',
    rows: [],
    projectId: '',
    taskId: '',
    standardLineId: '',
    directLineId: '',
    rawLineId: '',
    canonicalLineId: '',
    matchResultId: '',
    primaryEvidenceId: '',
    secondaryEvidenceId: '',
    exportRevisionId: '',
    candidateCode: opts.candidateCodes?.[0] ?? `E2E-R-10K-A-${suffix}`,
    secondaryCandidateCode: opts.candidateCodes?.[1] ?? `E2E-R-10K-B-${suffix}`,
    marker,
  } as BomWorkbenchSeed;

  try {
    for (const [code, brand, mpn] of [
      [created.candidateCode, 'Yageo', 'RC0603FR-0710KL'],
      [created.secondaryCandidateCode, 'UniOhm', '0603WAF1002T5E'],
    ]) {
      const existing = await queryDynamicRecords(page, 'bom_material_master', [
        { fieldName: 'bom_mm_material_code', operator: 'EQ', value: code },
      ]);
      if (existing.length > 0) {
        expect(existing).toHaveLength(1);
        expect(existing[0].bom_mm_enabled, `material ${code} must be enabled`).toBe(true);
        continue;
      }
      await executeCommand(page, 'bom:create_material', {
        bom_mm_material_code: code, bom_mm_material_name: '贴片电阻',
        bom_mm_spec_model: '10K 1% 0603', bom_mm_category: 'resistor',
        bom_mm_package: '0603', bom_mm_brand: brand, bom_mm_mpn: mpn,
        bom_mm_unit: 'PCS', bom_mm_enabled: true,
      });
      const persisted = await queryDynamicRecords(page, 'bom_material_master', [
        { fieldName: 'bom_mm_material_code', operator: 'EQ', value: code },
      ]);
      expect(persisted, `candidate ${code} must have a persisted master record`).toHaveLength(1);
      expect(persisted[0].bom_mm_enabled).toBe(true);
      trackFixtureRow(page, created.rows, { model: 'bom_material_master', pid: String(persisted[0].pid) });
    }
    const accountResult = await executeCommand(
      page,
      'crm:create_account',
      {
        crm_acc_name: `${marker} customer`,
        crm_acc_industry: 'electronics',
        crm_acc_rating: 'A',
      },
      undefined,
      'create',
    );
    const accountId = String(accountResult.recordId ?? accountResult.pid ?? accountResult.id ?? '');
    expect(accountId, 'crm:create_account should return account id').toBeTruthy();
    trackFixtureRow(page, created.rows, { model: 'crm_account_common', pid: accountId });

    created.projectId = await dynamicCreate(
      page,
      'req_requirement_set_pcba_bom',
      {
        bom_project_name: `${marker} project`,
        bom_project_customer_id: accountId,
        bom_project_quality_level: 'industrial',
        bom_pcba_code: `PCBA-${suffix}`,
        bom_project_remark: 'Seeded by QuoteOps BOM workbench golden E2E',
      },
      created.rows,
    );

    created.taskId = await dynamicCreate(
      page,
      'bom_conversion_task_pcba',
      {
        bom_task_no: `TASK-${suffix}`,
        bom_task_customer_id: accountId,
        bom_task_project_id: created.projectId,
        bom_task_source_package: 'quoteops-e2e',
        bom_task_source_model: 'req_requirement_set_pcba_bom',
        bom_task_source_id: created.projectId,
        bom_task_raw_file_id: `raw-${suffix}`,
        bom_task_raw_filename: `${marker}-raw.xlsx`,
        bom_task_status: 'completed',
        bom_task_completed_at: new Date().toISOString(),
        bom_task_total_rows: 2,
        bom_task_valid_rows: 2,
        bom_task_green_count: 1,
        bom_task_yellow_count: 1,
        bom_task_red_count: 0,
        bom_task_reason_breakdown: JSON.stringify({ match_multi_candidate: 1 }),
        bom_task_export_file_id: `export-${suffix}-r1`,
        bom_task_export_filename: `${marker}-standard-bom-r1.xlsx`,
        bom_task_edited_after_completion: false,
        bom_task_edit_count: 0,
      },
      created.rows,
    );

    created.rawLineId = await dynamicCreate(
      page,
      'bom_raw_line_pcba',
      {
        bom_raw_task_id: created.taskId,
        bom_raw_row_no: 1,
        bom_raw_material_name: '10K resistor raw',
        bom_raw_spec: '10K 1% 0603',
        bom_raw_package: '0603',
        bom_raw_mpn: 'RC0603FR-0710KL',
        bom_raw_refdes: 'R1,R2',
        bom_raw_qty: '2',
        bom_raw_visibility_status: 'committed',
        bom_raw_extra_columns_json: JSON.stringify({
          __parse_evidence: {
            profileCode: 'E2E_PROFILE',
            composition: { matchRule: 'mpn+spec' },
            llm: { confidence: 0, decision: { reason: 'not invoked in deterministic E2E' } },
          },
        }),
      },
      created.rows,
    );

    created.standardLineId = await dynamicCreate(
      page,
      'bom_standard_line_pcba',
      {
        bom_std_task_id: created.taskId,
        bom_std_row_no: 1,
        bom_std_raw_row_no: 1,
        bom_std_category: 'resistor',
        bom_std_material_code: '',
        bom_std_material_name: '10K resistor canonical',
        bom_std_spec: '10K 1% 0603',
        bom_std_package: '0603',
        bom_std_brand: 'Yageo',
        bom_std_mpn: 'RC0603FR-0710KL',
        bom_std_refdes: 'R1,R2',
        bom_std_qty: 2,
        bom_std_unit: 'PCS',
        bom_std_reason_code: 'match_multi_candidate',
        bom_std_candidate_codes: `${created.candidateCode},${created.secondaryCandidateCode}`,
        bom_std_manual_confirmed: false,
        bom_std_raw_hash: `raw-hash-${suffix}-1`,
        bom_std_exclusion_status: 'active',
        bom_std_visibility_status: 'committed',
      },
      created.rows,
    );

    // V3 deliberately projects the standard and canonical rows with one shared PID.
    // Confirmation writes an append-only decision and updates both projections, so the
    // browser fixture must reproduce that real conversion invariant instead of seeding
    // only the legacy standard row.
    created.canonicalLineId = await dynamicCreate(
      page,
      'req_requirement_line_pcba_bom',
      {
        pid: created.standardLineId,
        bom_cl_task_id: created.taskId,
        bom_cl_line_no: 1,
        bom_cl_level: 1,
        bom_cl_line_type: 'component',
        bom_cl_current_standard_code: '',
        bom_cl_material_name: '10K resistor canonical',
        bom_cl_display_spec: '10K 1% 0603',
        bom_cl_match_spec: '10K 1% 0603',
        bom_cl_unit: 'PCS',
        bom_cl_qty: 2,
        bom_cl_refdes: 'R1,R2',
        bom_cl_brand: 'Yageo',
        bom_cl_mpn: 'RC0603FR-0710KL',
        bom_cl_category: 'resistor',
        bom_cl_review_status: 'pending',
        bom_cl_review_tone: 'yellow',
        bom_cl_reason_code: 'match_multi_candidate',
        bom_cl_projection_version: 1,
        bom_cl_visibility_status: 'committed',
      },
      created.rows,
    );
    expect(created.canonicalLineId).toBe(created.standardLineId);

    created.directLineId = await dynamicCreate(
      page,
      'bom_standard_line_pcba',
      {
        bom_std_task_id: created.taskId,
        bom_std_row_no: 2,
        bom_std_raw_row_no: 2,
        bom_std_category: 'ic',
        bom_std_material_code: `E2E-U1-${suffix}`,
        bom_std_material_name: 'MCU direct copy',
        bom_std_spec: 'LQFP48',
        bom_std_package: 'LQFP48',
        bom_std_mpn: 'STM32F103C8T6',
        bom_std_refdes: 'U1',
        bom_std_qty: 1,
        bom_std_unit: 'PCS',
        bom_std_reason_code: 'direct_copy',
        bom_std_manual_confirmed: false,
        bom_std_raw_hash: `raw-hash-${suffix}-2`,
        bom_std_exclusion_status: 'active',
        bom_std_visibility_status: 'committed',
      },
      created.rows,
    );

    created.matchResultId = await dynamicCreate(
      page,
      'bom_match_result_pcba',
      {
        bom_mr_task_id: created.taskId,
        bom_mr_std_item_id: created.standardLineId,
        bom_mr_status_color: 'yellow',
        bom_mr_reason: '同规格存在多个候选物料，需人工确认',
        bom_mr_match_source: 'item_master',
        bom_mr_visibility_status: 'committed',
      },
      created.rows,
    );

    await dynamicCreate(
      page,
      'bom_match_result_pcba',
      {
        bom_mr_task_id: created.taskId,
        bom_mr_std_item_id: created.directLineId,
        bom_mr_status_color: 'green',
        bom_mr_reason: '100% 直接复制',
        bom_mr_match_source: 'direct_copy',
        bom_mr_visibility_status: 'committed',
      },
      created.rows,
    );

    created.primaryEvidenceId = await dynamicCreate(
      page,
      'bom_match_evidence',
      {
        bom_me_task_id: created.taskId,
        bom_me_canonical_line_id: created.canonicalLineId,
        bom_me_material_code: created.candidateCode,
        bom_me_candidate_source: 'item_master',
        bom_me_status_color: 'yellow',
        bom_me_score: 0.96,
        bom_me_rank: 1,
        bom_me_reason_code: 'match_multi_candidate',
        bom_me_visibility_status: 'committed',
        bom_me_evidence_json: JSON.stringify({
          source: 'item_master',
          matchSource: 'mpn+spec',
          spec: '10K 1% 0603',
        }),
        bom_me_conflict_json: JSON.stringify({ brand: 'multi-brand same spec' }),
        bom_me_candidate_snapshot_json: JSON.stringify({
          materialName: '10K resistor candidate A',
          specModel: '10K 1% 0603',
          packageCode: '0603',
          brand: 'Yageo',
          mpn: 'RC0603FR-0710KL',
          attributes: { resistance: '10K', tolerance_pct: 0.01 },
        }),
      },
      created.rows,
    );

    created.secondaryEvidenceId = await dynamicCreate(
      page,
      'bom_match_evidence',
      {
        bom_me_task_id: created.taskId,
        bom_me_canonical_line_id: created.canonicalLineId,
        bom_me_material_code: created.secondaryCandidateCode,
        bom_me_candidate_source: 'item_master',
        bom_me_status_color: 'yellow',
        bom_me_score: 0.91,
        bom_me_rank: 2,
        bom_me_reason_code: 'match_multi_candidate',
        bom_me_visibility_status: 'committed',
        bom_me_evidence_json: JSON.stringify({
          source: 'item_master',
          matchSource: 'spec',
          spec: '10K 1% 0603',
        }),
        bom_me_candidate_snapshot_json: JSON.stringify({
          materialName: '10K resistor candidate B',
          specModel: '10K 1% 0603',
          packageCode: '0603',
          brand: 'UniOhm',
          mpn: '0603WAF1002T5E',
          attributes: { resistance: '10K', tolerance_pct: 0.01 },
        }),
      },
      created.rows,
    );

    // Export revisions are internal artifacts of the admitted export command, not public CRUD.
    const exportResult = await executeCommand(page, 'bom:regenerate_export',
      { sourceRecordId: created.taskId }, created.taskId, 'update');
    expect(exportResult.exportFileId, 'seed export must produce a real file').toBeTruthy();
    const revisions = await queryDynamicRecords(page, 'bom_export_revision', [
      { fieldName: 'bom_er_task_id', operator: 'EQ', value: created.taskId },
    ]);
    expect(revisions, 'seed export must persist one controlled revision').toHaveLength(1);
    expect(revisions[0].bom_er_file_id).toBe(exportResult.exportFileId);
    created.exportRevisionId = String(revisions[0].pid);
    // Retain the real immutable export as audit evidence; it has no public deletion capability.

    // Optionally hand ownership of the SELF-scoped records (task + project + account) to a
    // business role so a non-admin (e.g. bom_engineering) can see the seeded conversion task
    // under `self` data scope. Child rows (raw/standard/match/evidence/export) are NOT
    // self-scoped (all-fallback) so they stay admin-owned and remain readable by everyone.
    if (opts.ownerEmail) {
      await reassignRecordOwnerByEmail(
        [
          { model: 'bom_conversion_task_pcba', pid: created.taskId },
          { model: 'req_requirement_set_pcba_bom', pid: created.projectId },
          { model: 'crm_account_common', pid: accountId },
        ],
        opts.ownerEmail,
      );
    }

    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

export async function seedDownloadableQuote(page: Page): Promise<CreatedRows> {
  const created = await seedQuoteScaffold(page, 'XLSX', [
    {
      sourceRef: 'BOM-XLSX-1',
      sourceRowNo: 2,
      description: 'STM32F103C8T6 MCU',
      refdes: 'U1',
      mpn: 'STM32F103C8T6',
      packageName: 'LQFP48',
      qty: 3,
      unitCost: 1.25,
      lineCost: 3.75,
      linePrice: 5,
      smtPoints: 2,
      thtPoints: 0,
    },
  ]);
  try {
    await attachFixedCountSource(page, created);
    await executeCommand(page, 'qo_quote_common:compute_process_fee', {
      count_hole_mode: 'selected',
      count_drill_text: 'M48\nMETRIC\nT01C0.800\n%\nT01\nX0.000Y0.000\nX1.500Y0.000\nM30\n',
    }, created.quoteId, 'update');
    const hits = await queryDynamicRecords(page, 'qo_process_fee_rule_hit_common', [
      { fieldName: 'qo_pfrh_quote_id', operator: 'EQ', value: created.quoteId },
    ]);
    expect(hits.filter(row => row.qo_pfrh_process_stage === 'SMT')
      .reduce((sum, row) => sum + Number(row.qo_pfrh_metering_qty), 0)).toBe(3);
    expect(hits.filter(row => row.qo_pfrh_process_stage === 'DIP')
      .reduce((sum, row) => sum + Number(row.qo_pfrh_metering_qty), 0)).toBe(2);
    expect(hits.reduce((sum, row) => sum + Number(row.qo_pfrh_total_points), 0)).toBe(3.5);
    for (const row of hits) trackFixtureRow(page, created.rows, {
      model: 'qo_process_fee_rule_hit_common', pid: String(row.pid),
    });
    await executeCommand(
      page,
      'qo_quote_common:override_process_fee',
      {
        amount: 1.2,
        reason: 'E2E manual confirmation for generated Excel download',
      },
      created.quoteId,
      'update',
    );
    await executeCommand(page, 'qo_quote_common:rollup_cost', {}, created.quoteId, 'update');
    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

export async function seedProcessFeeReviewQuote(page: Page): Promise<CreatedRows> {
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  const created = await seedQuoteScaffold(page, 'PFR', [
    {
      sourceRef: 'BOM-PFR-UNMATCHED',
      sourceRowNo: 2,
      description: 'Recognized package without a process-point rule',
      refdes: 'U9',
      mpn: `E2E-UNMATCHED-${suffix}`,
      packageName: 'TO-999',
      qty: 3,
      unitCost: 0.5,
      lineCost: 1.5,
      linePrice: 2,
      smtPoints: 2,
      thtPoints: 0,
    },
    {
      sourceRef: 'BOM-PFR-MIXED',
      sourceRowNo: 3,
      description: 'Unsupported package fact requiring manual review',
      refdes: 'U10,J10',
      mpn: `E2E-MIXED-${suffix}`,
      packageName: 'MIXED-PKG',
      qty: 2,
      unitCost: 0.75,
      lineCost: 1.5,
      linePrice: 2.5,
      smtPoints: 1,
      thtPoints: 1,
    },
    {
      sourceRef: 'BOM-PFR-EXACT',
      sourceRowNo: 14,
      description: 'Exact 0201 package process-point fixture',
      refdes: 'R14',
      mpn: `E2E-EXACT-${suffix}`,
      packageName: '0201',
      qty: 4,
      unitCost: 0.25,
      lineCost: 1,
      linePrice: 1.5,
      smtPoints: 0,
      thtPoints: 0,
    },
  ]);

  try {
    await executeCommand(
      page,
      'qo_quote_common:compute_process_fee',
      {},
      created.quoteId,
      'update',
    );
    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

export async function seedBomPriceManualReviewQuote(page: Page): Promise<BomPriceManualReviewSeed> {
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  const mpn = `E2E-MANUAL-${suffix}`;
  const created = (await seedQuoteScaffold(page, 'BPM', [
    {
      sourceRef: `BOM-BPM-MANUAL-${suffix}`,
      sourceRowNo: 2,
      description: 'Manual price E2E resistor',
      refdes: 'R10',
      mpn,
      packageName: '0603',
      qty: 10,
      unitCost: 0,
      lineCost: 0,
      linePrice: 0,
      smtPoints: 1,
      thtPoints: 0,
    },
  ])) as BomPriceManualReviewSeed;

  try {
    const lineId = created.rows.find((row) => row.model === 'qo_quote_line_common')?.pid ?? '';
    expect(lineId, 'BOM price manual review seed should create one quote line').toBeTruthy();
    created.lineId = lineId;
    created.mpn = mpn;

    created.suggestedEvidenceId = await dynamicCreate(
      page,
      'qo_price_evidence_common',
      {
        qo_pe_quote_line_id: lineId,
        qo_pe_part_no: mpn,
        qo_pe_source: 'deepseek_llm',
        qo_pe_source_ref: `e2e-deepseek-${suffix}`,
        qo_pe_supplier_name: 'DeepSeek AI',
        qo_pe_unit_price: 1.1111,
        qo_pe_currency: 'CNY',
        qo_pe_moq: 1,
        qo_pe_mpq: 1,
        qo_pe_confidence: 0.42,
        qo_pe_valid_until: '2030-12-31',
        qo_pe_status: 'suggested',
        qo_pe_snapshot: {
          source: 'deepseek_llm',
          suggestion: 'E2E AI candidate price',
          queryPartNo: mpn,
        },
      },
      created.rows,
    );

    created.failedEvidenceId = await dynamicCreate(
      page,
      'qo_price_evidence_common',
      {
        qo_pe_quote_line_id: lineId,
        qo_pe_part_no: mpn,
        qo_pe_source: 'kingdee_purchase_history',
        qo_pe_source_ref: `e2e-kingdee-not-found-${suffix}`,
        qo_pe_supplier_name: 'Kingdee history',
        qo_pe_currency: 'CNY',
        qo_pe_confidence: 0,
        qo_pe_status: 'not_found',
        qo_pe_override_reason: 'E2E historical price missing',
        qo_pe_snapshot: {
          source: 'kingdee_purchase_history',
          failureCode: 'price_not_found',
          queryPartNo: mpn,
        },
      },
      created.rows,
    );

    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

/**
 * Seed a quote line plus a captured `yunhan` (云汉芯城 / ickey.cn) price-evidence row. The snapshot
 * mirrors the shape the live YunhanPriceConnector produces (ladder prices, stock, footprint,
 * matchedBy, detailUrl) so the review drawer + adoption path can be verified deterministically
 * without calling the live ickey sandbox. Live sourcing is covered by YunhanLiveSmokeTest.
 */
export async function seedBomPriceYunhanQuote(page: Page): Promise<BomPriceYunhanSeed> {
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  const mpn = '1N4148W';
  const sku = `1003001429481881`;
  const unitPrice = 0.0264;
  const created = (await seedQuoteScaffold(page, 'YUNHAN', [
    {
      sourceRef: `BOM-YUNHAN-${suffix}`,
      sourceRowNo: 1,
      description: '二极管 SOD-123 100V',
      refdes: 'D1',
      mpn,
      packageName: 'SOD-123',
      qty: 100,
      unitCost: 0,
      lineCost: 0,
      linePrice: 0,
      smtPoints: 1,
      thtPoints: 0,
    },
  ])) as BomPriceYunhanSeed;

  try {
    const lineId = created.rows.find((row) => row.model === 'qo_quote_line_common')?.pid ?? '';
    expect(lineId, 'yunhan price seed should create one quote line').toBeTruthy();
    created.lineId = lineId;
    created.mpn = mpn;
    created.unitPrice = unitPrice;
    created.sku = sku;

    created.capturedEvidenceId = await dynamicCreate(
      page,
      'qo_price_evidence_common',
      {
        qo_pe_quote_line_id: lineId,
        qo_pe_part_no: mpn,
        qo_pe_source: 'yunhan',
        qo_pe_source_ref: `yunhan:${sku}`,
        qo_pe_supplier_name: 'YANGJIE/扬州扬杰电子',
        qo_pe_unit_price: unitPrice,
        qo_pe_currency: 'CNY',
        qo_pe_moq: 1,
        qo_pe_mpq: 3000,
        qo_pe_confidence: 0.9,
        qo_pe_valid_until: '2030-12-31',
        qo_pe_status: 'captured',
        qo_pe_snapshot: {
          source: 'yunhan',
          matchedBy: 'mpn',
          keyword: mpn,
          proName: mpn,
          manufacturer: 'YANGJIE/扬州扬杰电子',
          stock: 20448,
          spq: 1,
          leadTime: '1-3工作日',
          footprint: 'SOD-123',
          ladderNums: [1],
          ladderPrices: [unitPrice],
          detailUrl: `https://www.ickey.cn/detail/${sku}/1N4148W.html`,
        },
      },
      created.rows,
    );

    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

/**
 * Seed a quote with two captured `yunhan` price-evidence rows that exercise the review drawer's
 * 阶梯价 (ladder) and 起订提醒 (MOQ over-buy) columns deterministically (no live ickey call):
 * - Ladder line: demand qty 1000 with a 5-tier ladder -> the drawer shows the full tier table and
 *   NO MOQ warning (qty >= MOQ).
 * - MOQ line: demand qty 2 with MOQ 5000 -> the drawer shows the over-buy warning whose effective
 *   spend uses the MOQ-tier ladder price (5000 x 0.0039 = 19.50), not the low-qty unit price.
 */
export async function seedBomPriceLadderMoqQuote(page: Page): Promise<BomPriceLadderMoqSeed> {
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  const ladderMpn = 'CC0603-LADDER';
  const moqMpn = 'RC0603-MOQ';
  const created = (await seedQuoteScaffold(page, 'LADDERMOQ', [
    {
      sourceRef: `BOM-LADDER-${suffix}`,
      sourceRowNo: 1,
      description: '电容 0603 100nF (阶梯价演示)',
      refdes: 'C1',
      mpn: ladderMpn,
      packageName: '0603',
      qty: 1000,
      unitCost: 0,
      lineCost: 0,
      linePrice: 0,
      smtPoints: 1,
      thtPoints: 0,
    },
    {
      sourceRef: `BOM-MOQ-${suffix}`,
      sourceRowNo: 2,
      description: '电阻 0603 10K (起订提醒演示)',
      refdes: 'R1',
      mpn: moqMpn,
      packageName: '0603',
      qty: 2,
      unitCost: 0,
      lineCost: 0,
      linePrice: 0,
      smtPoints: 1,
      thtPoints: 0,
    },
  ])) as BomPriceLadderMoqSeed;

  try {
    const lineRows = created.rows.filter((row) => row.model === 'qo_quote_line_common');
    expect(lineRows.length, 'ladder/moq seed should create two quote lines').toBe(2);
    const [ladderLineId, moqLineId] = [lineRows[0].pid, lineRows[1].pid];
    created.ladderLineId = ladderLineId;
    created.moqLineId = moqLineId;
    created.ladderMpn = ladderMpn;
    created.moqMpn = moqMpn;

    // Ladder line: 5-tier ladder, MOQ below demand qty (no over-buy warning).
    created.ladderEvidenceId = await dynamicCreate(
      page,
      'qo_price_evidence_common',
      {
        qo_pe_quote_line_id: ladderLineId,
        qo_pe_part_no: ladderMpn,
        qo_pe_source: 'yunhan',
        qo_pe_source_ref: `yunhan:ladder-${suffix}`,
        qo_pe_supplier_name: 'SAMSUNG/三星',
        qo_pe_unit_price: 0.009,
        qo_pe_currency: 'CNY',
        qo_pe_moq: 100,
        qo_pe_mpq: 100,
        qo_pe_confidence: 0.9,
        qo_pe_valid_until: '2030-12-31',
        qo_pe_status: 'captured',
        qo_pe_snapshot: {
          source: 'yunhan',
          matchedBy: 'mpn',
          keyword: ladderMpn,
          ladderNums: [100, 1000, 3000, 10000, 50000],
          ladderPrices: [0.0092, 0.009, 0.0088, 0.0086, 0.0082],
        },
      },
      created.rows,
    );

    // MOQ line: demand qty 2 < MOQ 5000 -> over-buy warning; effective spend uses the 5000-tier price.
    created.moqEvidenceId = await dynamicCreate(
      page,
      'qo_price_evidence_common',
      {
        qo_pe_quote_line_id: moqLineId,
        qo_pe_part_no: moqMpn,
        qo_pe_source: 'yunhan',
        qo_pe_source_ref: `yunhan:moq-${suffix}`,
        qo_pe_supplier_name: 'UNI-ROYAL/厚声',
        qo_pe_unit_price: 0.0051,
        qo_pe_currency: 'CNY',
        qo_pe_moq: 5000,
        qo_pe_mpq: 5000,
        qo_pe_confidence: 0.9,
        qo_pe_valid_until: '2030-12-31',
        qo_pe_status: 'captured',
        qo_pe_snapshot: {
          source: 'yunhan',
          matchedBy: 'mpn',
          keyword: moqMpn,
          ladderNums: [100, 1000, 5000],
          ladderPrices: [0.0051, 0.0045, 0.0039],
        },
      },
      created.rows,
    );

    return created;
  } catch (error) {
    await cleanupAfterSeedFailure(page, created, error);
    throw error;
  }
}

export async function seedGerberRuntimeQuote(page: Page): Promise<CreatedRows> {
  const suffix = `${Date.now()}${Math.random().toString(16).slice(2, 8)}`;
  return seedQuoteScaffold(page, 'GERBER', [
    {
      sourceRef: `GERBER-E2E-${suffix}`,
      sourceRowNo: 2,
      description: 'E2E Gerber runtime board',
      refdes: 'C1,J1',
      mpn: `E2E-GERBER-${suffix}`,
      packageName: 'E2E-GERBER-PKG',
      qty: 1,
      unitCost: 0.5,
      lineCost: 0.5,
      linePrice: 1,
      smtPoints: 2,
      thtPoints: 1,
      boardWidthMm: 42,
      boardHeightMm: 18,
      boardAreaMm2: 756,
      gerberParseStatus: 'parsed',
      gerberValidationStatus: 'warning',
      gerberValidationMessages: ['E2E_ALIGNMENT_WARNING'],
      gerberInspection: {
        project: {
          code: 'E2E-GERBER-RUNTIME',
          name: 'Dynamic line persisted Gerber inspection',
        },
        board: {
          xMinMm: 0,
          yMinMm: 0,
          xMaxMm: 42,
          yMaxMm: 18,
          widthMm: 42,
          heightMm: 18,
        },
        boardSvgUrls: {
          top: `/${GERBER_RUNTIME_TOP_FILE_ID}.svg`,
          bottom: `/${GERBER_RUNTIME_BOTTOM_FILE_ID}.svg`,
        },
        summary: {
          bomRefCount: 2,
          cplRefCount: 2,
          smdCount: 2,
          thtCount: 1,
          errorCount: 0,
          warningCount: 1,
        },
        layerManifest: [
          {
            filename: 'E2E-TopLayer.GTL',
            role: 'top_copper',
            side: 'top',
            kind: 'gerber',
            flashCount: 2,
          },
          {
            filename: 'E2E-BottomLayer.GBL',
            role: 'bottom_copper',
            side: 'bottom',
            kind: 'gerber',
            flashCount: 1,
          },
        ],
        drillFiles: [{ filename: 'E2E-PTH.DRL', plated: true, hitCount: 1 }],
        issues: [
          {
            severity: 'warning',
            code: 'E2E_ALIGNMENT_WARNING',
            refdes: 'J1',
            message: 'E2E warning generated from persisted inspection JSON.',
          },
        ],
        components: [
          {
            refdes: 'C1',
            footprint: 'C0603',
            xMm: 10,
            yMm: 6,
            side: 'top',
            smd: true,
            pins: 2,
            rotation: 90,
            issues: [],
            bomItem: { materialName: 'E2E capacitor', process: 'SMT' },
          },
          {
            refdes: 'J1',
            footprint: 'HDR-2P',
            xMm: 28,
            yMm: 12,
            side: 'bottom',
            smd: false,
            pins: 2,
            rotation: 180,
            issues: [
              {
                severity: 'warning',
                code: 'E2E_ALIGNMENT_WARNING',
                refdes: 'J1',
                message: 'E2E bottom-side marker warning.',
              },
            ],
            bomItem: { materialName: 'E2E header', process: 'DIP' },
          },
        ],
      },
    },
  ]);
}

// ---------------------------------------------------------------------------
// Gerber-caliber mini board fixture (2026-09-06): the process-point gates need
// a Gerber package the sidecar can really parse, so the recomputed points are
// > 0 under the gerber-only caliber. The zip carries a synthetic top-copper
// RS-274X layer (round flashes at 2mm pitch near the origin) and a metric
// Excellon drill; the numbers below are asserted by the sidecar contract:
// pads -> first SMD CPL row (1 point per 0.283mm2 pad), holes -> first THT
// CPL row (1 point per 0.8mm hole).

function crc32(bytes: Uint8Array): number {
  let table = (globalThis as Record<string, unknown>).__miniZipCrcTable as Uint32Array | undefined;
  if (!table) {
    table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
      table[i] = c >>> 0;
    }
    (globalThis as Record<string, unknown>).__miniZipCrcTable = table;
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

export function miniZip(files: Array<{ name: string; content: string }>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.content, 'utf8');
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0, 8);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(0, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralBytes = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBytes, eocd]);
}

export function writeMiniBoardZip(
  filePath: string,
  options: { pads?: number; holes?: number } = {},
): string {
  const { pads = 3, holes = 2 } = options;
  const gerber = [
    'G04 mini gerber fixture*',
    '%FSLAX24Y24*%',
    '%MOMM*%',
    '%ADD10C,0.600*%',
    'D10*',
    ...Array.from({ length: pads }, (_, i) => `X${String(i * 20000).padStart(6, '0')}Y000000D03*`),
    'M02*',
  ].join('\n');
  const drill = [
    'M48',
    'METRIC',
    'T01C0.800',
    '%',
    'T01',
    ...Array.from({ length: holes }, (_, i) => `X${(i * 1.5).toFixed(3)}Y0.000`),
    'M30',
  ].join('\n');
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(
    filePath,
    miniZip([
      { name: 'board.gtl', content: gerber },
      ...(holes > 0 ? [{ name: 'board.TXT', content: drill }] : []),
    ]),
  );
  return filePath;
}

/** Known geometry fixture; only inputs are seeded, all metering is executed through UI. */
export async function seedProcessFeeGeometryQuote(page: Page): Promise<CreatedRows> {
  const inspection = {
    padHistogram: [
      { area_mm2: 4, count: 20 },
      { area_mm2: 8, count: 2 },
    ],
    holeHistogram: [
      { diameter_mm: 1.2, count: 2 },
      { diameter_mm: 2, count: 1 },
    ],
    padDetail: [
      { refdes: "EMPTY1", padCount: 2, areaTotalMm2: 200, pads: [{ areaMm2: 100, count: 2 }] },
      {
        refdes: 'C1',
        padCount: 11,
        areaTotalMm2: 48,
        pads: [
          { areaMm2: 4, count: 10 },
          { areaMm2: 8, count: 1 },
        ],
      },
      { refdes: 'C2', padCount: 11, areaTotalMm2: 48,
        pads: [{ areaMm2: 4, count: 10 }, { areaMm2: 8, count: 1 }] },
    ],
    holeDetail: [
      {
        refdes: 'J1',
        holeCount: 3,
        holes: [
          { diameterMm: 1.2, count: 2 },
          { diameterMm: 2, count: 1 },
        ],
      },
    ],
  };
  return seedQuoteScaffold(page, 'GEOMETRY', [
    {
      sourceRef: 'GEOMETRY-SMT',
      sourceRowNo: 2,
      description: 'Known SMT geometry',
      refdes: 'C1,C2',
      mpn: 'GEOMETRY-SMT',
      packageName: 'CUSTOM',
      qty: 2,
      unitCost: 1,
      lineCost: 1,
      linePrice: 1,
      smtPoints: 0,
      thtPoints: 0,
      gerberParseStatus: 'parsed',
      gerberInspection: inspection,
    },
    {
      sourceRef: 'GEOMETRY-DIP',
      sourceRowNo: 3,
      description: 'Known DIP geometry',
      refdes: 'J1',
      mpn: 'GEOMETRY-DIP',
      packageName: 'CUSTOM',
      qty: 1,
      unitCost: 1,
      lineCost: 1,
      linePrice: 1,
      smtPoints: 0,
      thtPoints: 0,
    },
    { sourceRef: 'GEOMETRY-MISSING', sourceRowNo: 4, description: 'No associated geometry',
      refdes: 'P5', mpn: 'GEOMETRY-MISSING', packageName: 'CUSTOM', qty: 1,
      unitCost: 1, lineCost: 1, linePrice: 1, smtPoints: 0, thtPoints: 0 },
  ]);
}

/** Current fixed-count fixture: real uploaded Paste geometry, no seeded calculation result. */
export async function seedFixedCountQuote(
  page: Page,
  opts: { withDrillFile?: boolean } = {},
): Promise<CreatedRows> {
  const created = await seedQuoteScaffold(page, 'FIXEDCOUNT', []);
  await attachFixedCountSource(page, created, opts);
  return created;
}

export async function attachFixedCountSource(
  page: Page,
  created: CreatedRows,
  opts: { withDrillFile?: boolean } = {},
): Promise<void> {
  const rfq = created.rows.find((row) => row.model === 'crm_customer_request_pcba_rfq');
  expect(rfq, 'quote scaffold must retain its RFQ').toBeTruthy();
  const geometry = '%FSLAX24Y24*%\n%MOMM*%\n%TF.FileFunction,Paste,Top*%\n%ADD10C,0.600*%\nD10*\nX000000Y000000D03*\nX020000Y000000D03*\nX040000Y000000D03*\nM02*\n';
  // pads 口径需要包内有钻孔文件;纯 Paste 包用于验证"大声拒绝"契约,不要默认加。
  const files: Array<{ name: string; content: string }> = [{ name: 'board.gtp', content: geometry }];
  if (opts.withDrillFile) {
    files.push({ name: 'board.gtl', content: geometry });
    files.push({ name: 'board.drl', content: 'M48\nMETRIC\nT01C0.800\n%\nT01\nX000000Y000000\nX020000Y000000\nX040000Y000000\nM30\n' });
    files.push({ name: 'board-via.drl', content: 'M48\nMETRIC\nT01C0.300\n%\nT01\nX000000Y000000\nX040000Y000000\nM30\n' });
  }
  const upload = await page.request.post('/api/file/upload', { multipart: {
    file: { name: 'fixed-count.gbr.zip', mimeType: 'application/zip',
      buffer: miniZip(files) },
  } });
  const body = await upload.json();
  expect(upload.ok(), JSON.stringify(body)).toBe(true);
  expect(body.code).toBe('0');
  expect(body.data.fileId).toBeTruthy();
  await dynamicCreate(page, 'qo_rfq_source_attachment_common', {
    qo_rsa_rfq_id: rfq!.pid, qo_rsa_type: 'gerber_package',
    qo_rsa_filename: 'fixed-count.gbr.zip', qo_rsa_file_id: body.data.fileId,
    qo_rsa_version_no: 2, qo_rsa_uploaded_at: new Date().toISOString(),
    qo_rsa_parse_status: 'uploaded', qo_rsa_validation_status: 'pending',
  }, created.rows);
}


/** Drive the product list search, never the shell command palette. */
export async function searchBusinessList(page: Page, listPath: string, keyword: string, sourceModelCode?: string): Promise<number> {
  // DSL page keys may be aliases; callers must declare the actual source model.
  const modelCode = sourceModelCode ?? listPath.split('/').filter(Boolean).pop();
  const isListResponse = (response: import('@playwright/test').Response) =>
    response.url().includes(`/api/dynamic/${modelCode}/list`) && response.request().method() === 'GET';
  let capturedInitial: import('@playwright/test').Response | undefined;
  const captureInitial = (response: import('@playwright/test').Response) => {
    if (isListResponse(response) && !capturedInitial) capturedInitial = response;
  };
  page.on('response', captureInitial);
  try {
    await page.goto(listPath, { waitUntil: 'domcontentloaded' });
    // DOMContentLoaded only establishes the shell; keep early responses while
    // the existing dynamic-page helper waits for the list to become interactive.
    await waitForDynamicPageLoad(page);
    const initial = capturedInitial ?? await page.waitForResponse(isListResponse);
    expect(initial.ok(), 'initial list request must succeed').toBe(true);
  } finally {
    page.off('response', captureInitial);
  }
  const search = page.getByTestId('list-search-input');
  await expect(search).toBeVisible();
  if (await search.inputValue() !== keyword) {
    await search.fill(keyword);
    const pending = page.waitForResponse(isListResponse);
    await search.press('Enter');
    const response = await pending;
    expect(response.status(), 'filtered list request must succeed').toBe(200);
    const body = await response.json();
    expect(String(body.code), 'filtered list must return a successful business result').toBe('0');
  }
  await expect(page.locator('main').getByText('加载中...', { exact: true })).toHaveCount(0);
  return page.locator('table tbody tr').count();
}
