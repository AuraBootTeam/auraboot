import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Studio, StudioTools } from './Studio';
import { StudioPreview } from './StudioPreview';
import { blank } from './grid/commands';
import { empty } from './history';
const request = vi.hoisted(() => vi.fn());
vi.mock('../services/reportDesignerService', () => ({ request }));
vi.mock('~/utils/i18n', () => ({ useSmartText: () => (v: { en: string }) => v.en }));
vi.mock('./grid/PaperPanel', () => ({ Sheet: ({ page }: { page: string }) => <p>{page}</p> }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  request.mockReset();
});
const doc = blank('Quarter', {
  id: 'root',
  source: { kind: 'model', modelCode: 'orders' },
  fields: [{ id: 'secret_id', label: 'City', type: 'string', nullable: false }],
  grain: ['secret_id'],
  filters: [],
  orderBy: [],
});
function setup() {
  const main = document.createElement('main');
  document.body.append(main);
  const dock = document.createElement('div');
  main.append(dock);
  return {
    dock,
    preview: dock,
    inspect: vi.fn(),
    show: vi.fn(),
    compile: vi.fn(),
    save: vi.fn(),
    canSave: false,
    busy: false,
    code: 'sales',
  };
}
it('resolves display labels into bindings and keeps command availability tied to the journal', () => {
  const host = { ...setup(), preview: null };
  const bind = vi.fn(),
    move = vi.fn();
  render(
    <Studio.Provider value={host}>
      <StudioTools
        doc={doc}
        journal={{ log: empty, replace: vi.fn(), move, commit: vi.fn() }}
        move={move}
        label="B2"
        bind={bind}
      >
        {null}
      </StudioTools>
    </Studio.Provider>,
  );
  expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Undo' })).toHaveAttribute(
    'data-report-command',
    'undo',
  );
  expect(screen.getByRole('button', { name: 'Redo' })).toHaveAttribute(
    'data-report-command',
    'redo',
  );
  expect(screen.getByRole('button', { name: 'Commit design' })).toBeDisabled();
  fireEvent.click(screen.getByText('Resources'));
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'cit' } });
  expect(screen.getByTestId('studio-resources')).not.toHaveTextContent('secret_id');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(bind).toHaveBeenCalledWith('field:secret_id');
  expect(screen.queryByRole('searchbox')).toBeNull();
});
it('cancels obsolete draft queries and ignores their late responses', async () => {
  const host = setup();
  let stale!: (v: unknown) => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stale = resolve;
        }),
    )
    .mockResolvedValueOnce({ pages: ['West', 'Next page'] });
  const ui = (city: string, invalid = false) => (
    <Studio.Provider value={host}>
      <StudioPreview doc={doc} params={{ city }} invalid={invalid}>
        {null}
      </StudioPreview>
    </Studio.Provider>
  );
  const view = render(ui('East'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  view.rerender(ui('West'));
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  await screen.findByText('West');
  expect(JSON.parse(request.mock.calls[1][1].body).trial.parameters).toEqual({ city: 'West' });
  await act(async () => stale({ pages: ['East'] }));
  expect(screen.queryByText('East')).toBeNull();
  fireEvent.click(screen.getByText('Next'));
  expect(screen.getByText('Next page')).toBeVisible();
  view.rerender(ui('', true));
  expect(screen.getByRole('alert')).toHaveTextContent('required');
  expect(screen.queryByText('Next page')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});
it('lets a failed draft retry without posting a save', async () => {
  const host = setup();
  request.mockRejectedValueOnce(Error('unavailable')).mockResolvedValueOnce({ pages: [] });
  render(
    <Studio.Provider value={host}>
      <StudioPreview doc={doc} params={{}} invalid={false}>
        {null}
      </StudioPreview>
    </Studio.Provider>,
  );
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Refresh preview'));
  await screen.findByText('No pages for these filters');
  expect(request.mock.calls.map((call) => call[0])).toEqual(
    Array(2).fill('/api/report-definitions/paper'),
  );
});
