import { expect, it } from 'vitest';
import { sidebarSymbol } from '../sidebarSymbol';
import { Receipt, UserRound, Building2, ClipboardList, ListChecks } from 'lucide-react';
it('distinguishes generated menus in both locales and preserves authored icons', () => {
  for (const [zh, en, component] of [
    ['服务费用管理', 'Fees', Receipt],
    ['服务负责人管理', 'Agents', UserRound],
    ['客户管理', 'Customers', Building2],
    ['客户工单', 'Tickets', ClipboardList],
    ['服务明细', 'Details', ListChecks],
  ] as const) {
    expect(sidebarSymbol(null, zh, 16).type).toBe(component);
    expect(sidebarSymbol(undefined, en, 16).type).toBe(component);
  }
  expect(sidebarSymbol('Users', 'Fees', 16).type).not.toBe(Receipt);
});
