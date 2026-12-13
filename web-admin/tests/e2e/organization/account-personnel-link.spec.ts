import { test, expect, type Page } from '../../fixtures';
import { executeCommandViaApi, uniqueId } from '../helpers';

test.use({ locale: 'zh-CN' });

async function openOrganizationMenu(page: Page, href: string) {
  await page.goto('/dashboards');
  await page.evaluate(() => localStorage.removeItem('sidebar-collapsed'));
  await page.reload();
  const link = page.locator(`nav a[href="${href}"]`);
  if (!(await link.isVisible())) {
    await page.locator('nav button').filter({ hasText: '组织管理' }).first().click();
  }
  await expect(link).toBeVisible();
  await link.click();
}

async function createDepartment(page: Page, name: string) {
  const result = await executeCommandViaApi(page, 'org:create_department', { org_dept_name: name });
  expect(result.code).toBe('0');
  expect(result.recordId).toBeTruthy();
  return result.recordId;
}

test('an employee form save with a system user updates the account detail @critical', async ({ page }) => {
  const stamp = uniqueId('personnel-form');
  const name = `采购人员 ${stamp}`;
  const department = await createDepartment(page, `采购部 ${stamp}`);
  const position = await executeCommandViaApi(page, 'org:create_position', {
    org_pos_name: `采购岗 ${stamp}`,
    org_pos_dept_id: department,
  });
  expect(position.code).toBe('0');
  const accountResponse = await page.request.post('/api/admin/users', { data: {
    email: `${stamp}@e2e.local`,
    displayName: stamp,
    initialPassword: 'MemberE2e!2026',
    roleCodes: ['tenant_member'],
    sendInviteEmail: false,
  } });
  const account = await accountResponse.json();
  expect(String(account.code)).toBe('0');
  const { userPid, memberPid } = account.data;
  expect(userPid).toBeTruthy();
  expect(memberPid).toBeTruthy();

  // Deployed tenant forms that still expose System User use this same save command.
  const payload = {
    org_emp_name: name,
    org_emp_user_id: userPid,
    org_emp_dept_id: department,
    org_emp_position_id: position.recordId,
  };
  const employee = await executeCommandViaApi(page, 'org:create_employee', payload);
  expect(employee.code).toBe('0');
  expect(employee.recordId).toBeTruthy();
  const duplicate = await page.request.post('/api/meta/commands/execute/org:create_employee', {
    data: { payload: { ...payload, org_emp_name: `重复关联 ${stamp}` } },
  });
  expect((await duplicate.json()).context?.messageKey).toBe('$i18n:org.employee.account_already_linked');

  await page.goto(`/organization/members/${memberPid}`);
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: '关联人员档案' }) });
  await expect(card).toContainText(name);
  await expect(card.getByRole('link', { name: '查看人员档案' })).toHaveAttribute(
    'href', `/p/org_employee/view/${employee.recordId}`,
  );
  const record = await (await page.request.get(`/api/dynamic/org_employee/${employee.recordId}`)).json();
  expect(record.data.org_emp_member_id).toBe(memberPid);
  const cleared = await executeCommandViaApi(page, 'org:update_employee', {
    org_emp_user_id: null,
  }, employee.recordId, 'update', { expectedVersion: record.data.row_version });
  expect(cleared.code).toBe('0');
  await page.reload();
  await expect(card.getByText('无人员档案')).toBeVisible();
  const reused = await executeCommandViaApi(page, 'org:create_employee', {
    ...payload, org_emp_name: `重新关联 ${stamp}`,
  });
  expect(reused.code).toBe('0');
});

