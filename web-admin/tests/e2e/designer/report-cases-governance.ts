import { provisionOwnedTenantUser } from '../../helpers/owned-tenant-user';
import { openAsRole } from '../rbac/rbac-helpers';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  type Scenario,
  id,
  load,
  post,
  save,
  seed,
  actor,
  sealBlock,
  publishEntry,
  portalApi,
  adminApi,
} from './report-dataset-support';

export const checkPO01MoveAReportFavoriteShareOpen: Scenario = async ({ page, request }) => {
  const { cmd, code } = await publishEntry(request);
  const folder = code + '/华东';
  await page.goto('/report-designer');
  await page.getByText(/目录管理与访问统计|Folders and readership/).click({ timeout: 30000 });
  await page.getByLabel(/管理报表|Manage report/).selectOption(cmd.pid);
  await page.getByLabel(/移动到目录|Move to folder/).fill(folder);
  await page.getByRole('button', { name: /移动报表|Move report/ }).click();
  await expect(page.getByText(/已保存，读者|Saved and applied/)).toBeVisible();
  expect(
    (
      await request.post(adminApi, {
        data: { action: 'MOVE', pid: cmd.pid, folder: 'other', revision: 0 },
      })
    ).status(),
  ).toBe(409);
  await page.reload();
  await page.getByLabel(/业务目录|Folder/, { exact: true }).selectOption(code);
  const card = page.getByTestId('portal-' + cmd.pid);
  await expect(card).toContainText(folder);
  await card.getByRole('button', { name: /收藏报表|Favorite report/ }).click();
  await expect(card.getByRole('button', { name: /取消收藏|Unfavorite/ })).toBeVisible();
  await card.getByRole('button', { name: /复制分享链接|Copy link/ }).click();
  await expect(page.getByText(/链接已复制|Link copied|https?:.*reports\/view/)).toBeVisible();
  await page.getByRole('button', { name: /填报中心|Data entry/ }).click();
  const visit = page.waitForResponse(
    (r) => r.url().endsWith(portalApi) && r.request().method() === 'POST',
  );
  await card.getByRole('link').click();
  expect((await visit).ok()).toBeTruthy();
  await page.getByText(/返回目录|Back to library/).click();
  for (const name of [/最近访问|Recent/, /我的收藏|Favorites/]) {
    await page.getByRole('button', { name }).click();
    await expect(card).toBeVisible();
  }
  await page.screenshot({ path: test.info().outputPath('portal.png') });
  await card.getByRole('button', { name: /取消收藏|Unfavorite/ }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: /任务与订阅|Jobs and subscriptions/ }).click();
  await page.getByRole('searchbox').fill(code);
  await card.getByRole('link').click();
  await expect(page.getByTestId('report-runtime')).toHaveAttribute('open', '');
  const admin = (await (await request.get(adminApi)).json()).data;
  expect(admin.reports.find((r: { pid: string }) => r.pid === cmd.pid)).toMatchObject({
    readers: 1,
    folder,
  });
  expect(
    admin.events
      .filter((r: { report_pid: string }) => r.report_pid === cmd.pid)
      .map((r: { action: string }) => r.action),
  ).toEqual(expect.arrayContaining(['MOVE', 'OPEN', 'FAVORITE', 'SHARE']));
};

