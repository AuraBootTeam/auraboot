import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GrantPicker } from '../contract/GrantPicker';
const api = vi.hoisted(() => vi.fn());
vi.mock('../services/reportDesignerService', () => ({ request: api }));
vi.mock('../contract/grid/GridSetup', () => ({
  buttonClass: '',
  inputClass: '',
  useLabel: () => (_: string, en: string) => en,
}));
function Editor({ initial = '' }: { initial?: string }) {
  const [value, set] = useState(initial);
  return <GrantPicker kind="role" subject={value} onChange={set} />;
}
const row = (code: string) => ({ code, name: 'Group ' + code, status: 'active' });
describe('Portal audience selection', () => {
  beforeEach(() => {
    api.mockReset();
  });
  afterEach(cleanup);
  it('retains previous selections across searches, rejects late pages and lets the editor clear them', async () => {
    let finish!: (value: unknown) => void;
    api
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce({ records: [row('West')], total: 1 })
      .mockResolvedValueOnce({ records: [row('East')], total: 1 });
    render(<Editor />);
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: 'West' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: /West/ }));
    await act(async () => finish({ records: [row('Old')], total: 1 }));
    expect(screen.queryByText('Group Old')).toBeNull();
    fireEvent.change(input, { target: { value: 'East' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: /East/ }));
    expect(screen.getByTestId('grant-selected')).toHaveTextContent('Group West');
    expect(screen.getByTestId('grant-selected')).toHaveTextContent('Group East');
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByTestId('grant-selected')).toBeEmptyDOMElement();
  });
  it('caps a multi-grant at twenty and reopens a slot on removal', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => 'r' + i);
    api.mockImplementation(async (url: string) => {
      const keyword = new URL(url, 'https://example.org').searchParams.get('keyword');
      return { records: [row(keyword || 'Next')], total: 1 };
    });
    render(<Editor initial={ids.join(',')} />);
    const choice = await screen.findByRole('checkbox', { name: /Next/ });
    expect(choice).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Group r0' }));
    expect(choice).toBeEnabled();
    fireEvent.click(choice);
    expect(screen.getByText('Selected 20 / 20')).toBeVisible();
  });
});

vi.mock('~/shared/services/organizationService', () => ({
  organizationService: {
    getDepartmentTree: async () => ({
      data: [{ pid: 'north', name: 'North', children: [{pid:'west', name:'West', children:[]}]}],
    }),
  },
}));

it.each(['department', 'department_tree'])('selects only the parent identifier for %s', async (kind) => {
  const save = vi.fn();
  const view = render(<GrantPicker kind={kind} subject="" onChange={save} />);
  try {
    const items = await screen.findAllByRole('checkbox');
    expect(items).toHaveLength(2);
    fireEvent.click(items[0]);
    expect(save).toHaveBeenCalledWith('north');
    expect(screen.getByText('North / West')).toBeInTheDocument();
  } finally {
    view.unmount();
  }
});
