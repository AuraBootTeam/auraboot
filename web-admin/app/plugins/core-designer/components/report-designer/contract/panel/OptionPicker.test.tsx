import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OptionPicker } from './OptionPicker';
const call = vi.hoisted(() => vi.fn());
vi.mock('../../services/reportDesignerService', () => ({ request: call }));
vi.mock('../grid/GridSetup', () => ({
  useLabel: () => (_: string, en: string) => en,
  inputClass: '',
  buttonClass: '',
}));
afterEach(() => {
  cleanup();
  call.mockReset();
});
function mount() {
  return render(
    <OptionPicker
      parameter="team"
      label="Office"
      multiple={false}
      widget="department"
      values={{ team: 'saved' }}
      update={vi.fn()}
    />,
  );
}
it('requests only a bounded directory window and resolves selections again on every search', async () => {
  const last = { value: 'p20', label: 'Last' };
  call
    .mockResolvedValueOnce({
      rows: [last],
      more: true,
      resolved: [{ label: 'Saved', value: 'saved' }],
    })
    .mockResolvedValueOnce({ rows: [{ value: 'p21', label: 'West' }], more: false, resolved: [] })
    .mockResolvedValueOnce({ rows: [], more: false, resolved: [] });
  mount();
  expect(await screen.findByTestId('directory-selection')).toHaveTextContent('Saved');
  expect(call.mock.calls[0][0]).toBe('/api/org/departments/options');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByRole('radio', { name: 'West' });
  expect(JSON.parse(call.mock.calls[1][1].body)).toEqual({
    includeRoots: false,
    page: 1,
    after: last,
    selected: ['saved'],
    search: '',
  });
  expect(screen.queryByTestId('directory-selection')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'East' } });
  await screen.findByText('No matches');
  expect(JSON.parse(call.mock.calls[2][1].body)).toEqual({
    includeRoots: false,
    page: 0,
    selected: ['saved'],
    search: 'East',
  });
});
it('aborts superseded searches and ignores late results', async () => {
  let finish!: (v: unknown) => void;
  call
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ rows: [{ value: 'ok', label: 'East' }], more: false });
  mount();
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'East' } });
  expect(call.mock.calls[0][1].signal.aborted).toBe(true);
  await screen.findByRole('radio', { name: 'East' });
  finish({ rows: [{ value: 'stale', label: 'Wrong' }], more: false });
  await Promise.resolve();
  expect(screen.getByRole('radio', { name: 'East' })).toBeVisible();
});
