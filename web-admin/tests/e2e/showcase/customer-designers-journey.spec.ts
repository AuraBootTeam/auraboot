import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { navigateToMenuByClick } from '../helpers';
import { parseReportTemplate } from '../../../app/plugins/core-designer/components/report-designer/services/reportTemplateIO';

const templatePath = fileURLToPath(
  new URL('./fixtures/customer-analysis.report-template.json', import.meta.url),
);
test.use({ locale: 'zh-CN' });
test.describe.configure({ timeout: 120_000 });
async function menu(page: Page, label: string) {
  await navigateToMenuByClick(page, ['元数据管理', label]);
  await expect(page.locator('main')).not.toContainText(
    /Page Unavailable|Access forbidden|Internal Server Error/,
  );
}
async function screenshot(page: Page, info: TestInfo, name: string) {
  await expect(page.getByTestId('toast-stack').getByRole('alert')).toHaveCount(0, { timeout: 15000 });
  const originalViewport = page.viewportSize();
  const configurationCapture = ['SC02-model-fields-ready', 'SC02-schema-title-adjustment',
    'SC02-schema-saved-reopened'].includes(name);
  try {
    // Interactions and layout assertions retain the original viewport. Capture
    // the three configuration states at a documented desktop size so all rows
    // and the complete inspector remain visible without editing image pixels.
    if (configurationCapture) await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.fonts.ready);
    await info.attach(name, {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    });
  } finally {
    if (configurationCapture && originalViewport) await page.setViewportSize(originalViewport);
  }
}

type PageTreeBlock = { id?: string; title?: unknown; blocks?: PageTreeBlock[] };
function blocksWithId(blocks: PageTreeBlock[], id: string): PageTreeBlock[] {
  return blocks.flatMap((block) => [
    ...(block.id === id ? [block] : []),
    ...blocksWithId(block.blocks ?? [], id),
  ]);
}

function findAuthoringList(value: unknown): { id: string } | null {
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findAuthoringList(child);
      if (found) return found;
    }
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if ((record.blockType ?? record.type) === 'list' && typeof record.id === 'string') return { id: record.id };
    for (const child of Object.values(record)) {
      const found = findAuthoringList(child);
      if (found) return found;
    }
  }
  return null;
}