test('creates a position without a level from Organization @smoke', async ({ page }, testInfo) => {
  const stamp = uniqueId('org-position');
  const department = `质量部 ${stamp}`;
  const name = `质量专员 ${stamp}`;
  await createDepartment(page, department);
  await openOrganizationMenu(page, '/p/org_position');
  await expect(page).toHaveURL(/\/p\/org_position$/);
  await expect(page.locator('nav a[href="/p/org_position"]')).toHaveText('岗位');
  await page.getByRole('button', { name: '新建岗位', exact: true }).click();
  await page.getByTestId('form-field-org_pos_name').locator('input').fill(name);
  const departmentField = page.getByTestId('form-field-org_pos_dept_id');
  await departmentField.locator('button').first().click();
  await page.getByText(department, { exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('position-no-level-form.png') });
  const saving = page.waitForResponse(response =>
    response.url().endsWith('/api/meta/commands/execute/org:create_position') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  expect(String((await (await saving).json()).code)).toBe('0');
  await expect(page).toHaveURL(/\/p\/c\/org_directory$/);
  await page.locator('nav a[href="/p/org_position"]').click();
  await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText(department);
  await page.screenshot({ path: testInfo.outputPath('position-list.png') });
});

test('links an existing personnel record and confirms unlink from account details @smoke', async ({ page }, testInfo) => {
  const stamp = uniqueId('personnel');
  const department = `采购部 ${stamp}`;
  const position = `采购专员 ${stamp}`;
  const employee = `测试人员 ${stamp}`;
  const email = `${stamp}@e2e.local`;
  const deptPid = await createDepartment(page, department);
  const createdPosition = await executeCommandViaApi(page, 'org:create_position', {
    org_pos_name: position, org_pos_dept_id: deptPid,
  });
  expect(createdPosition.code).toBe('0');
  const createdEmployee = await executeCommandViaApi(page, 'org:create_employee', {
    org_emp_name: employee, org_emp_dept_id: deptPid, org_emp_position_id: createdPosition.recordId,
  });
  expect(createdEmployee.code).toBe('0');

  const account = await page.request.post('/api/admin/users', { data: {
    email, displayName: stamp, initialPassword: 'MemberE2e!2026', roleCodes: ['tenant_member'], sendInviteEmail: false,
  } });
  expect(String((await account.json()).code)).toBe('0');

  await openOrganizationMenu(page, '/p/tenant_member');
  const row = page.getByRole('row').filter({ hasText: stamp });
  await row.getByRole('button', { name: '查看账号', exact: true }).click();
  await expect(page).toHaveURL(/\/organization\/members\//);
  const accountPath = new URL(page.url()).pathname.replace('/organization/members/', '/api/tenant/members/');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: '关联人员档案', exact: true }) });
  await expect(card.getByText('无人员档案')).toBeVisible();
  await card.getByRole('button', { name: '关联人员档案', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: '确认关联' })).toBeDisabled();
  const search = dialog.getByRole('textbox', { name: '搜索姓名或工号' });
  await search.fill(`invalid-${stamp}`);
  await expect(dialog.getByText('没有符合条件的人员档案。')).toBeVisible();
  await search.fill(employee);
  const option = dialog.getByRole('radio', { name: new RegExp(employee) });
  await expect(option).toBeVisible();
  await expect(dialog.getByText(`${department} / ${position}`)).toBeVisible();
  await option.check();
  await page.screenshot({ path: testInfo.outputPath('personnel-selected.png') });

  const linking = page.waitForResponse(response =>
    new URL(response.url()).pathname === `${accountPath}/personnel/${createdEmployee.recordId}`
      && response.request().method() === 'PUT');
  await dialog.getByRole('button', { name: '确认关联' }).click();
  expect(String((await (await linking).json()).code)).toBe('0');
  await expect(card.getByRole('link', { name: '查看人员档案' })).toHaveAttribute('href',
    `/p/org_employee/view/${createdEmployee.recordId}`);
  await page.reload();
  await expect(card).toContainText(employee);
  await expect(card).toContainText(`${department} / ${position}`);
  await page.screenshot({ path: testInfo.outputPath('personnel-linked.png') });

  await card.getByRole('button', { name: '解除关联', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: '确认解除关联' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('personnel-unlink-confirmation.png') });
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(card).toContainText(employee);
  await card.getByRole('button', { name: '解除关联', exact: true }).click();
  const unlinking = page.waitForResponse(response =>
    new URL(response.url()).pathname === `${accountPath}/personnel/${createdEmployee.recordId}`
      && response.request().method() === 'DELETE');
  await dialog.getByRole('button', { name: '确认解除', exact: true }).click();
  expect(String((await (await unlinking).json()).code)).toBe('0');
  await page.reload();
  await expect(card.getByText('无人员档案')).toBeVisible();
  await expect(page.getByTestId('member-status')).toHaveText('已激活');
  await card.getByRole('button', { name: '关联人员档案', exact: true }).click();
  await dialog.getByRole('textbox', { name: '搜索姓名或工号' }).fill(employee);
  await expect(dialog.getByRole('radio', { name: new RegExp(employee) })).toBeVisible();
});
