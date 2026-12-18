import { test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RecordReport, RecordReportContext, reportInputs } from './RecordReport';

vi.mock('~/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { tenantId: 1, id: 2 }, hasPermission: () => false }),
}));

test('only explicitly selected scalar fields and the authoritative record identity are forwarded', () => {
  expect(
    JSON.parse(
      reportInputs({ customer: '$pid', n: 'amount', flag: 'active' }, 'order1', {
        pid: 'spoof',
        amount: 0,
        active: false,
        secret: 'private',
      })!,
    ),
  ).toEqual({ customer: 'order1', n: '0', flag: 'false' });
  for (const value of [null, undefined, [], {}, NaN, Infinity, ' '])
    expect(reportInputs({ customer: 'name' }, 'a', { name: value })).toBeNull();
  expect(reportInputs({ x: 'toString' }, 'a', {})).toBeNull();
  expect(reportInputs({ x: '$pid' }, undefined, {})).toBeNull();
});

test('drop stale content on record switch, permission denial and unavailable notification', () => {
  const block = {
    id: 'x',
    blockType: 'report-embed',
    props: { reportPid: 'r', bindings: { key: 'title' } },
  };
  function View({ notify }: { notify: (s: string) => void }) {
    return (
      <>
        <input aria-label="state" />
        <button onClick={() => notify('unavailable')}>deny</button>
      </>
    );
  }
  const draw = (recordPid: string, permissionCode?: string) => (
    <RecordReportContext.Provider value={View}>
      <RecordReport
        locale="en"
        recordPid={recordPid}
        record={{ title: 'same' }}
        block={{ ...block, permissionCode }}
      />
    </RecordReportContext.Provider>
  );
  const { rerender } = render(draw('a'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'private' } });
  rerender(draw('b'));
  expect(screen.getByRole('textbox')).toHaveValue('');
  fireEvent.click(screen.getByText('deny'));
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByText('Retry'));
  expect(screen.getByRole('textbox')).toBeVisible();
  rerender(draw('b', 'restricted'));
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('build ordered route lists and a strict inclusive date interval from explicit fields', () => {
  const config = { ids: ['$pid', 'tags', 'amount'], period: { start: 'from', end: 'to' } };
  const record = { tags: ['a,b', 'c'], amount: 0, from: '2024-02-29', to: '2024-03-01' };
  expect(JSON.parse(reportInputs(config, 'p', record)!)).toEqual({
    ids: ['p', 'a,b', 'c', '0'],
    period: { start: '2024-02-29', end: '2024-03-01' },
  });
  for (const changes of [
    { tags: [] },
    { tags: ['x', {}] },
    { tags: [['nested']] },
    { tags: [''] },
    { tags: null },
    { from: '2023-02-29' },
    { from: '2024-03-02' },
    { to: undefined },
    { to: '2024-03-01T00:00Z' },
  ]) {
    expect(reportInputs(config, 'p', { ...record, ...changes })).toBeNull();
  }
  expect(
    reportInputs({ period: { start: 'from', end: 'to', unexpected: 'amount' } }, 'p', record),
  ).toBeNull();
  expect(reportInputs({ ids: ['tags'] }, 'p', { tags: Array(100).fill('a') })).not.toBeNull();
  expect(reportInputs({ ids: ['tags', '$pid'] }, 'p', { tags: Array(100).fill('a') })).toBeNull();
  expect(
    reportInputs({ ids: ['tags'] }, 'p', { tags: Array(100).fill('a'.repeat(512)) }),
  ).toBeNull();
});