test('SC02: create a model, bind fields, publish and generate CRUD from the real menus', async ({
  page,
  browser,
}, info) => {
  const code = `launch_followup_${Date.now().toString(36)}`;
  await page.goto('/home');
  await menu(page, '模型管理');
  await expect(page.getByTestId('toolbar-btn-create')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('toolbar-btn-create').click();
  await page.getByTestId('model-type-physical').click();
  await page.getByTestId('model-code-input').fill(code);
  await page.getByTestId('model-display-name-input').fill('交付客户跟进');
  await expect(page.getByTestId('model-create-submit')).toBeEnabled();
  await screenshot(page, info, 'SC02-model-create-filled');
  const create = page.waitForResponse(
    (r) => r.url().endsWith('/api/meta/models') && r.request().method() === 'POST',
  );
  await page.getByTestId('model-create-submit').click();
  const created = await create;
  expect(created.ok()).toBe(true);
  const body = await created.json();
  expect(String(body.code)).toBe('0');
  const pid = body.data.pid;
  await expect(page).toHaveURL(new RegExp(`/meta/models/${pid}$`));
  for (const [suffix, type] of [
    ['customer_name', 'string'],
    ['opportunity_amount', 'integer'],
  ]) {
    await page
      .getByRole('main')
      .getByRole('button', { name: /^字段(?:\s*\(\d+\))?$/ })
      .click();
    await page.getByTestId('model-fields-add-button').click();
    await page.getByTestId('field-selection-tab-create').click();
    const dialog = page.getByTestId('field-selection-dialog');
    await dialog
      .getByTestId('field-create-display-name')
      .fill(suffix === 'customer_name' ? '客户名称' : '商机金额');
    await dialog.getByPlaceholder('例如: user_name, email, age').fill(`${code}_${suffix}`);
    await dialog.locator('select').first().selectOption(type);
    if (suffix === 'customer_name') await screenshot(page, info, 'SC02-field-create-filled');
    const bind = page.waitForResponse(
      (r) =>
        r.url().endsWith(`/api/meta/models/${pid}/fields/bind`) && r.request().method() === 'POST',
    );
    await page.getByTestId('field-selection-create-bind').click();
    const bound = await bind;
    expect(bound.ok()).toBe(true);
    expect(String((await bound.json()).code)).toBe('0');
    await expect(dialog).toBeHidden();
  }
  await page.getByTestId('model-fields-add-button').click();
  await page.getByTestId('field-selection-tab-create').click();
  const invalidDialog = page.getByTestId('field-selection-dialog');
  await expect(page.getByTestId('field-selection-create-bind')).toBeDisabled();
  await invalidDialog.getByTestId('field-create-display-name').fill('重复客户名称');
  await invalidDialog.getByPlaceholder('例如: user_name, email, age').fill('invalid-code');
  await expect(page.getByTestId('field-selection-create-bind')).toBeDisabled();
  await invalidDialog.getByPlaceholder('例如: user_name, email, age').fill(`${code}_customer_name`);
  const duplicate = page.waitForResponse((r) =>
    r.url().includes(`/api/meta/fields/key/${code}_customer_name/unique`),
  );
  await page.getByTestId('field-selection-create-bind').click();
  expect((await (await duplicate).json()).data).toBe(false);
  await expect(page.getByTestId('field-create-duplicate')).toBeVisible();
  await expect(page.getByTestId('field-create-duplicate')).toBeInViewport();
  const duplicateBox = await page.getByTestId('field-create-duplicate').boundingBox();
  const submitBox = await page.getByTestId('field-selection-create-bind').boundingBox();
  expect(duplicateBox).not.toBeNull();
  expect(submitBox).not.toBeNull();
  expect(duplicateBox!.y + duplicateBox!.height).toBeLessThan(submitBox!.y);

  await screenshot(page, info, 'SC02-duplicate-field-denied');
  await invalidDialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(invalidDialog).toBeHidden();
  const fields = await page.request.get(`/api/meta/models/${pid}/fields`);
  expect(fields.ok()).toBe(true);
  const metadata = await fields.json();
  expect(JSON.stringify(metadata.data)).toContain(`${code}_customer_name`);
  expect(JSON.stringify(metadata.data)).toContain('客户名称');
  expect(JSON.stringify(metadata.data)).toContain('商机金额');
  expect(metadata.data.filter((field: { code: string }) => field.code.startsWith(`${code}_`)))
    .toHaveLength(2);
  expect(metadata.data.filter((field: { code: string }) => !field.code.startsWith(`${code}_`))
    .map((field: { code: string }) => field.code).sort()).toEqual(['created_at', 'updated_at']);
  expect(JSON.stringify(metadata.data)).toContain(`${code}_opportunity_amount`);
  const customerCodeCell = page.getByTestId('model-field-code').filter({ hasText: `${code}_customer_name` });
  await expect(customerCodeCell).toHaveAttribute('title', `${code}_customer_name`);
  const codeLayout = await customerCodeCell.evaluate((element) => ({
    whiteSpace: getComputedStyle(element).whiteSpace,
    textOverflow: getComputedStyle(element).textOverflow,
    height: element.getBoundingClientRect().height,
  }));
  expect(codeLayout.whiteSpace).toBe('nowrap');
  expect(codeLayout.textOverflow).toBe('ellipsis');
  expect(codeLayout.height).toBeLessThan(24);
  await screenshot(page, info, 'SC02-model-fields-ready');
  await page.getByTestId('model-more-actions').click();
  await page.getByTestId('model-publish-action').click();
  await expect(page.getByTestId('model-publish-dialog')).toBeVisible();
  await screenshot(page, info, 'SC02-publish-confirmation');
  const acknowledgement = page.getByTestId('model-publish-impact-ack');
  const impactAcknowledged = (await acknowledgement.count()) > 0;
  if (impactAcknowledged) await acknowledgement.check();
  const publish = page.waitForResponse(
    (r) => r.url().endsWith(`/api/meta/models/${pid}/publish`) && r.request().method() === 'POST',
  ).then((response) => ({
    status: response.status(), url: response.url(), payload: response.request().postDataJSON(),
  }));
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.getByTestId('model-publish-confirm').click(),
  ]);
  await expect(page.locator('header[data-hydrated]')).toHaveAttribute('data-hydrated', 'true');
  // The successful UI action hard-reloads, invalidating the old CDP response body.
  const published = await publish;
  expect(published.status).toBe(200);
  expect(published.payload.impactAcknowledged).toBe(impactAcknowledged);
  const publishReadback = await page.request.get(`/api/meta/models/${pid}`);
  expect(publishReadback.ok()).toBe(true);
  const publishedBody = await publishReadback.json();
  expect(String(publishedBody.code)).toBe('0');
  expect(publishedBody.data).toMatchObject({ pid, code, status: 'published' });
  await info.attach('SC02-ui-publish-and-persisted-state', {
    body: JSON.stringify({ ...published, readback: publishedBody }), contentType: 'application/json',
  });
  await expect(page.getByTestId('model-publish-dialog')).toBeHidden();
  // Publication creates three marked placeholders; the wizard must upgrade them
  // through its actual UI before these pages become runnable CRUD surfaces.
  const pagesResponse = await page.request.get(`/api/meta/models/${pid}/pages`);
  expect(pagesResponse.ok()).toBe(true);
  const pagesBody = await pagesResponse.json();
  expect(String(pagesBody.code)).toBe('0');
  expect(pagesBody.data).toHaveLength(3);
  expect(pagesBody.data.map((item: { kind: string }) => item.kind).sort())
    .toEqual(['detail', 'form', 'list']);
  for (const generatedPage of pagesBody.data) {
    expect(generatedPage).toMatchObject({
      modelCode: code, pageKey: `${code}_${generatedPage.kind}`, status: 'published',
    });
    expect(generatedPage.pid).toMatch(/^[0-9A-Z]{26}$/);
    expect(generatedPage.extension.auto_created).toBe(true);
  }
  await info.attach('SC02-publish-generated-standard-pages', {
    body: JSON.stringify(pagesBody), contentType: 'application/json',
  });
  await expect(page.getByTestId('model-primary-page-action')).toHaveText('生成基础 CRUD');
  await page.getByTestId('model-primary-page-action').click();
  await expect(page.getByTestId('crud-template-dialog')).toBeVisible();
  for (const kind of ['list', 'form', 'detail']) {
    await expect(page.getByTestId(`crud-generate-${kind}`)).toBeChecked();
  }
  await page.getByTestId('crud-open-designer').uncheck();
  await screenshot(page, info, 'SC02-crud-generation-confirmation');
  const generation = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/templates/crud/generate'
      && response.request().method() === 'POST');
  await page.getByTestId('crud-generate-submit').click();
  const generationResponse = await generation;
  const generationBody = await generationResponse.json();
  expect(generationResponse.ok(), JSON.stringify(generationBody)).toBe(true);
  expect(String(generationBody.code)).toBe('0');
  expect(generationResponse.request().postDataJSON()).toMatchObject({
    modelCode: code, config: { generateList: true, generateForm: true, generateDetail: true },
  });
  expect(generationBody.data.generatedResources.pages).toHaveLength(3);
  await page.getByTestId('crud-complete').click();
  const configuredResponse = await page.request.get(`/api/meta/models/${pid}/pages`);
  expect(configuredResponse.ok()).toBe(true);
  const configured = (await configuredResponse.json()).data;
  expect(configured).toHaveLength(3);
  for (const originalPage of pagesBody.data) {
    const upgraded = configured.filter((item: { pid: string }) => item.pid === originalPage.pid);
    expect(upgraded).toHaveLength(1);
    expect(upgraded[0]).toMatchObject({ modelCode: code, kind: originalPage.kind, status: 'published' });
    expect(upgraded[0].extension?.auto_created).not.toBe(true);
    expect(upgraded[0].extension?.auto_created).not.toBe('true');
    expect(upgraded[0].blocks.length).toBeGreaterThan(0);
    if (originalPage.kind === 'form') expect(JSON.stringify(upgraded[0].blocks)).not.toContain('ai-fill-banner');
  }
  await info.attach('SC02-ui-stub-upgrade-and-persisted-pages', {
    body: JSON.stringify({ request: generationResponse.request().postDataJSON(), generationBody, configured }),
    contentType: 'application/json',
  });
  await expect(page.getByTestId('model-primary-page-preview')).toBeVisible();
  await page.getByTestId('model-primary-page-preview').click();
  await expect(page).toHaveURL(new RegExp(`/p/${code}(?:\\?.*)?$`));
  await expect(page.getByRole('heading', { name: '交付客户跟进列表', exact: true })).toBeVisible();
  const customerHeader = page.getByRole('columnheader').filter({ has: page.getByText('客户名称', { exact: true }) });
  const amountHeader = page.getByRole('columnheader').filter({ has: page.getByText('商机金额', { exact: true }) });
  await expect(customerHeader).toHaveCount(1);
  await expect(customerHeader).toHaveText('客户名称');
  await expect(amountHeader).toHaveCount(1);
  await expect(amountHeader).toHaveText('商机金额');
  await page.reload();
  await expect(customerHeader).toHaveText('客户名称');
  await screenshot(page, info, 'SC02-runtime-business-labels');
  const listUrl = page.url();
  const customerField = `${code}_customer_name`;
  const amountField = `${code}_opportunity_amount`;
  const customerName = '华辰制造';
  await expect(page.getByTestId('toolbar-btn-create')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('toolbar-btn-create').click();
  await page.getByTestId(`form-field-${customerField}`).locator('input').fill(customerName);
  await page.getByTestId(`form-field-${amountField}`).locator('input').fill('42000');
  await expect(page.getByTestId('ai-fill-banner')).toHaveCount(0);
  await expect(page.getByTestId('ai-fill-trigger')).toHaveCount(0);
  await screenshot(page, info, 'SC02-customer-followup-form');
  const createRecord = page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/api/dynamic/${code}` && r.request().method() === 'POST',
    { timeout: 15000 },
  );
  await expect(page.getByTestId('form-btn-submit')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('form-btn-submit').click();
  const createdRecordResponse = await createRecord;
  expect(createdRecordResponse.ok()).toBe(true);
  expect(createdRecordResponse.request().postDataJSON()).toMatchObject({
    [customerField]: customerName,
    [amountField]: 42000,
  });
  const recordBody = await createdRecordResponse.json();
  expect(String(recordBody.code)).toBe('0');
  expect(recordBody.data).toMatchObject({ [customerField]: customerName, [amountField]: 42000 });
  const recordPid = String(recordBody.data.pid);
  expect(recordPid).toMatch(/^[0-9A-Z]{26}$/);
  const row = page.locator('tr').filter({ hasText: customerName });
  await expect(page).toHaveURL(listUrl);
  await expect(row).toBeVisible();
  await expect(row.getByTestId('row-action-more')).toBeVisible({ timeout: 10000 });
  await row.getByTestId('row-action-more').click();
  const editMenuAction = page.getByRole('menu').getByTestId('row-action-edit');
  await expect(editMenuAction).toBeVisible({ timeout: 10000 });
  await editMenuAction.click();
  await expect(page).toHaveURL(`${listUrl}/edit/${recordPid}`);
  await expect(page.getByTestId(`form-field-${customerField}`).locator('input')).toHaveValue(
    customerName,
  );
  await expect(page.getByTestId(`form-field-${amountField}`).locator('input')).toHaveValue('42000');
  await page.getByTestId(`form-field-${amountField}`).locator('input').fill('68000');
  const updateRecord = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/api/dynamic/${code}/${recordPid}` &&
      r.request().method() === 'PUT',
    { timeout: 15000 },
  );
  await expect(page.getByTestId('form-btn-submit')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('form-btn-submit').click();
  const updatedRecordResponse = await updateRecord;
  expect(updatedRecordResponse.ok()).toBe(true);
  expect(updatedRecordResponse.request().postDataJSON()).toMatchObject({ [amountField]: 68000 });
  const updatedRecordBody = await updatedRecordResponse.json();
  expect(String(updatedRecordBody.code)).toBe('0');
  expect(updatedRecordBody.data).toMatchObject({ [customerField]: customerName, [amountField]: 68000 });
  // The response precedes React's success redirect; reload only after its real navigation completes.
  await expect(page).toHaveURL(listUrl);
  await expect(row).toBeVisible();
  await page.reload();
  await expect(row).toBeVisible();
  const persistedRecord = await page.request.get(`/api/dynamic/${code}/${recordPid}`);
  expect(persistedRecord.ok()).toBe(true);
  expect((await persistedRecord.json()).data).toMatchObject({
    [customerField]: customerName,
    [amountField]: 68000,
  });
  await expect(row.getByTestId('row-action-more')).toBeVisible({ timeout: 10000 });
  await row.getByTestId('row-action-more').click();
  await expect(editMenuAction).toBeVisible({ timeout: 10000 });
  await editMenuAction.click();
  await expect(page.getByTestId(`form-field-${amountField}`).locator('input')).toHaveValue('68000');
  await screenshot(page, info, 'SC02-customer-followup-saved-reopened');
  await expect(page.getByTestId('form-btn-cancel')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('form-btn-cancel').click();
  await expect(page).toHaveURL(listUrl);
  await expect(row).toBeVisible();

  const detailUrl = generationBody.data.accessLinks.detailPage.replace(':recordPid', recordPid);
  await page.goto(detailUrl);
  await expect(page).toHaveURL(`${listUrl}/view/${recordPid}`);
  await expect(page.getByRole('main')).toContainText(customerName);
  await expect(page.getByRole('main')).toContainText(/68,?000/);
  await screenshot(page, info, 'SC02-generated-record-detail');
  await page.goto(listUrl);
  await expect(row).toBeVisible();

  // Refine the generated page through its Schema inspector, then verify the
  // actual runtime rather than accepting a successful designer save as proof.
  const formResource = generationBody.data.generatedResources.pages.find(
    (resource: { kind: string }) => resource.kind === 'form',
  );
  expect(formResource?.pid).toMatch(/^[0-9A-Z]{26}$/);
  await menu(page, '页面配置');
  await expect(page).toHaveURL(/\/p\/page_schema(?:\?|$)/);
  await expect(page.getByRole('main')).toContainText('页面配置');
  await page.getByTestId('list-search-input').fill(`${code}_form`);
  await page.getByTestId('list-search-input').press('Enter');
  await page.locator('tr').filter({ hasText: `${code}_form` })
    .getByText('统一设计器', { exact: true }).click();
  await expect(page.getByTestId('unified-designer-workbench')).toBeVisible();
  await page.getByTestId(`outline-item-block_${code}_form`).click();
  const sectionTitle = page.getByTestId('inspector-field-title');
  await sectionTitle.fill('客户商机与跟进信息');
  await page.getByRole('checkbox', { name: '可折叠', exact: true }).check();
  await page.getByRole('checkbox', { name: '默认折叠', exact: true }).check();
  await expect(page.getByText('Default collapsed', { exact: true })).toHaveCount(0);
  await screenshot(page, info, 'SC02-schema-title-adjustment');
  const saveGeneratedForm = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/pages/${formResource.pid}`
      && response.request().method() === 'PUT',
  );
  await page.getByTestId('designer-save').click();
  expect(String((await (await saveGeneratedForm).json()).code)).toBe('0');
  await page.reload();
  await page.getByTestId(`outline-item-block_${code}_form`).click();
  await expect(sectionTitle).toHaveValue('客户商机与跟进信息');
  await expect(page.getByRole('checkbox', { name: '可折叠', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '默认折叠', exact: true })).toBeChecked();
  await screenshot(page, info, 'SC02-schema-saved-reopened');
  const savedForm = (await (await page.request.get(`/api/pages/${formResource.pid}`)).json()).data;
  expect(savedForm.schemaVersion).toBe(4);
  expect(savedForm.blocks.find((block: { id: string }) => block.id === `block_${code}_form`).title)
    .toMatchObject({ 'zh-CN': '客户商机与跟进信息' });
  expect(savedForm.blocks.find((block: { id: string }) => block.id === `block_${code}_form`))
    .toMatchObject({ collapsible: true, defaultCollapsed: true });
  const designerUrl = page.url();
  await page.goto(`${listUrl}/edit/${recordPid}`);
  await expect(page.getByText('客户商机与跟进信息', { exact: true })).toBeVisible();
  await expect(page.getByTestId(`form-field-${customerField}`).locator('input')).toBeHidden();
  await page.locator('summary').filter({ hasText: '客户商机与跟进信息' }).click();
  await expect(page.getByTestId(`form-field-${customerField}`).locator('input')).toHaveValue(customerName);
  await expect(page.getByTestId(`form-field-${amountField}`).locator('input')).toHaveValue('68000');
  await screenshot(page, info, 'SC02-schema-adjusted-runtime');
  await page.getByTestId('form-btn-cancel').click();
  await expect(page).toHaveURL(designerUrl);
  await page.goto(listUrl);
  await expect(row).toBeVisible();

  // Provision a task-owned read-only role. API use here is setup and a negative
  // authorization probe; the successful create/update path above is browser-only.
  const authorIdentityResponse = await page.request.get('/api/auth/me');
  expect(authorIdentityResponse.ok()).toBe(true);
  const authorIdentity = (await authorIdentityResponse.json()).data;
  const expectedTenantId = String(authorIdentity.user.tenantId);
  expect(expectedTenantId).toMatch(/^\d+$/);
  const roleCode = `launch_reader_${Date.now().toString(36)}`;
  const roleResponse = await page.request.post('/api/roles', {
    data: {
      code: roleCode,
      name: '交付客户跟进只读验证',
      type: 'custom',
      status: 'active',
      scopeType: 'tenant',
      defaultDataScopeType: 'all',
    },
  });
  expect(roleResponse.ok()).toBe(true);
  const rolePid = (await roleResponse.json()).data.pid;
  const treeResponse = await page.request.get('/api/permissions/tree');
  expect(treeResponse.ok()).toBe(true);
  const permissionTree = await treeResponse.json();
  const permissionIds = new Map<string, number>();
  interface PermissionNode { code: string; id: number; children?: PermissionNode[] }
  const collectPermission = (node: PermissionNode) => {
    permissionIds.set(node.code, node.id);
    (node.children ?? []).forEach(collectPermission);
  };
  permissionTree.data.forEach(collectPermission);
  const readId = permissionIds.get(`model.${code}.read`);
  expect(readId, 'published model must expose its read permission').toBeDefined();
  const grants = await page.request.put(`/api/permissions/matrix/${rolePid}/batch`, {
    data: [{ permissionId: readId, granted: true }],
  });
  expect(grants.ok()).toBe(true);
  const email = `${roleCode}@e2e.local`;
  const password = 'Test2026x';
  const userResponse = await page.request.post('/api/admin/users', {
    data: {
      email,
      displayName: '交付客户跟进只读验证',
      initialPassword: password,
      roleCodes: [roleCode],
      sendInviteEmail: false,
    },
  });
  expect(userResponse.ok()).toBe(true);
  // A browser login owns its BFF session. Do not inject backend JWTs as cookies.
  const readerContext = await browser.newContext({
    baseURL: new URL(listUrl).origin,
    storageState: { cookies: [], origins: [] },
    locale: 'zh-CN',
    viewport: { width: 1440, height: 1000 },
  });
  const reader = { context: readerContext, page: await readerContext.newPage() };
  try {
    await reader.page.goto('/login');
    await expect(reader.page.getByTestId('login-page-root')).toHaveAttribute('data-hydrated', 'true');
    await reader.page.locator('#identifier').fill(email);
    await reader.page.locator('#password').fill(password);
    await reader.page.locator('form button[type="submit"]').click();
    await expect(reader.page).not.toHaveURL(/\/login(?:$|\?)/);
    if (new URL(reader.page.url()).pathname === '/tenant-selection') {
      await reader.page.getByTestId(`space-business-${expectedTenantId}`).click();
      await expect(reader.page).not.toHaveURL(/\/tenant-selection(?:$|\?)/);
    }
    const identityResponse = await reader.page.request.get('/api/auth/me');
    expect(identityResponse.ok()).toBe(true);
    const identity = (await identityResponse.json()).data;
    expect(identity.user.email).toBe(email);
    expect(String(identity.user.tenantId)).toBe(expectedTenantId);
    expect(identity.permissions.roles.map((role: { code: string }) => role.code)).toContain(roleCode);
    const readerPermissions: string[] = identity.permissions.permissionCodes;
    expect(readerPermissions).toContain(`model.${code}.read`);
    for (const action of ['create', 'update', 'delete']) {
      expect(readerPermissions).not.toContain(`model.${code}.${action}`);
    }
    await info.attach('SC02-reader-identity', {
      body: JSON.stringify({ tenantId: identity.user.tenantId,
        roleCodes: identity.permissions.roles.map((role: { code: string }) => role.code),
        modelPermissions: readerPermissions.filter(permission => permission.startsWith(`model.${code}.`)),
      }), contentType: 'application/json',
    });
    // Reuse the exact runtime URL reached through the author's real preview.
    await reader.page.goto(listUrl);
    const readerRow = reader.page.locator('tr').filter({ hasText: customerName });
    await expect(readerRow).toBeVisible();
    await expect(reader.page.getByTestId('toolbar-btn-create')).not.toBeVisible();
    await expect(readerRow.getByTestId('row-action-edit')).not.toBeVisible();
    await expect(readerRow.getByTestId('row-action-more')).not.toBeVisible();
    const recordUrl = new URL(`/api/dynamic/${code}/${recordPid}`, listUrl);
    const readRecord = await reader.page.request.get(recordUrl.toString());
    expect(readRecord.ok()).toBe(true);
    expect((await readRecord.json()).data[amountField]).toBe(68000);
    const deniedWrite = await reader.page.request.put(recordUrl.toString(), {
      // This independently authenticated context does not inherit runner headers.
      // Reach backend permission enforcement rather than mistaking BFF CSRF for RBAC.
      headers: { Origin: recordUrl.origin, Referer: listUrl },
      data: { [amountField]: 999999 },
    });
    expect(deniedWrite.status()).toBe(403);
    const deniedBody = await deniedWrite.json();
    expect(String(deniedBody.code)).toBe('403');
    expect(JSON.stringify(deniedBody)).not.toContain('csrf_origin_rejected');
    expect(JSON.stringify(deniedBody)).toContain(`permissionCode: model.${code}.update`);
    const unchanged = await page.request.get(`/api/dynamic/${code}/${recordPid}`);
    expect((await unchanged.json()).data[amountField]).toBe(68000);
    await screenshot(reader.page, info, 'SC02-reader-cannot-write');
    await info.attach('SC02-readonly-enforcement', {
      body: JSON.stringify({
        roleCode,
        modelCode: code,
        recordPid,
        readStatus: readRecord.status(),
        deniedWriteStatus: deniedWrite.status(),
        deniedWriteBody: deniedBody,
        persistedAmount: 68000,
      }),
      contentType: 'application/json',
    });
  } finally {
    await reader.context.close();
  }
  // Recover a real server-owned Studio draft after a page restart. The standalone
  // sample cache must remain untouched before, during and after governed saving.
  const sampleKey = 'auraboot.unified-designer.sample';
  expect(await page.evaluate((key) => localStorage.getItem(key), sampleKey)).toBeNull();
  await page.goto(listUrl);
  await expect(row).toBeVisible();
  await page.getByTestId('header-tools').click();
  const entry = page.getByTestId('contextual-authoring-enter');
  await expect(entry).toHaveAccessibleName('配置此页');
  const openSession = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/authoring/sessions'
      && response.request().method() === 'POST');
  await entry.click();
  await expect(page.getByTestId('header-tools').locator('..')).toHaveJSProperty('open', false);
  const sessionResponse = await openSession;
  expect(sessionResponse.ok()).toBe(true);
  const authoringSession = (await sessionResponse.json()).data;
  expect(authoringSession.sessionPid).toMatch(/^[0-9A-Z]{26}$/);
  const recoverableList = findAuthoringList(authoringSession.snapshot);
  expect(recoverableList, 'real authoring snapshot must identify the generated list').not.toBeNull();
  const recoveryOutline = page.getByTestId(`outline-item-${recoverableList!.id}`);
  await expect(page.getByTestId('contextual-authoring-surface')).toBeVisible();
  await page.getByTestId('authoring-inspector-open').click();
  await page.getByRole('button', { name: '高级设置' }).click();
  await page.getByRole('dialog', { name: '进入应用设计中心' })
    .getByRole('button', { name: '继续到应用设计中心' }).click();
  await expect(page.getByTestId('unified-designer-workbench')).toBeVisible();
  const recoveredTitle = '客户跟进 · 恢复后保存';
  await recoveryOutline.click();
  await page.getByTestId('inspector-field-title').fill(recoveredTitle);
  await expect(page.getByTestId('designer-dirty-state')).toContainText('未保存');
  const recoveryPresent = () => page.evaluate((sessionPid) => Object.keys(localStorage).some((key) =>
    key.startsWith('auraboot:authoring-recovery:v2:studio:') && key.endsWith(':' + sessionPid)),
  authoringSession.sessionPid);
  await expect.poll(recoveryPresent).toBe(true);
  expect(await page.evaluate((key) => localStorage.getItem(key), sampleKey)).toBeNull();
  await page.reload();
  await expect(page.getByTestId('studio-save-reconciliation-feedback')).toContainText('尚未写入权威草稿');
  await recoveryOutline.click();
  await expect(page.getByTestId('inspector-field-title')).toHaveValue(recoveredTitle);
  const saveRecovery = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/authoring/sessions/${authoringSession.sessionPid}/studio-batches`
      && response.request().method() === 'POST');
  await page.getByTestId('designer-save').click();
  const recoveryResponse = await saveRecovery;
  expect(recoveryResponse.ok()).toBe(true);
  const savedRecovery = await recoveryResponse.json();
  expect(String(savedRecovery.code)).toBe('0');
  expect(savedRecovery.data.session.pagePid).toBe(authoringSession.pagePid);
  expect(JSON.stringify(savedRecovery.data.session.snapshot)).toContain(recoveredTitle);
  await expect(page.getByTestId('designer-dirty-state')).toContainText('已保存');
  await expect.poll(recoveryPresent).toBe(false);
  expect(await page.evaluate((key) => localStorage.getItem(key), sampleKey)).toBeNull();
  await page.reload();
  await recoveryOutline.click();
  await expect(page.getByTestId('inspector-field-title')).toHaveValue(recoveredTitle);
  expect(await page.evaluate((key) => localStorage.getItem(key), sampleKey)).toBeNull();
  await screenshot(page, info, 'SC02-server-studio-recovery-isolated-from-sample');
  await info.attach('SC02-studio-recovery-storage-boundary', {
    body: JSON.stringify({ pagePid: authoringSession.pagePid, sessionPid: authoringSession.sessionPid,
      revision: savedRecovery.data.session.revision, standaloneSampleCache: 'absent',
      realDraftSaved: true, browserRestartRecovered: true }),
    contentType: 'application/json',
  });
  await info.attach('SC02-model-identity', {
    body: JSON.stringify(
      { modelCode: code, modelPid: pid, fields: metadata.data, generated: generationBody.data },
      null,
      2,
    ),
    contentType: 'application/json',
  });
});