export const checkPO02InheritedAudienceAndOperationLimitsRevoke: Scenario = async ({
  page,
  browser,
  request,
}) => {
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
    'all',
    false,
  );
  try {
    const client = reader.page.request,
      folder = id();
    const { doc } = await seed(request, request, true);
    const { pid } = await save(request, id(), doc);
    await post(request, '/api/report-publications/' + pid, {
      action: 'PUBLISH',
      revision: 1,
      expected: 0,
      role: '*',
    });
    await post(request, adminApi, { action: 'MOVE', folder: folder + '/Orders', pid, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'role',
      subject: reader.roleCode,
      print: false,
      share: false,
      export: true,
      entry: true,
      schedule: true,
    };
    expect((await client.post(adminApi, { data: policy })).ok()).toBeFalsy();
    await post(request, adminApi, policy);
    const list = async () =>
      (await (await client.get('/api/report-library?pid=' + pid)).json()).data;
    expect((await list())[0].place.export).toBe(true);
    await post(client, portalApi, { action: 'FAVORITE', pid, favorite: true });
    expect(
      (await (await request.get(portalApi)).json()).data.some(
        (r: { pid: string }) => r.pid === pid,
      ),
    ).toBe(false);
    const submit = () =>
      client.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication: 1,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
        },
      });
    const run = (await (await submit()).json()).data;
    const exportFile = (runId: string) =>
      client.post('/api/report-runs/' + runId + '/exports?format=pdf', {
        headers: { 'Idempotency-Key': id() },
      });
    const job = (await (await exportFile(run.runId)).json()).data.jobId;
    await expect
      .poll(async () => (await (await client.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 25000,
      })
      .toBe('SUCCEEDED');
    const url = '/api/report-artifacts/' + job + '/content';
    expect((await client.get(url)).ok()).toBeTruthy();
    const printCopy = (rid: string) => client.get('/api/report-runs/' + rid + '/print');
    const share = () => client.post(portalApi, { data: { action: 'SHARE', pid } });
    expect((await printCopy(run.runId)).status()).toBe(403);
    expect((await share()).status()).toBe(403);
    await reader.page.goto('/report-designer');
    await reader.page.getByLabel(/业务目录|Folder/, { exact: true }).selectOption(folder);
    const card = reader.page.getByTestId('portal-' + pid);
    await expect(card).toBeVisible({ timeout: 25000 });
    await expect(card.getByRole('button', { name: /复制分享链接|Copy link/ })).toHaveCount(0);
    await post(request, adminApi, {
      ...policy,
      revision: 1,
      export: false,
      print: true,
      share: true,
    });
    expect((await list())[0].place.export).toBe(false);
    expect((await client.get(url)).ok()).toBeFalsy();
    const newRun = (await (await submit()).json()).data;
    expect(newRun.state).toBe('SUCCEEDED');
    expect((await exportFile(newRun.runId)).status()).toBe(403);
    expect((await share()).ok()).toBeTruthy();
    const printed = await printCopy(newRun.runId);
    expect(printed.headers()['content-disposition']).toContain('inline');
    expect(printed.headers()['cache-control']).toContain('no-store');
    expect((await printed.body()).subarray(0, 5).toString()).toBe('%PDF-');
    await reader.page.goto('/reports/view/' + pid + '?jobs=1');
    await reader.page
      .getByRole('button', { name: /运行并封存|Run and seal/ })
      .click({ timeout: 20000 });
    const sealed = reader.page.getByTestId('sealed-preview');
    await expect(sealed.getByRole('link', { name: /打印副本|print copy/ })).toBeVisible();
    await expect(sealed.getByRole('button', { name: /后台导出|Queue/ })).toHaveCount(0);
    const lineageUrl = '/api/report-runs/' + newRun.runId + '/lineage';
    await test.step('R7 reader gets an anonymous sealed graph only', async () => {
      const response = await client.get(lineageUrl);
      expect(response.ok()).toBeTruthy();
      expect(response.headers()['cache-control']).toContain('no-store');
      const graph = (await response.json()).data;
      expect(graph).toMatchObject({ detailed: false, publication: 1, revision: 1 });
      expect(graph.instances ?? null).toBeNull();
      expect(JSON.stringify(graph)).not.toMatch(
        /select\s|e2et_|\bNorth\b|\bSouth\b|positions|conditions/i,
      );
      expect(graph.nodes.length).toBeGreaterThan(1);
      expect(JSON.stringify(graph)).not.toContain('e2et_order');
      expect((await client.post('/api/report-definitions/lineage', { data: doc })).status()).toBe(
        403,
      );
      const trace = sealed.getByTestId('result-lineage');
      await trace.locator('summary').first().click();
      await expect(trace.getByTestId('lineage-access')).toContainText(/阅读权限|Reader view/);
      await trace.screenshot({ path: test.info().outputPath('reader.png') });
    });
    await post(request, adminApi, { ...policy, revision: 2 });
    expect((await client.get(lineageUrl)).status()).toBe(403);
    expect((await printCopy(newRun.runId)).status()).toBe(403);
    expect((await client.get(url)).ok()).toBeFalsy();
    const other = await actor(page, browser, [], 'all', false);
    try {
      await post(request, adminApi, {
        ...policy,
        revision: 3,
        subject: other.roleCode + ', ' + reader.roleCode,
      });
      expect((await list()).length).toBe(1);
      expect(
        (await (await other.page.request.get('/api/report-library?pid=' + pid)).json()).data.length,
      ).toBe(1);
      expect(
        (
          await request.post(adminApi, {
            data: { ...policy, revision: 4, subject: reader.roleCode + ',missing_' + id() },
          })
        ).status(),
      ).toBe(422);
      await post(request, adminApi, { ...policy, revision: 4, subject: other.roleCode });
    } finally {
      await other.context.close();
    }
    expect((await client.get('/api/report-library/embed?pid=' + pid)).status()).toBe(403);
    expect(await list()).toEqual([]);
    expect((await (await client.get(portalApi)).json()).data).toEqual([]);
    expect((await submit()).status()).toBe(403);
    expect((await client.post(portalApi, { data: { action: 'SHARE', pid } })).status()).toBe(403);
  } finally {
    await reader.context.close();
  }
};

