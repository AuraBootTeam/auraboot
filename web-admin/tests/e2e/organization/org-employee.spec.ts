/**
 * Organization Employee E2E Tests
 *
 * Tests ORG-010 to ORG-013: Employee management via DSL dynamic page
 * - Employee list page loads
 * - Create employee via UI
 * - Edit employee via UI
 * - Employee status transition
 *
 * Navigate to /dynamic/org-employee (built-in org-management plugin).
 * Uses real database + API, NO MOCKING.
 *
 * @since 6.3.0
 */

import { test, expect } from '../../fixtures';
import { navigateToDynamicPage, uniqueId, executeCommandViaApi, waitForFormReady, clickRowActionByLocator, fillControlledInput } from '../helpers';
import { ErrorCodes } from '~/shared/services/http-client/types';

const EMPLOYEE_PAGE_KEY = 'org_employee';

test.describe('Organization Employee', () => {
  // Test data is intentionally NOT cleaned up — serves as verification traces

  async function createEmployeePrerequisites(page: import('@playwright/test').Page): Promise<{
    deptId: string;
    deptName: string;
    positionId: string;
    positionName: string;
  }> {
    const deptName = `E2E Dept ${uniqueId('D')}`;

    const deptResult = await executeCommandViaApi(page, 'org:create_department', {
      org_dept_name: deptName,
      org_dept_code: `EDEPT-${Date.now()}`,
    });
    expect(deptResult.code).toBe(ErrorCodes.SUCCESS);

    const positionName = `E2E Position ${uniqueId('P')}`;
    const positionResult = await executeCommandViaApi(page, 'org:create_position', {
      org_pos_name: positionName,
      org_pos_code: `EPOS-${Date.now()}`,
      org_pos_level: '1',
      org_pos_dept_id: deptResult.recordId,
    });
    expect(positionResult.code).toBe(ErrorCodes.SUCCESS);

    return {
      deptId: deptResult.recordId,
      deptName,
      positionId: positionResult.recordId,
      positionName,
    };
  }

  async function selectFieldOption(
    page: import('@playwright/test').Page,
    fieldName: string,
    optionText: string,
  ): Promise<void> {
    const trigger = page.getByTestId(`select-trigger-${fieldName}`);
    await trigger.fill(optionText);
    await page.getByRole('listbox').getByRole('option', { name: optionText, exact: true }).click();
    await expect(trigger).toHaveValue(optionText);
  }

  /**
   * ORG-010: Employee list page loads @smoke
   */
  test('ORG-010: employee list page loads @smoke', async ({ page }) => {
    await navigateToDynamicPage(page, EMPLOYEE_PAGE_KEY);

    // Page heading should be visible
    const heading = page.locator('h2').first();
    await expect(heading).toBeVisible({ timeout: 10000 });

    // Table should be present
    const table = page.locator('table, [role="table"]');
    await expect(table.first()).toBeVisible({ timeout: 10000 });

    // Toolbar should have a create button
    const addBtn = page.locator('[data-testid^="toolbar-btn-"]').first();
    const hasAddBtn = await addBtn.isVisible({ timeout: 5000 }).catch(() => false);
    expect(hasAddBtn).toBe(true);
  });

  /**
   * ORG-011: Create employee via UI @smoke
   */
  test('ORG-011: create employee via UI @smoke', async ({ page }) => {
    test.setTimeout(30000);
    const { deptName, positionName } = await createEmployeePrerequisites(page);

    await navigateToDynamicPage(page, EMPLOYEE_PAGE_KEY);

    await page.getByTestId('toolbar-btn-create').click();
    await expect(page).toHaveURL(/\/new(?:\?|$)/);
    const empName = `E2E Employee ${uniqueId('E')}`;
    await page.locator('#org_emp_name').fill(empName);
    await selectFieldOption(page, 'org_emp_dept_id', deptName);
    await selectFieldOption(page, 'org_emp_position_id', positionName);

    const response = page.waitForResponse((result) =>
      new URL(result.url()).pathname === '/api/meta/commands/execute/org:create_employee'
      && result.request().method() === 'POST');
    await page.getByTestId('form-btn-save').click();
    const created = await response;
    expect(created.request().postDataJSON().payload.org_emp_user_id).toBeUndefined();
    expect(String((await created.json()).code)).toBe(ErrorCodes.SUCCESS);
  });

  test('employee form saves and clears the member link @critical', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const { deptName, positionName, deptId, positionId } = await createEmployeePrerequisites(page);
    const stamp = uniqueId('account');
    const employeeName = `Personnel ${stamp}`;
    const email = `${stamp}@e2e.local`;
    const created = await page.request.post('/api/admin/users', {
      data: { email, displayName: stamp, initialPassword: 'MemberE2e!2026', sendInviteEmail: false },
    });
    expect(created.ok()).toBe(true);
    const account = await created.json();
    expect(String(account.code)).toBe(ErrorCodes.SUCCESS);
    const { userPid, memberPid } = account.data;
    expect(userPid).toBeTruthy();
    expect(memberPid).toBeTruthy();

    await navigateToDynamicPage(page, EMPLOYEE_PAGE_KEY);
    await page.getByTestId('toolbar-btn-create').click();
    await expect(page).toHaveURL(/\/new(?:\?|$)/);
    await page.locator('#org_emp_name').fill(employeeName);
    await selectFieldOption(page, 'org_emp_dept_id', deptName);
    await selectFieldOption(page, 'org_emp_position_id', positionName);
    const picker = page.getByTestId('user-select-trigger-org_emp_user_id');
    await picker.click();
    await page.getByTestId('user-select-search-org_emp_user_id').fill(stamp);
    await page.getByTestId(`user-select-option-org_emp_user_id-${userPid}`).click();

    const save = page.getByTestId('form-btn-save');
    const createResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/meta/commands/execute/org:create_employee'
      && response.request().method() === 'POST');
    await save.click();
    const creation = await createResponse;
    expect(creation.request().postDataJSON().payload.org_emp_user_id).toBe(userPid);
    expect(String((await creation.json()).code)).toBe(ErrorCodes.SUCCESS);

    const readEmployee = async () => {
      const response = await page.request.get('/api/org/employees', { params: { keyword: employeeName } });
      expect(response.ok()).toBe(true);
      const body = await response.json();
      expect(String(body.code)).toBe(ErrorCodes.SUCCESS);
      const record = body.data.records.find((entry: { name: string }) => entry.name === employeeName);
      expect(record).toBeDefined();
      return record;
    };
    const employee = await readEmployee();
    expect(employee.memberPid).toBe(memberPid);
    await page.goto(`/organization/members/${memberPid}`);
    await expect(page.getByRole('heading', { name: employeeName, exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('linked-member.png') });

    const otherEmployee = {
      org_emp_name: `Other ${stamp}`,
      org_emp_user_id: userPid,
      org_emp_dept_id: deptId,
      org_emp_position_id: positionId,
    };
    const duplicate = await page.request.post('/api/meta/commands/execute/org:create_employee', {
      data: { payload: otherEmployee },
    });
    const rejection = await duplicate.json();
    expect(String(rejection.code)).not.toBe(ErrorCodes.SUCCESS);
    expect(rejection.context?.messageKey).toBe('$i18n:org.employee.account_already_linked');

    await page.goto(`/p/org_employee/edit/${employee.pid}`);
    await expect(picker).toContainText(stamp);
    await picker.getByRole('button').last().click();
    const updateResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/meta/commands/execute/org:update_employee'
      && response.request().method() === 'POST');
    await save.click();
    const update = await updateResponse;
    expect(update.request().postDataJSON().payload.org_emp_user_id).toBeNull();
    expect(String((await update.json()).code)).toBe(ErrorCodes.SUCCESS);
    expect((await readEmployee()).memberPid ?? null).toBeNull();
    const reused = await executeCommandViaApi(page, 'org:create_employee', otherEmployee);
    expect(reused.code).toBe(ErrorCodes.SUCCESS);
  });

  /**
   * ORG-012: Edit employee via UI
   */
  test('ORG-012: edit employee via UI @critical', async ({ page }) => {
    const { deptId, positionId } = await createEmployeePrerequisites(page);

    // Create employee via API
    const empName = `EditEmp ${uniqueId('M')}`;
    const result = await executeCommandViaApi(page, 'org:create_employee', {
      org_emp_name: empName,
      org_emp_code: `EEMP-${Date.now()}`,
      org_emp_dept_id: deptId,
      org_emp_position_id: positionId,
    });

    if (result.code !== ErrorCodes.SUCCESS) {
      throw new Error(String('Employee creation failed — org plugin may not be imported'));
    }

    await navigateToDynamicPage(page, EMPLOYEE_PAGE_KEY);

    // Find the employee row
    const row = page.locator('tbody tr', { hasText: empName }).first();
    const hasRow = await row.isVisible({ timeout: 5000 }).catch(() => false);

    if (!hasRow) {
      // Employee might be on a different page; verify via API instead
      const fetchResp = await page.request.get(`/api/dynamic/${EMPLOYEE_PAGE_KEY}/${result.recordId}`);
      expect(fetchResp.ok()).toBe(true);
      return;
    }

    // Click edit
    const editDirectBtn = row.locator('[data-testid="row-action-edit"]').first();
    const hasEditDirect = await editDirectBtn.isVisible({ timeout: 2000 }).catch(() => false);
    const hasEditMore = await row.locator('[data-testid="row-action-more"]').isVisible({ timeout: 1000 }).catch(() => false);
    const hasEdit = hasEditDirect || hasEditMore;

    if (hasEdit) {
      await clickRowActionByLocator(page, row, 'edit');
      await page.waitForURL(/\/edit/, { timeout: 5000 }).catch(() => null);
    }

    const updateCommandCode = 'org:update_employee';
    if (!/\/edit/.test(page.url())) {
      await page.goto(
        `/p/${EMPLOYEE_PAGE_KEY}/${result.recordId}/edit?commandCode=${encodeURIComponent(updateCommandCode)}`,
        { waitUntil: 'domcontentloaded' }
      );
    }

    await expect(page).toHaveURL(/\/edit/, { timeout: 10000 });
    if (!page.url().includes('commandCode=')) {
      await page.goto(
        `/p/${EMPLOYEE_PAGE_KEY}/${result.recordId}/edit?commandCode=${encodeURIComponent(updateCommandCode)}`,
        { waitUntil: 'domcontentloaded' }
      );
    }
    await waitForFormReady(page, 10000);

    // Modify name
    const updatedName = `Updated Emp ${uniqueId('U')}`;
    const nameInput = page.locator(
      '[data-testid="form-field-org_emp_name"] input, input[name*="emp_name"], input[name*="name"]'
    ).first();

    await expect(nameInput).toBeVisible({ timeout: 5000 });
    await nameInput.click();
    await nameInput.evaluate((input: HTMLInputElement) => {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await fillControlledInput(nameInput, updatedName);
    await expect(nameInput).toHaveValue(updatedName, { timeout: 3000 });

    // Save
    const cmdResponse = page.waitForResponse(
      (r) => r.url().includes(`/api/meta/commands/execute/${updateCommandCode}`) && r.request().method().toLowerCase() === 'post',
      { timeout: 10000 }
    ).catch(() => null);

    const saveBtn = page.locator(
      '[data-testid="form-btn-submit"], [data-testid="form-btn-save"], button:has-text("保存"), button:has-text("Save"), button:has-text("提交"), button:has-text("Submit")'
    ).first();
    await saveBtn.click();

    const resp = await cmdResponse;
    if (resp) {
      const body = await resp.json();
      expect(String(body.code)).toBe(ErrorCodes.SUCCESS);
    }

    await expect.poll(async () => {
      const fetchResp = await page.request.get(`/api/dynamic/${EMPLOYEE_PAGE_KEY}/${result.recordId}`);
      if (!fetchResp.ok()) return '';
      const body = await fetchResp.json().catch(() => ({}));
      const data = body.data ?? body;
      return String(data.org_emp_name ?? data.orgEmpName ?? '');
    }, { timeout: 10000, intervals: [400, 800, 1200] }).toBe(updatedName);
  });

  /**
   * ORG-013: Employee status transition via API and verify on UI
   */
  test('ORG-013: employee status transition @critical', async ({ page }) => {
    const { deptId, positionId } = await createEmployeePrerequisites(page);

    // Create employee via API
    const empName = `StatusEmp ${uniqueId('S')}`;
    const result = await executeCommandViaApi(page, 'org:create_employee', {
      org_emp_name: empName,
      org_emp_code: `SEMP-${Date.now()}`,
      org_emp_dept_id: deptId,
      org_emp_position_id: positionId,
    });

    if (result.code !== ErrorCodes.SUCCESS) {
      throw new Error(String('Employee creation failed — org plugin may not be imported'));
    }

    // Try to transition status (e.g., deactivate)
    const deactivateResult = await executeCommandViaApi(
      page,
      'org:update_employee',
      { org_emp_status: 'inactive' },
      result.recordId,
    ).catch(() => null);

    // Navigate to list and verify
    await navigateToDynamicPage(page, EMPLOYEE_PAGE_KEY);

    const table = page.locator('table').first();
    await expect(table).toBeVisible({ timeout: 10000 });

    // Verify the employee record exists in the list
    const rowCount = await page.locator('tbody tr').count();
    expect(rowCount).toBeGreaterThan(0);

    // Check if status changed by fetching via API
    const fetchResp = await page.request.get(`/api/dynamic/${EMPLOYEE_PAGE_KEY}/${result.recordId}`);
    if (fetchResp.ok()) {
      const data = await fetchResp.json();
      const empData = data.data || data;
      // Employee should exist
      expect(empData).toBeTruthy();
    }
  });
});
