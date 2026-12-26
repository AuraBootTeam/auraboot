import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunExecutionControls, type Progress } from '../components-internal/RunExecutionControls';

const { get, post, hasPermission } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  hasPermission: vi.fn(),
}));
vi.mock('~/shared/services/http-client', () => ({ get, post }));
vi.mock('~/contexts/AuthContext', () => ({ usePermissions: () => ({ hasPermission }) }));

const state = (status: Progress['state'], runPid = 'original') => ({
  code: '0',
  data: { state: status, runPid, taskPid: 'task', step: 1, pauseRequested: false },
});
const view = (pid = 'original', onProgress = vi.fn()) => (
  <RunExecutionControls key={pid} runPid={pid} onProgress={onProgress} l={(_, en) => en} />
);

describe('ACP-22 execution controls', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    hasPermission.mockImplementation((code: string) => code === 'acp.runtime.manage');
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('follows a successor but polls the original and never confuses acceptance with completion', async () => {
    get
      .mockResolvedValueOnce(state('WAITING_USER'))
      .mockResolvedValueOnce(state('QUEUED'))
      .mockResolvedValueOnce(state('RUNNING', 'child'))
      .mockResolvedValue(state('COMPLETED', 'child'));
    post.mockResolvedValue({ code: '0' });
    const progress = vi.fn();
    render(view('original', progress));
    const resume = await screen.findByRole('button', { name: 'Resume' });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(resume);
      fireEvent.click(resume);
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Queued')).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => {
      fireEvent.click(screen.getByText('Pause'));
    });
    expect(post).toHaveBeenLastCalledWith('/api/agent/run/child/pause', {});
    expect(progress).toHaveBeenLastCalledWith(state('COMPLETED', 'child').data);
    expect(get.mock.calls.every(([url]) => url === '/api/agent/run/original/progress')).toBe(true);
    const count = get.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(get).toHaveBeenCalledTimes(count);
  });

  it('preserves unsaved input on business failure and requires explicit save before resume', async () => {
    get.mockResolvedValue(state('WAITING_USER'));
    post.mockResolvedValueOnce({ code: '40000' }).mockResolvedValueOnce({ code: '0' });
    render(view());
    const input = await screen.findByRole('textbox');
    const save = screen.getByText('Save instructions');
    expect(input).toHaveAttribute('maxlength', '2000');
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: '  Only overdue accounts  ' } });
    expect(screen.getByText('Resume')).toBeDisabled();
    fireEvent.click(save);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(input).toHaveValue('  Only overdue accounts  ');
    fireEvent.click(save);
    await screen.findByText('Instructions saved for the next step.');
    expect(post).toHaveBeenLastCalledWith('/api/agent/run/original/instruction', {
      instruction: 'Only overdue accounts',
    });
    expect(screen.getByText('Resume')).toBeEnabled();
  });

  it('discards stale reads after switching rows', async () => {
    let finish!: (value: unknown) => void;
    get
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue(state('WAITING_APPROVAL', 'other'));
    const { rerender } = render(view());
    rerender(view('other'));
    await screen.findByText('Awaiting approval');
    await act(async () => finish(state('WAITING_USER')));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('clears a draft if another client resumes before it is saved', async () => {
    get
      .mockResolvedValueOnce(state('WAITING_USER'))
      .mockResolvedValue(state('WAITING_USER', 'child'));
    vi.useFakeTimers();
    await act(async () => {
      render(view());
    });
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Do not forward' } });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(post).not.toHaveBeenCalled();
  });

  it('does not permit another pause or an edit while the current step is committing', async () => {
    const pending = state('RUNNING');
    pending.data.pauseRequested = true;
    get.mockResolvedValue(pending);
    render(view());
    await screen.findByText('Pausing after this step');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each(['PARTIAL', 'BUDGET_EXCEEDED', 'FAILED', 'CANCELLED', 'WAITING_APPROVAL'] as const)(
    'has no resume action for %s',
    async (s) => {
      get.mockResolvedValue(state(s));
      const progress = vi.fn();
      render(view('original', progress));
      await act(async () => {});
      expect(progress).toHaveBeenCalled();
      expect(screen.queryByRole('button')).toBeNull();
    },
  );
  it('does not offer steering to a read-only member', async () => {
    hasPermission.mockReturnValue(false);
    get.mockResolvedValue(state('RUNNING'));
    render(view());
    await screen.findByText('Running');
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('invalidates stale controls when progress cannot be read', async () => {
    get
      .mockRejectedValueOnce(new Error('sensitive error'))
      .mockResolvedValue(state('WAITING_USER'));
    render(view());
    fireEvent.click(await screen.findByText('Refresh progress'));
    await screen.findByRole('textbox');
    expect(screen.queryByText('sensitive error')).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