test('SC05-PAGE: import, refine, export, save and reopen a page definition', async ({
  page,
}, info) => {
  await page.goto('/home');
  const key = `launch_customer_${Date.now().toString(36)}`;
  const seeded = await page.request.post('/api/pages', {
    data: {
      name: key,
      pageKey: key,
      title: key,
      kind: 'detail',
      modelCode: 'tpm_customer',
      schemaVersion: 4,
      blocks: [
        {
          id: 'customer_section',
          blockType: 'detail-section',
          title: { 'zh-CN': '客户联系信息', en: 'Customer contact information' },
          columns: 12,
          fields: [],
        },
      ],
    },
  });
  expect(seeded.ok()).toBe(true);
  const seedBody = await seeded.json();
  expect(String(seedBody.code)).toBe('0');
  const pid = seedBody.data.pid;
  await menu(page, '页面配置');
  await page.getByTestId('list-search-input').fill(key);
  await page.getByTestId('list-search-input').press('Enter');
  const row = page.locator('tr').filter({ hasText: key });
  await row.getByText('统一设计器', { exact: true }).click();
  await expect(page.getByTestId('unified-designer-workbench')).toBeVisible();
  const imported = {
    schemaVersion: 4,
    id: key,
    pageKey: key,
    title: key,
    kind: 'detail',
    modelCode: 'tpm_customer',
    blocks: [
      {
        id: 'customer_section_imported',
        blockType: 'detail-section',
        title: { 'zh-CN': '交付客户跟进信息', en: 'Customer follow-up information' },
        columns: 12,
        fields: [],
      },
    ],
  };
  await page.getByTestId('designer-import-input').setInputFiles({
    name: 'customer.page.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported)),
  });
  await page.getByTestId('outline-item-customer_section_imported').click();
  await page.getByTestId('inspector-field-title').fill('客户经营与交付信息');
  const downloadEvent = page.waitForEvent('download');
  await page.getByTestId('designer-export').click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.page\.json$/);
  const exportedBytes = await readFile((await download.path())!);
  await info.attach('SC05-page-exported-editor-tree', {
    body: exportedBytes, contentType: 'application/json',
  });
  const exported = JSON.parse(exportedBytes.toString('utf8'));
  // Export retains the V3 editor tree; persistence serializes its synthetic root to flat V4.
  const exportedSections = blocksWithId(exported.blocks, 'customer_section_imported');
  expect(exportedSections).toHaveLength(1);
  expect(exportedSections[0].title)
    .toEqual({ 'zh-CN': '客户经营与交付信息', en: 'Customer follow-up information' });
  const save = page.waitForResponse(
    (r) => r.url().includes(`/api/pages/${pid}`) && r.request().method() === 'PUT',
  );
  await page.getByTestId('designer-save').click();
  expect(String((await (await save).json()).code)).toBe('0');
  await page.reload();
  await expect(page.getByTestId('outline-item-customer_section_imported')).toBeVisible();
  const persisted = await page.request.get(`/api/pages/${pid}`);
  const persistedPage = (await persisted.json()).data;
  expect(persistedPage.schemaVersion).toBe(4);
  const persistedSections = persistedPage.blocks.filter((block: { id: string }) => block.id === 'customer_section_imported');
  expect(persistedSections).toHaveLength(1);
  expect(persistedSections[0].title)
    .toEqual({ 'zh-CN': '客户经营与交付信息', en: 'Customer follow-up information' });
  await info.attach('SC05-page-persisted-flat-v4', {
    body: JSON.stringify(persistedPage), contentType: 'application/json',
  });
  await screenshot(page, info, 'SC05-page-template-reopened');
});

