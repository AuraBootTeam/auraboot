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