export const checkPO06ChooseDirectoryAudiencesReloadNamesAnd: Scenario = async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(160000);
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'dashboard.read'],
    'all',
    false,
  );
  const tag = id();
  const account = await provisionOwnedTenantUser(page, tag, [reader.roleCode]);
  const login = () => openAsRole(browser, account.email, account.password, 'zh-CN');
  let session = await login();
  try {
    const { cmd, code } = await publishEntry(request);
    const pid = cmd.pid;
    const folder = 'Region' + tag;
    const create = (code: string, name: string, parent?: string) =>
      post(request, '/api/dynamic/org_department/create', {
        org_dept_code: code,
        org_dept_name: name,
        org_dept_parent_id: parent,
      });
    const root = await create(tag, '销售中心' + tag);
    const team = await create(tag + 'e', '华东分部', root.pid);
    await post(request, adminApi, { action: 'MOVE', pid, folder, revision: 0 });
    const library = async (p: Page) =>
      (await (await p.request.get('/api/report-library?pid=' + pid)).json()).data;
    const favorites = async (p: Page) =>
      (await (await p.request.get(portalApi)).json()).data.filter(
        (r: { pid: string; favorite: boolean }) => r.pid === pid && r.favorite,
      );
    const load = async () => {
      await page.goto('/report-designer');
      await page.getByText(/目录管理与访问统计|Folders and readership/).click({ timeout: 30000 });
      await page.getByLabel(/授权目录|Policy folder/).fill(folder);
    };
    const kind = page.getByLabel(/授权对象|Grant type/);
    const picker = page.getByTestId('grant-picker');
    const chosen = picker.getByTestId('grant-selected');
    const apply = page.getByRole('button', { name: /保存目录授权|Apply policy/ });
    const pick = async (keyword: string, match: string) => {
      await picker.getByRole('searchbox').fill(keyword);
      const label = picker.locator('label').filter({ hasText: match });
      await expect(label).toHaveCount(1, { timeout: 15000 });
      await label.getByRole('checkbox').check();
    };
    const grant = async (subject: string) => {
      const saved = page.waitForResponse(
        (r) => r.url().endsWith(adminApi) && r.request().method() === 'POST',
      );
      await apply.click();
      const response = await saved;
      expect(response.request().postDataJSON().subject).toBe(subject);
      expect(response.status(), await response.text()).toBe(200);
      await expect(apply).toBeEnabled();
    };
    await load();
    await kind.selectOption('department');
    await expect(apply).toBeDisabled();
    await pick(tag, '华东分部');
    await expect(chosen).toContainText('销售中心' + tag + ' / 华东分部');
    await grant(team.pid);
    await kind.selectOption('department_tree');
    await expect(apply).toBeDisabled();
    await pick(tag, '华东分部');
    await grant(team.pid);
    await load();
    await expect(kind).toHaveValue('department_tree');
    await expect(chosen).toContainText('销售中心' + tag + ' / 华东分部');
    await picker.screenshot({ path: test.info().outputPath('subtree.png') });
    expect(await library(reader.page)).toEqual([]);
    await kind.selectOption('role');
    await pick(reader.roleCode, 'Dataset ' + reader.roleCode);
    await grant(reader.roleCode);
    expect(await library(reader.page)).toHaveLength(1);
    await kind.selectOption('user');
    await pick(reader.roleCode, reader.roleCode);
    await pick(tag, tag);
    await expect(chosen.getByRole('button')).toHaveCount(2);
    await grant(reader.userPid + ',' + account.userPid);
    await page.reload();
    await page.getByText(/目录管理与访问统计|Folders and readership/).click();
    await page.getByLabel(/授权目录|Policy folder/).fill(folder);
    await expect(chosen).toContainText(reader.roleCode);
    await expect(chosen).toContainText(tag);
    await picker.getByRole('searchbox').fill(tag);
    await expect(picker.getByRole('checkbox').first()).toBeChecked();
    await picker.screenshot({ path: test.info().outputPath('grant-picker.png') });
    expect(await library(reader.page)).toHaveLength(1);
    expect(await library(session.page)).toHaveLength(1);
    await post(session.page.request, portalApi, { action: 'FAVORITE', pid, favorite: true });
    await session.context.close();
    session = await login();
    expect(await favorites(session.page)).toHaveLength(1);
    expect(await favorites(reader.page)).toEqual([]);
    await session.page.goto('/home');
    const shelf = session.page.getByTestId('workbench-reports');
    await shelf.getByRole('button', { name: /我的报表|My reports/ }).click({ timeout: 25000 });
    await shelf.getByRole('searchbox').fill(code);
    const shortcut = shelf.getByRole('link', { name: new RegExp(code) });
    await expect(shortcut).toContainText(folder, { timeout: 15000 });
    await chosen.getByRole('button', { name: new RegExp(tag) }).click();
    await grant(reader.userPid);
    await shelf.getByRole('button', { name: /刷新报表|Refresh reports/ }).click();
    await expect(shelf.getByRole('status')).toContainText(/没有匹配|No matching/, {
      timeout: 15000,
    });
    await expect(shortcut).toHaveCount(0);
    expect(await library(session.page)).toEqual([]);
    expect(await favorites(session.page)).toEqual([]);
    expect(await library(reader.page)).toHaveLength(1);
    expect((await session.page.request.get('/api/report-library/embed?pid=' + pid)).status()).toBe(
      403,
    );
  } finally {
    await session.context.close();
    await reader.context.close();
  }
};

