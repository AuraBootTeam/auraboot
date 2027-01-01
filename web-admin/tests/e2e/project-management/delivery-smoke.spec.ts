import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';

const evidence = process.env.DELIVERY_EVIDENCE_ROOT;
if (!evidence) throw new Error('Set DELIVERY_EVIDENCE_ROOT to the runtime evidence round.');

test('customer delivery from menu through milestone completion @smoke', async ({ page }) => {
  const fixture = JSON.parse(await fs.readFile(path.join(evidence, 'fixture.json'), 'utf8'));
  const matrix = JSON.parse(await fs.readFile(path.join(evidence, 'acceptance-matrix.json'), 'utf8'));
  const network: unknown[] = [];
  page.on('response', async response => {
    if (/tpm_|datasource|activities/.test(response.url())) {
      try { network.push({ url: response.url(), status: response.status(), body: await response.json() }); } catch { /* Non-JSON assets are not API evidence. */ }
    }
  });
  const shot = async (id: string) => {
    const row = matrix.find((entry: { id: string }) => entry.id === id);
    if (!row) throw new Error(`Unregistered screenshot scenario: ${id}`);
    if (await page.getByTestId('object-section-overview').isVisible()) {
      await expect(page.getByTestId('collection-completion')).toBeVisible();
    }
    await expect(page.getByText('加载中...', { exact: true })).toHaveCount(0);
    await fs.mkdir(path.join(evidence, 'screenshots'), { recursive: true });
    await page.screenshot({ path: path.join(evidence, 'screenshots', `${id}.png`) });
    row.status = 'captured';
    await fs.writeFile(path.join(evidence, 'acceptance-matrix.json'), JSON.stringify(matrix, null, 2));
  };
  try {
    await page.goto('/login');
    await expect(page.getByTestId('login-page-root')).toHaveAttribute('data-hydrated', 'true');
    await page.locator('#identifier').fill(process.env.ADMIN_EMAIL!);
    await page.locator('#password').fill(process.env.ADMIN_PASSWORD!);
    await page.locator('form button[type=submit]').click();
    await page.waitForURL(url => !url.pathname.includes('/login'));
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByTestId('dashboard-block-project-count')).toContainText('8');
    await expect(page.getByTestId('dashboard-block-project-budget')).toContainText('594,000');
    await expect(page.getByTestId('dashboard-block-delivery-projects')).toContainText('华辰制造');
    await expect(page.getByTestId('dashboard-block-delivery-stages').locator('canvas').first()).toBeVisible();
    await expect(page.getByTestId('dashboard-block-team-work')).toContainText('华辰制造');
    await expect(page.getByTestId('dashboard-block-team-load').locator('canvas').first()).toBeVisible();
    await page.screenshot({ path: path.join(evidence!, 'delivery-home.png'), fullPage: true });
    const desktop = page.viewportSize();
    if (!desktop) throw new Error('The delivery test requires a fixed viewport');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('sidebar')).not.toBeInViewport();
    const shortcuts = page.getByTestId('dashboard-block-delivery-actions');
    for (const label of ['项目总览', '交付报价', '事项与排期', '里程碑']) {
      const link = shortcuts.getByTestId('shortcut-row').filter({ hasText: label });
      await expect(link).toBeInViewport({ ratio: 1 });
      await link.click({ trial: true });
    }
    await expect(shortcuts.getByTestId('shortcuts-more-button')).toHaveCount(0);
    await page.screenshot({ path: path.join(evidence!, 'delivery-home-mobile.png') });
    await page.setViewportSize(desktop);
    await page.getByTestId('shortcut-row').filter({ hasText: '项目总览' }).click();
    await expect(page).toHaveURL(/\/p\/tpm_project$/);
    await page.getByTestId('sidebar').getByRole('link', { name: '项目', exact: true }).click();
    const projectName = fixture.projects[0].name;
    const projectRow = () => page.getByRole('row').filter({ hasText: projectName });
    await expect(projectRow()).toContainText('华辰制造');
    await expect(page.getByRole('row').filter({ hasText: '远航物流' })).toBeVisible();
    await expect(projectRow()).toContainText('林晓');
    await expect(projectRow()).toContainText('PRJ-2026-021');
    await expect(projectRow().getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68');
    await expect(page.getByTestId('tab-all')).toContainText('8');
    await expect(page.getByTestId('tab-acceptance')).toContainText('1');
    await expect(page.getByTestId('tab-completed')).toContainText('2');
    await expect(page.getByTestId('workspace-breadcrumb')).toContainText('项目管理');
    // The workspace shell transitions from the global width after navigation.
    const sidebar = page.getByTestId('sidebar');
    await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(216);
    await shot('P01');
    const downloadEvent = page.waitForEvent('download');
    await page.getByTestId('workspace-export').click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    await download.saveAs(path.join(evidence, 'projects.xlsx'));
    expect((await fs.stat(path.join(evidence, 'projects.xlsx'))).size).toBeGreaterThan(1000);
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await expect(page.locator('#tpm_pj_name')).toBeVisible();
    await expect(page.getByTestId('ai-fill-banner')).toHaveCount(0);
    await expect(page.getByText('基本信息', { exact: true })).toBeVisible();
    await expect(page.getByTestId('form-guidance')).toContainText('拆分交付里程碑');
    await expect(page.getByTestId('form-action-footer')).toHaveCSS('position', 'fixed');
    await expect(page.getByTestId('form-section-supplement')).not.toHaveAttribute('open', '');
    await expect(page.getByText('交付计划', { exact: true })).toBeVisible();
    await shot('P02');
    await page.getByTestId('form-btn-submit').click();
    await expect(page.getByText(/请.*项目名称|项目名称.*(必填|不能为空)/).last()).toBeVisible();
    await shot('P03');
    await page.getByTestId('form-btn-cancel').click();
    await projectRow().getByRole('button', { name: /查看|详情/ }).click();
    await expect(page.getByTestId('object-summary').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68');
    await expect(page.getByTestId('collection-completion')).toHaveText('2 / 4 已完成');
    await expect(page.getByTestId('collection-focus')).toContainText('核心功能联调');
    await expect(page.getByTestId('object-section-overview')).toContainText('张经理 · 采购部');
    await expect(page.getByTestId('object-section-overview').getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(4);
    await expect(page.getByTestId('attachment-download-0')).toContainText('项目需求范围说明.pdf');
    await expect(page.getByTestId('detail-workspace-aside')).toBeVisible();
    const milestone = page.getByRole('row').filter({ hasText: '核心功能联调' });
    await expect(milestone).toContainText('待达成');
    await shot('P04');
    await page.getByTestId('toolbar-btn-edit').click();
    await expect(page.locator('#tpm_pj_name')).toHaveValue(projectName);
    await expect(page.getByTestId('select-trigger-tpm_pj_customer_id')).toHaveValue('华辰制造');
    await expect(page.getByTestId('workspace-breadcrumb')).toContainText('编辑项目');
    await shot('P22');
    await page.getByTestId('form-btn-cancel').click();
    await expect(page.getByTestId('object-summary').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68');
    await page.getByTestId('detail-toolbar-more').locator('summary').click();
    await expect(page.getByTestId('toolbar-btn-submit_acceptance')).toBeVisible();
    await shot('P23');
    await page.getByTestId('detail-toolbar-more').locator('summary').click();
    await milestone.getByRole('button', { name: '完成里程碑', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await shot('P05');
    const commandResponse = page.waitForResponse(response => response.url().includes('/execute/tpm:reach_milestone') && response.request().method() === 'POST');
    await page.getByRole('dialog').getByRole('button', { name: /确认|确定/ }).click();
    const response = await commandResponse;
    const payload = response.request().postDataJSON();
    expect(payload.targetRecordPid).toBe(fixture.projects[0].milestones[2]);
    const body = await response.json();
    expect(body.code).toBe('0');
    expect(body.data.phaseReached).toBe('completed');
    await expect(milestone).toContainText('已达成');
    await expect(milestone.getByRole('button', { name: '完成里程碑', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('collection-completion')).toHaveText('3 / 4 已完成');
    await expect(page.getByTestId('object-summary').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68');
    await expect(page.getByTestId('detail-workspace-aside')).toContainText('核心功能联调');
    await expect(page.getByTestId('collection-focus')).toContainText('验收与上线');
    await shot('P06');
    await page.reload();
    await expect(page.getByTestId('collection-completion')).toHaveText('3 / 4 已完成');
    await expect(page.getByTestId('object-summary').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68');
    await expect(milestone).toContainText('已达成');
    await expect(page.getByTestId('detail-workspace-aside')).toContainText('核心功能联调');
    await shot('P07');
    await page.getByTestId('toolbar-btn-update_progress').click();
    await expect(page.getByTestId('form-dialog')).toBeVisible();
    await shot('P13');
    await page.getByTestId('form-dialog-field-tpm_pj_progress').fill('72');
    const progressResponse = page.waitForResponse(response => response.url().includes('/execute/tpm:update_progress') && response.request().method() === 'POST');
    await page.getByTestId('form-dialog-submit').click();
    const reported = await progressResponse;
    expect(reported.request().postDataJSON().payload.tpm_pj_progress).toBe(72);
    expect((await reported.json()).data.phaseReached).toBe('completed');
    await expect(page.getByTestId('object-summary').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '72');
    await page.reload();
    await expect(page.getByTestId('field-history')).toContainText('68');
    await expect(page.getByTestId('field-history')).toContainText('72');
    await shot('P14');
    await page.getByRole('tab', { name: /^任务与里程碑/ }).click();
    await expect(page.getByTestId('collection-completion')).toHaveText('3 / 4 已完成');
    await shot('P15');
    await page.getByRole('tab', { name: /^合同与附件/ }).click();
    await expect(page.getByTestId('attachment-download-0')).toBeVisible();
    const fileDownload = page.waitForEvent('download');
    await page.getByTestId('attachment-download-0').click();
    const pdf = await fileDownload;
    expect(pdf.suggestedFilename()).toBe('项目需求范围说明.pdf');
    await pdf.saveAs(path.join(evidence, 'downloaded-scope.pdf'));
    expect((await fs.readFile(path.join(evidence, 'downloaded-scope.pdf'))).subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(await fs.readFile(path.join(evidence, 'downloaded-scope.pdf'))).toEqual(await fs.readFile(path.join(evidence, '项目需求范围说明.pdf')));
    await shot('P16');
    await page.getByRole('tab', { name: '变更记录', exact: true }).click();
    await expect(page.getByTestId('field-history')).toContainText('72');
    await shot('P17');

    await page.getByTestId('sidebar').getByRole('link', { name: '项目', exact: true }).click();
    await page.getByTestId('tab-acceptance').click();
    await expect(page.getByRole('row').filter({ hasText: '远航物流' })).toBeVisible();
    await expect(projectRow()).toHaveCount(0);
    await shot('P08');
    await page.getByTestId('tab-all').click();
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await page.getByTestId('user-select-trigger-tpm_pj_owner_user').click();
    await expect(page.getByTestId('user-select-search-tpm_pj_owner_user')).toBeVisible();
    await page.getByTestId('user-select-search-tpm_pj_owner_user').fill('林晓');
    await expect(page.getByText('林晓', { exact: true }).last()).toBeVisible();
    await shot('P09');
    await page.getByText('林晓', { exact: true }).last().click();
    const newProjectName = '华辰制造 · 合同协作门户';
    await page.locator('#tpm_pj_name').fill(newProjectName);
    await page.getByTestId('select-trigger-tpm_pj_customer_id').click();
    await page.getByRole('option', { name: '华辰制造', exact: true }).click();
    await expect(page.getByTestId('select-trigger-tpm_pj_customer_id')).toHaveValue('华辰制造');
    await page.locator('#tpm_pj_description').fill('统一合同审批、版本管理与交付归档。（虚构示例数据）');
    await page.locator('#tpm_pj_budget').fill('36000');
    await page.locator('#tpm_pj_risk_summary').fill('客户合同模板的版本需确认。');
    await page.locator('#tpm_pj_next_action').fill('林晓于本周五前确认合同模板。');
    await page.getByTestId('form-section-supplement').locator('summary').click();
    await page.locator('#tpm_pj_notes').fill('真实浏览器创建并上传附件');
    const uploadResponse = page.waitForResponse(response => response.url().includes('/api/file/upload') && response.request().method() === 'POST');
    await page.getByTestId('form-field-tpm_pj_files').locator('input[type=file]').setInputFiles({ name: 'delivery-notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Delivery review notes: scope agreed.') });
    expect((await (await uploadResponse).json()).code).toBe('0');
    await expect(page.getByTestId('form-field-tpm_pj_files')).toContainText('delivery-notes.txt');
    await shot('P11');
    await page.getByTestId('form-field-tpm_pj_files').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('form-field-tpm_pj_files')).toBeInViewport();
    await page.screenshot({ path: path.join(evidence, 'screenshots', 'P11-supplement.png') });
    const createResponse = page.waitForResponse(response => response.url().includes('/execute/tpm:create_project') && response.request().method() === 'POST');
    await page.getByTestId('form-btn-submit').click();
    const createdResponse = await createResponse;
    expect(createdResponse.request().postDataJSON().payload.tpm_pj_customer_id).toBe(fixture.customers['华辰制造']);
    expect((await createdResponse.json()).data.phaseReached).toBe('completed');
    const newRow = page.getByRole('row').filter({ hasText: newProjectName });
    await expect(newRow).toContainText('林晓');
    await page.reload();
    await expect(newRow).toContainText('华辰制造');
    // Verify through the logged-in browser's same-origin httpOnly session.
    // Do not extract a JWT or create a second, independently authenticated client.
    const liveDelivery = await page.evaluate(async () => {
      const response = await fetch('/api/datasource/list?datasourceId=nq%3Atpm_delivery_brief&format=records&maxItems=100', { credentials: 'same-origin' });
      return { status: response.status, body: await response.json() };
    });
    expect(liveDelivery.status).toBe(200);
    const liveDeliveryBody = liveDelivery.body;
    expect(String(liveDeliveryBody.code)).toBe('0');
    const liveRows = liveDeliveryBody.data.records ?? liveDeliveryBody.data;
    expect(liveRows.find((row: any) => row.project_name === newProjectName)?.customer_name).toBe('华辰制造');
    await shot('P12');
    await newRow.getByRole('button', { name: '查看', exact: true }).click();
    await expect(page.getByTestId('attachment-download-0')).toHaveText(/delivery-notes.txt/);
    const noteDownload = page.waitForEvent('download');
    await page.getByTestId('attachment-download-0').click();
    const notes = await noteDownload;
    await notes.saveAs(path.join(evidence, 'downloaded-notes.txt'));
    expect(await fs.readFile(path.join(evidence, 'downloaded-notes.txt'), 'utf8')).toBe('Delivery review notes: scope agreed.');
    await expect(page.getByTestId('object-section-delivery-priorities')).toContainText('客户合同模板的版本需确认。');
    await shot('P18');
    await page.getByTestId('toolbar-btn-edit').click();
    await page.getByTestId('form-section-supplement').locator('summary').click();
    await page.locator('#tpm_pj_notes').fill('客户已确认交付范围，附件保存并可下载。');
    await page.locator('#tpm_pj_risk_summary').fill('合同模板已确认，暂无阻塞。');
    await page.locator('#tpm_pj_next_action').fill('林晓安排下周一用户培训。');
    const editResponse = page.waitForResponse(response => response.url().includes('/execute/tpm:update_project') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '保存项目', exact: true }).click();
    const edited = await editResponse;
    expect(edited.request().postDataJSON().payload.tpm_pj_risk_summary).toBe('合同模板已确认，暂无阻塞。');
    expect(edited.request().postDataJSON().payload.tpm_pj_next_action).toBe('林晓安排下周一用户培训。');
    expect(edited.request().postDataJSON().payload.tpm_pj_notes).toBe('客户已确认交付范围，附件保存并可下载。');
    expect((await edited.json()).data.phaseReached).toBe('completed');
    await newRow.getByRole('button', { name: '查看', exact: true }).click();
    await expect(page.getByTestId('object-section-overview')).toContainText('客户已确认交付范围，附件保存并可下载。');
    await expect(page.getByTestId('object-section-delivery-priorities')).toContainText('合同模板已确认，暂无阻塞。');
    await expect(page.getByTestId('object-section-delivery-priorities')).toContainText('林晓安排下周一用户培训。');
    await page.reload();
    await expect(page.getByTestId('object-section-overview')).toContainText('客户已确认交付范围，附件保存并可下载。');
    await expect(page.getByTestId('object-section-delivery-priorities')).toContainText('合同模板已确认，暂无阻塞。');
    await expect(page.getByTestId('object-section-delivery-priorities')).toContainText('林晓安排下周一用户培训。');
    await shot('P19');
    await fs.writeFile(path.join(evidence, 'completed-command.json'), JSON.stringify({ request: payload, response: body }, null, 2));
  } finally {
    await fs.writeFile(path.join(evidence, 'browser-network.json'), JSON.stringify(network, null, 2));
  }
});


test('delivery viewer can inspect progress but cannot edit or complete @smoke', async ({ page }) => {
  const fixture = JSON.parse(await fs.readFile(path.join(evidence, 'fixture.json'), 'utf8'));
  await page.goto('/login');
  await expect(page.getByTestId('login-page-root')).toHaveAttribute('data-hydrated', 'true');
  await page.locator('#identifier').fill(fixture.viewerEmail);
  await page.locator('#password').fill(process.env.DELIVERY_SAMPLE_PASSWORD || process.env.ADMIN_PASSWORD!);
  await page.locator('form button[type=submit]').click();
  await page.waitForURL(url => !url.pathname.includes('/login'));
  await page.getByTestId('sidebar').getByRole('link', { name: '项目', exact: true }).click();
  await expect(page.getByRole('button', { name: '新建项目', exact: true })).toHaveCount(0);
  await page.getByRole('row').filter({ hasText: fixture.projects[0].name }).getByRole('button', { name: /查看|详情/ }).click();
  await expect(page.getByTestId('object-summary').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '72');
  await expect(page.getByTestId('collection-completion')).toHaveText('3 / 4 已完成');
  await expect(page.getByRole('button', { name: '编辑项目', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('toolbar-btn-update_progress')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '完成里程碑', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('collection-completion')).toHaveText('3 / 4 已完成');
  await expect(page.getByText('加载中...', { exact: true })).toHaveCount(0);
  const atlas = JSON.parse(await fs.readFile(path.join(evidence, 'quotation.json'), 'utf8'));
  for (const pathName of ['/api/dynamic/atq_quote/' + atlas.quotePid, '/api/dynamic/atq_line/list']) {
    const denied = await page.evaluate(async url => {
      const response = await fetch(url);
      return { status: response.status, data: (await response.json()).data };
    }, pathName);
    expect(denied.status).toBe(403);
    expect(denied.data == null).toBe(true);
  }
  await page.screenshot({ path: path.join(evidence, 'screenshots', 'P10.png') });
  const matrix = JSON.parse(await fs.readFile(path.join(evidence, 'acceptance-matrix.json'), 'utf8'));
  matrix.find((row: { id: string }) => row.id === 'P10').status = 'captured';
  await fs.writeFile(path.join(evidence, 'acceptance-matrix.json'), JSON.stringify(matrix, null, 2));
});


test('assigned view resolves the signed-in member and preserves shared attachments @smoke', async ({ page }) => {
  const fixture = JSON.parse(await fs.readFile(path.join(evidence, 'fixture.json'), 'utf8'));
  await page.goto('/login');
  await expect(page.getByTestId('login-page-root')).toHaveAttribute('data-hydrated', 'true');
  await page.locator('#identifier').fill('delivery-lin');
  await page.locator('#password').fill(process.env.DELIVERY_SAMPLE_PASSWORD || process.env.ADMIN_PASSWORD!);
  await page.locator('form button[type=submit]').click();
  await page.waitForURL(url => !url.pathname.includes('/login'));
  await page.getByTestId('sidebar').getByRole('link', { name: '项目', exact: true }).click();
  await expect(page.getByTestId('tab-mine')).toContainText('3');
  await page.getByTestId('tab-mine').click();
  await expect(page.getByRole('row').filter({ hasText: fixture.projects[0].name })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: fixture.projects[1].name })).toHaveCount(0);
  const matrix = JSON.parse(await fs.readFile(path.join(evidence, 'acceptance-matrix.json'), 'utf8'));
  await page.screenshot({ path: path.join(evidence, 'screenshots', 'P20.png') });
  matrix.find((row: { id: string }) => row.id === 'P20').status = 'captured';
  await page.getByRole('row').filter({ hasText: '华辰制造 · 合同协作门户' }).getByRole('button', { name: '查看', exact: true }).click();
  const downloadEvent = page.waitForEvent('download');
  await page.getByTestId('attachment-download-0').click();
  const download = await downloadEvent;
  await download.saveAs(path.join(evidence, 'member-downloaded-notes.txt'));
  expect(await fs.readFile(path.join(evidence, 'member-downloaded-notes.txt'), 'utf8')).toBe('Delivery review notes: scope agreed.');
  await page.screenshot({ path: path.join(evidence, 'screenshots', 'P21.png') });
  matrix.find((row: { id: string }) => row.id === 'P21').status = 'captured';
  await fs.writeFile(path.join(evidence, 'acceptance-matrix.json'), JSON.stringify(matrix, null, 2));
});

test('first login exposes the quotation, eight personal views and linked dashboard @smoke', async ({ page }) => {
  test.setTimeout(150_000);
  const atlas = JSON.parse(await fs.readFile(path.join(evidence!, 'quotation.json'), 'utf8'));
  await page.goto('/login');
  await expect(page.getByTestId('login-page-root')).toHaveAttribute('data-hydrated', 'true');
  await page.locator('#identifier').fill(process.env.ADMIN_EMAIL!);
  await page.locator('#password').fill(process.env.ADMIN_PASSWORD!);
  await page.locator('form button[type=submit]').click();
  await page.waitForURL(url => !url.pathname.includes('/login'));
  const sidebar = page.getByTestId('sidebar');
  const menu = async (name: string) => {
    const link = sidebar.getByRole('link', { name, exact: true });
    await expect(sidebar.getByText('交付报价与分析', { exact: true })).toBeVisible();
    if (!await link.isVisible()) await sidebar.getByText('交付报价与分析', { exact: true }).click();
    await link.click();
  };
  const main = page.locator('main');
  const capture = async (name: string) => {
    await page.mouse.move(5, 5);
    await page.screenshot({ path: path.join(evidence!, 'atlas-' + name + '.png'), fullPage: true });
  };
  await menu('交付报价单');
  await expect(main).toContainText('华辰制造 · 供应链协同平台交付报价');
  await capture('quotes');
  // The page bootstrap now includes the view inventory, so no second request is required.
  const initial = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/dynamic/atq_line_list/page-initial',
  );
  await menu('交付事项 · 多视图');
  const response = await initial;
  expect(response.status()).toBe(200);
  const payload = await response.json();
  expect(String(payload.code)).toBe('0');
  const savedViews: Array<{ pid: string; name: string; modelCode: string; pageKey: string }> =
    payload.data.settings.views.accessible;
  expect(savedViews).toHaveLength(8);
  expect(new Set(savedViews.map(view => view.pid)).size).toBe(8);
  for (const view of savedViews) {
    expect(view.modelCode).toBe('atq_line');
    expect(view.pageKey).toBe('atq_line_list');
  }
  await expect(page).toHaveURL(url => url.pathname === '/p/atq_line');
  await expect(page.getByTestId('view-selector-trigger')).toContainText('交付清单');
  const views = [
    ['table', '交付清单', '需求与流程梳理'], ['kanban', '执行看板', '数据模型与业务页面'],
    ['calendar', '计划日历', '需求与流程梳理'], ['gallery', '交付画册', '需求与流程梳理'],
    ['gantt', '甘特进度', '6 个任务'], ['tree', '事项层级', '6 个节点'],
    ['timeline', '人员排期', '林晓'], ['form', '事项登记', '登记交付事项'],
  ];
  for (const [kind, name, content] of views) {
    const selector = page.getByTestId('view-selector-trigger');
    await selector.click();
    await page.getByRole('option').filter({ hasText: name }).first().click();
    const selected = savedViews.find(view => view.name === name);
    if (!selected?.pid) throw new Error('Missing saved view: ' + name);
    await expect(page).toHaveURL(url => url.searchParams.get('view') === selected.pid);
    await expect(selector).toContainText(name);
    await expect(main).toContainText(content);
    if (kind === 'gallery') {
      const images = main.locator('img[src*="/api/file/download/"]');
      await expect(images).toHaveCount(6);
      await images.evaluateAll(async nodes => Promise.all(nodes.map(node => (node as HTMLImageElement).decode())));
    }
    if (kind === 'tree') {
      await main.getByText('全部展开', { exact: true }).click();
      await expect(main).toContainText('业务规则与接口联调');
    }
    if (kind === 'form') {
      await expect(main.locator('input[name=atq_quantity]')).toBeVisible();
      await expect(main.locator('input[name=atq_start]')).toHaveAttribute('type', 'date');
      const parent = main.getByRole('combobox', { name: '所属报价单' });
      await parent.click();
      await page.getByRole('option').filter({ hasText: '华辰制造 · 供应链协同平台交付报价' }).first().click();
      await expect(main.locator('input[name=atq_quote_id]')).toHaveValue(atlas.quotePid);
    }
    if (kind === 'kanban') {
      const source = page.getByTestId('kanban-card').filter({ hasText: '需求与流程梳理' });
      const target = page.getByTestId('kanban-column-body').filter({ hasText: '数据治理与质量核对' });
      // Negative text checks alone also pass before the destination column mounts.
      await expect(source).toBeVisible();
      await expect(target).toBeVisible();
      await expect(target).not.toContainText('需求与流程梳理');
      const card = await source.boundingBox();
      const column = await target.boundingBox();
      if (!card || !column) throw new Error('Kanban card and destination must both be laid out before dragging');
      const updated = page.waitForResponse(r => r.request().method() === 'PUT' &&
        r.url().endsWith('/api/dynamic/atq_line_list/' + atlas.linePids.discovery));
      await page.mouse.move(card.x + 80, card.y + 20);
      await page.mouse.down();
      await page.mouse.move(card.x + 100, card.y + 20, { steps: 6 });
      await page.mouse.move(column.x + 60, column.y + 30, { steps: 40 });
      await page.mouse.up();
      const result = await updated;
      expect(result.ok()).toBe(true);
      expect(String((await result.json()).code)).toBe('0');
      await expect(target).toContainText('需求与流程梳理');
      await page.reload();
      await expect(selector).toBeVisible();
      if (!(await selector.innerText()).includes(name)) {
        await selector.click();
        await page.getByRole('option').filter({ hasText: name }).first().click();
      }
      await expect(target).toContainText('需求与流程梳理');
    }
    await capture(kind);
  }
  await page.setViewportSize({ width: 1610, height: 1650 });
  await menu('报价驾驶舱');
  // The detail table and each chart complete separate requests. Wait for all four
  // plots to paint and finish animating before retaining a browser receipt.
  const chartsReady = async () => {
    for (const id of ['category-share', 'item-budget', 'effort-price', 'effort-category', 'work-mix', 'value-share']) {
      const chart = page.getByTestId('dashboard-block-' + id).locator('canvas').first();
      await expect(chart).toBeVisible();
      await expect.poll(() => chart.evaluate(async (node: HTMLCanvasElement) => {
        if (!node.width || !node.height) return false;
        const painted = node.toDataURL();
        const blank = document.createElement('canvas');
        blank.width = node.width;
        blank.height = node.height;
        if (painted === blank.toDataURL()) return false;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return painted === node.toDataURL();
      })).toBe(true);
    }
  };
  const amount = main.getByText('¥120,000', { exact: true }).first();
  await expect(amount).toBeVisible();
  await expect(main).toContainText('上线陪跑与问题跟进');
  await expect(page.getByTestId('dashboard-block-line-count')).toContainText('6');
  await expect(page.getByTestId('dashboard-block-day-count')).toContainText('62');
  await chartsReady();
  await capture('dashboard');
  await main.locator('select').first().selectOption({ label: '应用搭建' });
  await expect(main.getByText('¥48,000', { exact: true }).first()).toBeVisible();
  await expect(main).toContainText('数据模型与业务页面');
  await expect(main).not.toContainText('上线陪跑与问题跟进');
  await expect(page.getByTestId('dashboard-block-line-count')).toContainText('2');
  await expect(page.getByTestId('dashboard-block-day-count')).toContainText('24');
  await chartsReady();
  await capture('filtered');
  await main.getByRole('button', { name: /重置/ }).first().click();
  await expect(amount).toBeVisible();
  await page.reload();
  await amount.click();
  await expect(page).toHaveURL(url => url.pathname === '/p/atq_quote/view/' + atlas.quotePid);
  await expect(main).toContainText('华辰制造 · 供应链协同平台交付报价');
  const row = await page.evaluate(async pid => {
    const response = await fetch('/api/dynamic/atq_quote/' + pid);
    if (!response.ok) throw new Error('Quotation read failed: ' + response.status);
    return (await response.json()).data;
  }, atlas.quotePid);
  const fixture = JSON.parse(await fs.readFile(path.join(evidence!, 'fixture.json'), 'utf8'));
  expect(row.atq_project).toBe(fixture.projects[0].pid);
  expect(Number(row.atq_budget)).toBe(128000);
  await capture('quotation');
  const evaluate = (decisionCode: string, data: Record<string, unknown>) =>
    page.evaluate(async body => {
      const response = await fetch('/api/decision/evaluate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Decision evaluation failed: ' + response.status);
      return (await response.json()).data;
    }, { decisionCode, context: { record: { recordPid: atlas.quotePid, data } } });
  const traces = [];
  for (const [risk, route, minutes] of [['normal', 'standard', 480], ['high', 'enhanced', 120]] as const) {
    const decision = await evaluate('tpm_acceptance_route', {
      tpm_ac_amount: 120000, tpm_ac_risk: risk, tpm_ac_open_issues: 0, tpm_ac_materials_complete: true,
    });
    expect(decision.status).toBe('MATCHED');
    expect(decision.outputs.route).toBe(route);
    expect(decision.traceId).toBeTruthy();
    const deadline = await evaluate('tpm_acceptance_deadline', { targetKey: 'tpm_' + route + '_review' });
    expect(deadline.status).toBe('MATCHED');
    expect(deadline.outputs.deadlineMinutes).toBe(minutes);
    expect(deadline.traceId).toBeTruthy();
    traces.push(decision, deadline);
  }
  await page.goto('/p/decisionops_definitions');
  await expect(main).toContainText('交付验收 · 审批分级');
  await expect(main).toContainText('交付验收 · 处理时限');
  await capture('decisions');
  const failedProbes: number[] = [];
  page.on('response', response => {
    if (response.url().includes('/record-share/manage-capability') && !response.ok()) {
      failedProbes.push(response.status());
    }
  });
  for (const [key, label] of [['route', '审批分级'], ['deadline', '处理时限']]) {
    await page.goto('/p/decisionops_definitions/view/tpm_acceptance_' + key);
    await expect(main).toContainText('交付验收 · ' + label);
    await expect(main.getByTestId('dda-version-actions')).toBeVisible();
    await capture('decision-' + key);
  }
  expect(failedProbes).toEqual([]);
  await fs.writeFile(path.join(evidence!, 'delivery-routing.json'), JSON.stringify(traces, null, 2));
});