test('SC05-REPORT: design template import, refinement, export and persisted reopen', async ({
  page,
}, info) => {
  await page.goto('/home');
  await menu(page, '报表管理');
  await page.getByRole('button', { name: '新建报表', exact: true }).click();
  await expect(page.getByTestId('report-template-actions')).toBeVisible();
  await page.getByTestId('report-template-import-input').setInputFiles(templatePath);
  await expect(page.getByTestId('report-template-imported')).toBeVisible();
  const title = `客户分析与交付_${Date.now().toString(36)}`;
  await page.getByRole('textbox', { name: '报表标题', exact: true }).fill(title);
  const downloadEvent = page.waitForEvent('download');
  await page.getByTestId('report-template-export').click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(/\.report-template\.json$/);
  const raw = await readFile((await download.path())!, 'utf8');
  const dsl = parseReportTemplate(raw);
  expect(dsl.title).toBe(title);
  expect(dsl.dataSources.customers.modelCode).toBe('tpm_customer');
  expect(dsl.body).toHaveLength(2);
  await page.getByTestId('report-template-import-input').setInputFiles({
    name: 'invalid.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"not-a-template"}'),
  });
  await expect(page.getByTestId('report-template-error')).toBeVisible();
  await expect(page.getByRole('textbox', { name: '报表标题', exact: true })).toHaveValue(title);
  const save = page.waitForResponse(
    (r) => r.url().endsWith('/api/report-definitions') && r.request().method() === 'POST',
  );
  await page.getByTestId('report-designer-toolbar-btn-save').click();
  const saved = await (await save).json();
  expect(String(saved.code)).toBe('0');
  const pid = saved.data.pid;
  const read = await page.request.get(`/api/report-definitions/${pid}`);
  expect(read.ok()).toBe(true);
  expect((await read.json()).data.dsl.title).toBe(title);
  await menu(page, '报表管理');
  const row = page.locator('tr').filter({ hasText: title });
  await row.getByText('打开', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: '报表标题', exact: true })).toHaveValue(title);
  await screenshot(page, info, 'SC05-report-template-reopened');
  await info.attach('SC05-report-template-artifact', {
    body: raw,
    contentType: 'application/json',
  });
});
