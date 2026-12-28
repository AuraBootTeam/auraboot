import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { dynamicService } from '~/shared/services/dynamicService';
import { TreeView } from '../TreeView';

vi.mock('~/contexts/I18nContext', () => ({ useI18n: () => ({ locale: 'zh-CN' }) }));
vi.mock('~/shared/services/dynamicService', () => ({
  dynamicService: {
    findByPage: vi.fn(async () => ({
      records: [
        { pid: 'root', name: '交付', amount: 12000 },
        { pid: 'child', parent: 'root', name: '实施', amount: 0 },
      ],
    })),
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

it('reads past the API page limit to join children to later parents', async () => {
  const find = vi.mocked(dynamicService.findByPage);
  const records = Array.from({ length: 500 }, (_, i) => ({ pid: String(i), name: String(i), parent: 'last' }));
  find.mockResolvedValueOnce({ records, total: null, page: 1, pageSize: 500, totalPages: null, hasNext: true, hasPrevious: false })
    .mockResolvedValueOnce({ records: [{ pid: 'last', name: 'Parent' }], total: 501, page: 2, pageSize: 500, totalPages: 2, hasNext: false, hasPrevious: true });
  render(<TreeView modelCode="items" viewConfig={{ treeParentField: 'parent' }} />);
  expect(await screen.findByText('Parent')).toBeVisible();
  expect(screen.getByTestId('tree-node-count')).toHaveTextContent('501');
  expect(find).toHaveBeenLastCalledWith('items', { pageNum: 2, pageSize: 500, countMode: 'exact' });
});
