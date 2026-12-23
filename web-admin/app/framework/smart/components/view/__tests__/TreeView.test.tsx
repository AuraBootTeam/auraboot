import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TreeView } from '../TreeView';

vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ locale: 'zh-CN' }) }));
vi.mock('~/shared/services/dynamicService', () => ({
  dynamicService: {
    findByPage: async () => ({
      records: [
        { pid: 'root', name: '交付', amount: 12000 },
        { pid: 'child', parent: 'root', name: '实施', amount: 0 },
      ],
    }),
  },
}));

it('uses localized column titles and expands without opening the parent record', async () => {
  const open = vi.fn();
  render(
    <TreeView modelCode="items" onNodeClick={open}
      fieldLabels={{ name: '事项', amount: '预算（元）' }}
      viewConfig={{ treeParentField: 'parent', treeDisplayFields: ['amount'] }}
    />,
  );
  expect(await screen.findByText('预算（元）')).toBeVisible();
  expect(screen.getByText('12,000')).toBeVisible();
  const expand = screen.getByTestId('tree-expand-root');
  fireEvent.keyDown(expand, { key: 'Enter' });
  fireEvent.click(expand);
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText('0')).toBeVisible();
  fireEvent.click(screen.getByText('实施'));
  expect(open).toHaveBeenCalledWith('child');
});