export const checkPO03PersonalAndDepartmentAudiencesFollowConcurrent: Scenario = async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(145000);
  const reader = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read', 'report.export.execute'],
    'all',
    false,
  );
  const folder = id();
  try {
    const { cmd, code } = await publishEntry(request);
    const pid = cmd.pid;
    const create = (model: string, data: Record<string, unknown>) =>
      post(request, '/api/dynamic/' + model + '/create', data);
    const root = await create('org_department', {
      org_dept_code: folder + 'r',
      org_dept_name: folder + 'r',
    });
    const dept = await create('org_department', {
      org_dept_code: folder,
      org_dept_name: folder,
      org_dept_parent_id: root.pid,
    });
    const other = await create('org_department', {
      org_dept_code: folder + 'b',
      org_dept_name: folder + 'b',
    });
    const position = await create('org_position', {
      org_pos_code: folder,
      org_pos_name: folder,
      org_pos_level: '1',
      org_pos_dept_id: dept.pid,
    });
    const employee = await create('org_employee', {
      org_emp_code: folder,
      org_emp_name: 'Report reader',
      org_emp_dept_id: dept.pid,
      org_emp_position_id: position.pid,
      org_emp_status: 'active',
      org_emp_type: 'human',
      org_emp_member_id: reader.memberPid,
      org_emp_user_id: reader.userPid,
    });
    const list = async () =>
      (await (await reader.page.request.get('/api/report-library?pid=' + pid)).json()).data;
    expect(await list()).toHaveLength(1);
    const target = folder + '/Orders';
    await post(request, adminApi, { action: 'MOVE', pid, folder: target, revision: 0 });
    const policy = {
      action: 'POLICY',
      folder,
      revision: 0,
      kind: 'department',
      subject: root.pid,
      print: true,
      share: true,
      export: true,
      schedule: true,
      entry: true,
    };
    await post(request, adminApi, policy);
    expect(await list()).toEqual([]);
    await post(request, adminApi, { ...policy, revision: 1, kind: 'department_tree' });
    expect(await list()).toHaveLength(1);
    await post(request, adminApi, {
      ...policy,
      folder: target,
      kind: 'user',
      subject: reader.userPid,
      share: false,
    });
    expect((await list())[0].place).toMatchObject({ print: true, share: false });
    const client = reader.page.request;
    await create('e2et_order', {
      e2et_order_title: code,
      e2et_order_remark: 'Office',
      e2et_order_amount: 80,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
      e2et_order_urgent: false,
    });
    const submit = () =>
      client.post('/api/report-runs', {
        headers: { 'Idempotency-Key': id() },
        data: {
          pid,
          revision: 1,
          publication: 1,
          parameters: {},
          options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: null },
        },
      });
    const sealed = (await (await submit()).json()).data;
    expect(sealed.state).toBe('SUCCEEDED');
    const base = '/api/report-runs/' + sealed.runId;
    const exportRow = await client.post(base + '/exports?format=xlsx', {
      headers: { 'Idempotency-Key': id() },
    });
    const job = (await exportRow.json()).data.jobId;
    await expect
      .poll(async () => (await (await client.get('/api/report-jobs/' + job)).json()).data.state, {
        timeout: 25000,
      })
      .toBe('SUCCEEDED');
    const routes = [
      base + '/pages/1',
      base + '/print',
      '/api/report-artifacts/' + job + '/content',
    ];
    for (const route of routes) expect((await client.get(route)).status()).toBe(200);
    const alternative = await create('org_position', {
      org_pos_code: folder + 'b',
      org_pos_name: folder + 'b',
      org_pos_level: '1',
      org_pos_dept_id: other.pid,
    });
    const transfer = async (department: string, assignment: string) => {
      const result = await request.put('/api/dynamic/org_employee/' + employee.pid, {
        data: { org_emp_dept_id: department, org_emp_position_id: assignment },
      });
      expect(String((await result.json()).code)).toMatch(/^(0|200)$/);
    };
    const reorganize = async (parent: string) => {
      const result = await request.put('/api/dynamic/org_department/' + dept.pid, {
        data: { org_dept_parent_id: parent },
      });
      expect(String((await result.json()).code)).toMatch(/^(0|200)$/);
    };
    await reorganize(other.pid);
    expect(await list()).toEqual([]);
    expect((await submit()).status()).toBe(403);
    for (const route of routes) expect((await client.get(route)).status()).toBe(403);
    await reorganize(root.pid);
    expect(await list()).toHaveLength(1);
    for (const route of routes) expect((await client.get(route)).status()).toBe(200);
    await transfer(other.pid, alternative.pid);
    expect(await list()).toEqual([]);
    expect((await submit()).status()).toBe(403);
    for (const route of routes) {
      const denied = await client.get(route);
      expect(denied.status()).toBe(403);
      expect((await denied.json()).data).toBeFalsy();
    }
    // The first assignment stays outside the subtree while the second grants access.
    const secondary = await create('org_employee', {
      org_emp_code: folder + 's',
      org_emp_name: 'Report reader secondary',
      org_emp_dept_id: dept.pid,
      org_emp_position_id: position.pid,
      org_emp_status: 'active',
      org_emp_type: 'human',
      org_emp_member_id: reader.memberPid,
      org_emp_user_id: reader.userPid,
    });
    expect(secondary.pid).not.toBe(employee.pid);
    expect((await list())[0].place).toMatchObject({ print: true, share: false });
    await reader.page.goto('/report-designer');
    await reader.page.getByLabel(/业务目录|Folder/, { exact: true }).selectOption(folder);
    const card = reader.page.getByTestId('portal-' + pid);
    await expect(card).toBeVisible({ timeout: 25000 });
    await card.screenshot({ path: test.info().outputPath('secondary.png') });
    for (const route of routes) expect((await client.get(route)).status()).toBe(200);
    const moveSecondary = await request.put('/api/dynamic/org_employee/' + secondary.pid, {
      data: { org_emp_dept_id: other.pid, org_emp_position_id: alternative.pid },
    });
    expect(String((await moveSecondary.json()).code)).toMatch(/^(0|200)$/);
    expect(await list()).toEqual([]);
    expect((await submit()).status()).toBe(403);
    for (const route of routes) expect((await client.get(route)).status()).toBe(403);
    await reader.page.reload();
    const folders = reader.page.getByLabel(/业务目录|Folder/, { exact: true });
    await expect(folders).toBeVisible({ timeout: 25000 });
    await expect(folders.locator('option').filter({ hasText: folder })).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await transfer(dept.pid, position.pid);
    expect((await list())[0].place).toMatchObject({ print: true, share: false });
    expect((await (await submit()).json()).data.state).toBe('SUCCEEDED');
    await post(request, adminApi, { ...policy, revision: 2 });
    expect(await list()).toEqual([]);
  } finally {
    await reader.context.close();
  }
};

