import { test, expect } from '../../fixtures';
import { uniqueId } from '../helpers';
import {
  cleanupRows,
  ensureQuoteRoleUser,
  executeCommand,
  makeQuoteRoleUser,
  openQuoteRolePage,
  type CreatedRows,
} from './quote-e2e-helpers';

const QUOTE_NEW = '/p/qo_quote_common/new?commandCode=qo_quote_common:create';

test.describe('Quote form reference dropdowns searchable (DD-04/05) @smoke', () => {
  test('DD-04/05 quote form reference dropdowns load options + filter on input', async ({ browser, page: admin }) => {
    test.setTimeout(120_000);
    const uid = uniqueId('ldd').replace(/_/g, '-');
    const sales = makeQuoteRoleUser('qo_sales', uid, ['qo_sales']);
    await ensureQuoteRoleUser(admin, sales);
    const { context, page } = await openQuoteRolePage(browser, sales);
    const created: CreatedRows = { quoteId: '', quoteCode: '', rows: [] };
    try {
      const accountName = `LDD Cust ${uid}`;
      const account = await executeCommand(page, 'crm:create_account', { crm_acc_name: accountName }, undefined, 'create');
      const accountId = String(account.recordId ?? '');
      expect(accountId, 'sales created its own customer option').toBeTruthy();
      created.rows.push({ model: 'crm_account_common', pid: accountId });

      const projectName = `LDD Proj ${uid}`;
      const project = await executeCommand(page, 'bom:create_project', {
        bom_project_name: projectName,
        bom_pcba_code: `LDD-${uid}`,
        bom_project_customer_id: accountId,
      }, undefined, 'create');
      const projectId = String(project.recordId ?? project.projectId ?? '');
      expect(projectId, 'sales created its own project option').toBeTruthy();
      created.rows.push({ model: 'req_requirement_set_pcba_bom', pid: projectId });

      await page.goto(QUOTE_NEW, { waitUntil: 'domcontentloaded' });
      for (const { field, model, label, id } of [
        { field: 'qo_quote_crm_account_id', model: 'crm_account_common', label: accountName, id: accountId },
        { field: 'qo_quote_project_id', model: 'req_requirement_set_pcba_bom', label: projectName, id: projectId },
      ]) {
        const trigger = page.getByTestId(`select-trigger-${field}`);
        await expect(trigger).toBeVisible();
        await trigger.click();
        const list = page.getByRole('listbox');
        const options = list.locator('[role="option"][data-value]');
        await expect(options.first()).toBeVisible();
        const option = list.locator(`[role="option"][data-value="${id}"]`);
        for (const term of [`NO-MATCH-${uid}`, label]) {
          const response = page.waitForResponse(r => {
            const url = new URL(r.url());
            return r.request().method() === 'GET'
              && url.pathname === `/api/dynamic/${model}/list`
              && url.searchParams.get('keyword') === term;
          });
          await trigger.fill(term);
          const result = await response;
          expect(result.status()).toBe(200);
          expect(String((await result.json()).code)).toBe('0');
          if (term === label) {
            await expect(option).toBeVisible();
          } else {
            await expect(list.getByRole('status')).toHaveText(/^(无匹配结果|No results)$/);
            await expect(options).toHaveCount(0);
          }
        }
        await option.click();
        await expect(trigger).toHaveValue(label);
      }
    } finally {
      try {
        if (created.rows.length) await cleanupRows(admin, created);
      } finally {
        await context.close();
      }
    }
  });
});