export const checkRV01RequestReviewInDesignerRequireA: Scenario = async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(190000);
  const { doc } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const api = '/api/report-reviews/' + pid,
    pub = '/api/report-publications/' + pid;
  const grants = ['model.e2et_order.read', 'e2et.order.read'];
  const peer = await actor(page, browser, [...grants, 'report.publication.review']);
  const designer = await actor(page, browser, grants);
  try {
    const other = peer.page.request;
    await page.goto('/report-designer/' + pid);
    const panel = page.getByTestId('publication'),
      review = panel.getByTestId('review');
    await panel.locator('summary').first().click({ timeout: 35000 });
    await panel.getByRole('textbox').fill('*');
    await review.locator('summary').first().click();
    await review.getByLabel(/复核说明|Review note/).fill('核对月末余额');
    await review.getByRole('button', { name: /送审发布|Request approval/ }).click();
    await expect(review.getByRole('button', { name: /取消送审|Cancel request/ })).toBeVisible();
    await review.screenshot({ path: test.info().outputPath('review.png') });
    const overview = async (suffix = '') => (await (await request.get(api + suffix)).json()).data;
    const first = (await overview()).reviews[0];
    expect(first).toMatchObject({ mine: true, state: 'PENDING' });
    expect((await request.post(api, { data: { action: 'APPROVE', id: first.id } })).status()).toBe(
      403,
    );
    expect(
      (
        await request.post(pub, {
          data: { action: 'PUBLISH', expected: 0, revision: 1, role: '*' },
        })
      ).status(),
    ).toBe(409);
    const openReview = async (p: Page) => {
      await p.goto('/report-designer/' + pid);
      const publication = p.getByTestId('publication');
      await publication.locator('summary').first().click({ timeout: 35000 });
      const view = publication.getByTestId('review');
      await view.locator('summary').first().click();
      return view;
    };
    expect(designer.permissions).not.toContain('report.publication.review');
    const restricted = await openReview(designer.page);
    await expect(restricted.getByRole('status')).toContainText(
      /发布复核权限|publication review permission/,
    );
    await expect(
      restricted.getByRole('button', {
        name: /批准并发布|驳回变更|Approve and publish|Reject change/,
      }),
    ).toHaveCount(0);
    for (const action of ['APPROVE', 'REJECT', 'CANCEL']) {
      const denied = await designer.page.request.post(api, {
        data: { action, id: first.id, note: '核对' },
      });
      expect(denied.status()).toBe(403);
    }
    expect((await overview()).reviews[0]).toMatchObject({ id: first.id, state: 'PENDING' });
    const decision = await openReview(peer.page);
    await decision.getByLabel(/复核说明|Review note/).fill('同意');
    await expect(decision.getByTestId('change-sections')).toContainText(/数据集|Datasets/);
    await expect(decision.getByText(/新增 \/datasets|Added \/datasets/)).not.toBeVisible();
    await decision.screenshot({ path: test.info().outputPath('decision.png') });
    const approved = peer.page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await decision.getByRole('button', { name: /批准并发布|Approve and publish/ }).click();
    expect((await approved).status()).toBe(200);
    expect((await overview()).reviews[0]).toMatchObject({
      id: first.id,
      state: 'APPROVED',
      author: expect.stringMatching(/\D/),
      reviewer: expect.stringMatching(/\D/),
      decision: '同意',
    });
    expect((await other.post(api, { data: { action: 'APPROVE', id: first.id } })).status()).toBe(
      409,
    );
    const result = await request.post('/api/report-runs', {
      headers: { 'Idempotency-Key': id() },
      data: {
        pid,
        revision: 1,
        publication: 1,
        parameters: {},
        options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
      },
    });
    const run = (await result.json()).data;
    expect(run.state).toBe('SUCCEEDED');
    const { execFileSync } = await import('node:child_process');
    for (const format of ['pdf', 'xlsx']) {
      const file = await request.post(
        '/api/report-runs/' + run.runId + '/exports?format=' + format,
        { headers: { 'Idempotency-Key': id() } },
      );
      const job = (await file.json()).data.jobId;
      await expect
        .poll(
          async () => (await (await request.get('/api/report-jobs/' + job)).json()).data.state,
          { timeout: 20000 },
        )
        .toBe('SUCCEEDED');
      const bytes = await (await request.get('/api/report-artifacts/' + job + '/content')).body();
      if (format === 'pdf') {
        const text = execFileSync('pdftotext', ['-raw', '-', '-'], {
          input: bytes,
          encoding: 'utf8',
        }).replace(/\s/g, '');
        expect(text).toContain('AuraBootM');
        expect(text).toContain(job.slice(0, 8));
      } else {
        const { writeFileSync } = await import('node:fs');
        const path = test.info().outputPath('marked.xlsx');
        writeFileSync(path, bytes);
        expect(
          execFileSync('unzip', ['-p', path, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' }),
        ).toContain(job.slice(0, 8));
      }
    }
    const ticket = await post(request, api, { action: 'PACKAGE', expected: 1 });
    const propose = { action: 'REQUEST', expected: 1, revision: 1, role: '*', note: '更新标题' };
    expect((await request.post(api, { data: { ...propose, id: ticket } })).status()).toBe(409);
    const stale = await post(request, api, propose);
    expect(
      (
        await request.put('/api/report-definitions/' + pid, {
          data: { revision: 1, title: '复核版', dsl: { ...doc, title: '复核版' } },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await other.post(api, { data: { action: 'APPROVE', id: stale } })).status()).toBe(412);
    await post(other, api, { action: 'REJECT', id: stale, note: '草稿已更改' });
    const second = await post(request, api, { ...propose, revision: 2 });
    await post(other, api, { action: 'APPROVE', id: second });
    expect((await overview('?from=1&to=2')).changes).toContainEqual({
      path: '/title',
      kind: 'CHANGE',
    });
    const rollback = await post(request, api, { ...propose, expected: 2, restore: 1 });
    await post(other, api, { action: 'APPROVE', id: rollback });
    const reader = async () =>
      (await (await other.get('/api/report-library?pid=' + pid)).json()).data;
    expect((await reader())[0]).toMatchObject({ revision: 1, generation: 3, title: doc.title });
    await post(request, pub, { action: 'WITHDRAW', expected: 3 });
    expect(await reader()).toEqual([]);
  } finally {
    await designer.context.close();
    await peer.context.close();
  }
};

export const checkRV02TransferAReleaseAcrossEnvironmentsReview: Scenario = async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(200000);
  const env = id();
  await post(request, '/api/admin/environments', {
    code: env,
    name: 'Report ' + env,
    isDefault: false,
    sortOrder: 0,
  });
  const { doc, childPid, key } = await seed(request, request, true);
  const { pid } = await save(request, id(), doc);
  const release = '/api/report-publications/' + pid;
  const api = '/api/report-reviews/' + pid;
  const library = '/api/report-library?pid=' + pid;
  const target = { 'X-Environment': env };
  const peer = await actor(page, browser, [
    'model.e2et_order.read',
    'e2et.order.read',
    'report.publication.review',
  ]);
  const outsider = await actor(
    page,
    browser,
    ['model.e2et_order.read', 'e2et.order.read'],
    'all',
    false,
  );
  const list = async (client: APIRequestContext, inTarget = true) => {
    const response = await client.get(library, { headers: inTarget ? target : {} });
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  const open = async (p: Page, selected = pid) => {
    await p.goto('/report-designer/' + selected);
    const panel = p.getByTestId('publication');
    await panel.locator('summary').first().click({ timeout: 35000 });
    const review = panel.getByTestId('review');
    await review.locator('summary').first().click();
    await expect(review.getByLabel(/复核说明|Review note/)).toBeEnabled();
    return { panel, review };
  };
  try {
    await post(request, release, { action: 'PUBLISH', revision: 1, expected: 0, role: '*' });
    expect(await list(outsider.page.request, false)).toHaveLength(1);
    expect(await list(outsider.page.request)).toEqual([]);
    const downstream = async (live: boolean) => {
      const child = (await open(page, childPid)).review;
      const impact = child.getByTestId('review-impact');
      await impact.locator('summary').click();
      const link = impact.locator('a[href="/report-designer/' + pid + '"]');
      const stage = impact.getByLabel(/引用版本|Reference stage/);
      await stage.selectOption('draft');
      await expect(link).toHaveCount(1);
      await stage.selectOption('published');
      await expect(link).toHaveCount(live ? 1 : 0);
      if (live) {
        await expect(impact).toContainText(/子报表引用|Subreport/);
        await impact.screenshot({ path: test.info().outputPath('downstream.png') });
      }
    };
    await downstream(true);
    const source = await open(page);
    await source.review.getByText(/跨环境交接|Environment transfer/, { exact: true }).click();
    await source.review.getByRole('button', { name: /生成交接码|Issue transfer code/ }).click();
    const code = await source.review.locator('code').innerText({ timeout: 15000 });
    expect(code).toMatch(/^[a-f0-9-]{36}$/);
    const proposal = {
      action: 'REQUEST',
      expected: 0,
      revision: 1,
      role: peer.roleCode,
      note: 'Target release',
      id: code,
    };
    expect((await request.post(api, { data: { ...proposal, expected: 1 } })).status()).toBe(409);
    const query = (
      await (await request.get('/api/meta/named-queries/by-code/' + key + 'orders')).json()
    ).data;
    const changeStatus = async (status: string) => {
      const response = await request.put('/api/meta/named-queries/' + query.pid + '/status', {
        data: { status },
      });
      expect(String((await response.json()).code)).toMatch(/^(0|200)$/);
    };
    await page.setExtraHTTPHeaders(target);
    await downstream(false);
    const destination = await open(page);
    await expect(
      destination.panel.getByRole('button', { name: /发布当前版本|Publish revision/ }),
    ).toBeVisible();
    await destination.panel.getByLabel(/可读角色编码|Reader role code/).fill(peer.roleCode);
    await destination.review.getByText(/跨环境交接|Environment transfer/, { exact: true }).click();
    await destination.review.getByPlaceholder(/源环境交接码|Source transfer code/).fill(code);
    await destination.review.getByLabel(/复核说明|Review note/).fill(proposal.note);
    await changeStatus('deprecated');
    try {
      const attempted = page.waitForResponse(
        (r) => r.url().endsWith(api) && r.request().method() === 'POST',
      );
      await destination.review.getByRole('button', { name: /送审发布|Request approval/ }).click();
      const unavailable = await attempted;
      expect(unavailable.status(), await unavailable.text()).toBe(409);
      expect(await unavailable.text()).toContain('PROMOTION_DEPENDENCY');
      await expect(destination.review.getByRole('alert')).toContainText(
        /目标环境缺少可用的数据依赖|dependency is unavailable/,
      );
      await expect(
        destination.review.getByPlaceholder(/源环境交接码|Source transfer code/),
      ).toHaveValue(code);
      expect((await (await request.get(api, { headers: target })).json()).data.reviews).toEqual([]);
    } finally {
      await changeStatus('published');
    }
    const sent = page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await destination.review.getByRole('button', { name: /送审发布|Request approval/ }).click();
    const submitted = await sent;
    expect(submitted.status(), await submitted.text()).toBe(200);
    const pending = (await submitted.json()).data;
    expect(await list(peer.page.request)).toEqual([]);
    expect((await (await request.get(api)).json()).data.reviews).toEqual([]);
    await peer.page.setExtraHTTPHeaders(target);
    const decision = (await open(peer.page)).review;
    await expect(
      decision.getByRole('button', { name: /批准并发布|Approve and publish/ }),
    ).toBeEnabled();
    await expect(decision.getByText(/跨环境送审|Environment transfer request/)).toBeVisible();
    await decision.screenshot({ path: test.info().outputPath('target-review.png') });
    const approved = peer.page.waitForResponse(
      (r) => r.url().endsWith(api) && r.request().method() === 'POST',
    );
    await decision.getByRole('button', { name: /批准并发布|Approve and publish/ }).click();
    expect((await approved).status()).toBe(200);
    expect((await list(peer.page.request))[0]).toMatchObject({ generation: 1, revision: 1 });
    expect(await list(outsider.page.request)).toEqual([]);
    const targetReview = (await (await request.get(api, { headers: target })).json()).data
      .reviews[0];
    expect(targetReview).toMatchObject({
      id: pending,
      state: 'APPROVED',
      audience: peer.roleCode,
      origin: code,
    });
    const replay = await request.post(api, { headers: target, data: { ...proposal, expected: 1 } });
    expect(replay.status()).toBe(409);
    expect(await replay.text()).toContain('PROMOTION_INVALID');
    const next = await post(request, api, { action: 'PACKAGE', expected: 1 });
    const stale = await post(request, api + '?env=' + env, { ...proposal, expected: 1, id: next });
    await post(request, release, { action: 'WITHDRAW', expected: 1 });
    const blocked = await peer.page.request.post(api, {
      headers: target,
      data: { action: 'APPROVE', id: stale },
    });
    expect(blocked.status()).toBe(409);
    expect(await blocked.text()).toContain('PROMOTION_STALE');
    await post(request, api + '?env=' + env, { action: 'CANCEL', id: stale });
    expect(await list(outsider.page.request, false)).toEqual([]);
    expect(await list(peer.page.request)).toHaveLength(1);
    await downstream(true);
    await peer.page.goto('/reports/view/' + pid + '?jobs=1');
    await peer.page
      .getByRole('button', { name: /运行并封存|Run and seal/ })
      .click({ timeout: 30000 });
    await expect(peer.page.getByTestId('sealed-preview')).toBeVisible({ timeout: 30000 });
    await post(request, release + '?env=' + env, { action: 'WITHDRAW', expected: 1 });
    await downstream(false);
    expect(await list(peer.page.request)).toEqual([]);
  } finally {
    await page.setExtraHTTPHeaders({});
    await outsider.context.close();
    await peer.context.close();
  }
};

export const checkAC01ConfigureAndReopenAdvancedChartsExercise: Scenario = async ({
  request,
  page,
}) => {
  const doc = load('charts.block'),
    code = id(),
    x = 'e2et_order_amount';
  for (const [region, amount] of [
    ['East', 40],
    ['West', 10],
    ['North', 65],
  ]) {
    await post(request, '/api/dynamic/e2et_order/create', {
      e2et_order_title: code,
      e2et_order_remark: region,
      e2et_order_desc: 'Zone' + region,
      e2et_order_amount: amount,
      e2et_order_urgent: false,
      e2et_order_status: 'draft',
      e2et_order_type: 'normal',
    });
  }
  doc.datasets[0].filters[0].value.value = code;
  doc.panel.rules = [];
  const marks = [
    'scatter',
    'bubble',
    'radar',
    'funnel',
    'waterfall',
    'heatmap',
    'gauge',
    'region',
    'track',
    'flow',
    'region',
  ];
  // Three contiguous, equally wide regions straddle the antimeridian.
  const edges = [177, 179, -179, -177];
  const map = ['East', 'West', 'North'].map((key, i) => ({
    key,
    rings: [
      [
        [edges[i], 0],
        [edges[i + 1], 0],
        [edges[i + 1], 1],
        [edges[i], 1],
        [edges[i], 0],
      ],
    ],
  }));
  const axes = [
    { x },
    { x, size: x },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { x, y: x, order: x },
    { x, y: x, toX: x, toY: x },
    { x, y: x },
  ];
  doc.charts = marks.map((mark, i) => ({
    ...doc.charts[0],
    id: 'advanced' + i,
    title: 'Chart ' + i,
    mark,
    channels: axes[i],
    regions: i === 7 ? map : undefined,
    goal: i === 6 ? 120 : undefined,
  }));
  const { pid } = await save(request, code, doc);
  await page.goto('/report-designer/' + pid);
  const setup = page.getByTestId('chart-designer');
  await setup.locator('summary').first().click({ timeout: 30000 });
  const types = [
    /散点图|Scatter/,
    /气泡图|Bubble/,
    /雷达图|Radar/,
    /漏斗图|Funnel/,
    /瀑布图|Waterfall/,
    /热力图|Heat map/,
    /仪表图|Gauge/,
    /区域地图|Regions/,
    /轨迹图|Route/,
    /流向图|Flow/,
  ];
  for (const [index, name] of types.entries()) {
    await setup.getByRole('button', { name }).click();
    await expect(setup.getByTestId('native-plot')).toHaveAttribute('data-shape', marks[index]);
  }
  await setup.getByRole('button', { name: types[7] }).click();
  await setup.locator('input[type=file]').setInputFiles({
    name: 'regions.geojson',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        type: 'FeatureCollection',
        features: map.map((m) => ({
          type: 'Feature',
          properties: { name: m.key },
          geometry: { type: 'Polygon', coordinates: m.rings },
        })),
      }),
    ),
  });
  await expect(setup.getByText(/移除边界|Remove boundaries/)).toBeVisible();
  await setup.getByRole('button', { name: types[0] }).click();
  await page.getByRole('button', { name: /重新编译|Recompile/ }).click();
  await expect(page.getByTestId('report-plan')).toBeVisible();
  await page.getByRole('button', { name: /保存报表|Save report/ }).click();
  await expect
    .poll(
      async () => (await (await request.get('/api/report-definitions/' + pid)).json()).data.version,
    )
    .toBe(2);
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    expected: 0,
    revision: 2,
    role: '*',
  });
  await page.goto('/reports/view/' + pid);
  await sealBlock(page);
  const board = page.getByTestId('native-board'),
    charts = board.getByTestId('native-chart');
  await expect(charts).toHaveCount(marks.length, { timeout: 20000 });
  for (const [i, name] of marks.entries()) {
    const tile = charts.nth(i),
      svg = tile.getByTestId('native-plot');
    await expect(svg).toHaveAttribute('data-shape', name);
    await expect(tile.locator('[data-mark]')).toHaveCount(3);
    await tile.scrollIntoViewIfNeeded();
    await tile.screenshot({ path: test.info().outputPath('plot-' + i + '.png') });
    const file = page.waitForEvent('download');
    await tile.getByRole('button', { name: /导出图形 SVG|Export SVG/ }).click();
    const bytes = readFileSync(await (await file).path(), 'utf8');
    expect(bytes).toContain('data-shape="' + name + '"');
    expect(bytes).not.toMatch(/NaN|Infinity/);
    if (i === 7) {
      const polygons = await tile.locator('[data-mark] path').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, width } = (node as SVGPathElement).getBBox();
          return { x, width, d: node.getAttribute('d') };
        }),
      );
      expect(polygons.map((p) => p.x).sort((a, b) => a - b)).toEqual([60, 220, 380]);
      for (const polygon of polygons) {
        expect(polygon.width).toBe(160);
        expect(bytes).toContain('d="' + polygon.d + '"');
      }
    }
    const shape =
      ['scatter', 'bubble', 'radar', 'track', 'flow'].includes(name) || i === 10
        ? 'circle'
        : name === 'gauge'
          ? 'text'
          : name === 'region'
            ? 'path'
            : name === 'funnel'
              ? 'polygon'
              : 'rect';
    const mark = tile.locator('[data-mark]').first();
    if (name === 'gauge') await mark.click();
    else await mark.locator(shape).first().click();
    const linked = charts.nth(i === 0 ? 1 : 0).locator('[data-mark]');
    await expect(linked).toHaveCount(1);
    await board.getByRole('button', { name: /清除联动|Clear links/ }).click();
    await expect(linked).toHaveCount(3);
  }
  const route = charts.nth(8);
  await expect(route.locator('[data-mark]').first()).toContainText('West');
  const area = charts.nth(7);
  await area.getByRole('button', { name: /下钻|Drill down/ }).click();
  await area.locator('[data-mark]').first().click();
  await expect(charts.first().locator('[data-mark]')).toHaveCount(1);
};
