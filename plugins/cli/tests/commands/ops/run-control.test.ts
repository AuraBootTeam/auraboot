import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runControlCommand } from '../../../src/commands/ops/runs.js';

const options = { agentMode: true };
const fetchMock = vi.fn();
const response = (value: unknown) => Response.json(value);
function prepare(state = 'WAITING_USER', runPid = 'run1', pauseRequested = false) {
  fetchMock.mockResolvedValueOnce(response({ schemaVersion: 1, agent: { state: 'installed' } }))
    .mockResolvedValueOnce(response({ code: '0', data: { runPid, state, pauseRequested } }));
}

describe('authenticated run controls', () => {
  beforeEach(() => {
    vi.stubEnv('AURA_API_URL', 'http://127.0.0.1:12345');
    vi.stubEnv('AURA_TOKEN', 'fixture-token');
    vi.stubGlobal('fetch', fetchMock.mockReset());
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it('reports a successor on the original progress URL', async () => {
    prepare('COMPLETED', 'run2');
    await runControlCommand('progress', 'run1', options);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/api/agent/run/run1/progress');
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"runPid":"run2"'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each(['pause', 'instruction', 'resume'] as const)('submits %s once with the active session', async action => {
    prepare(action === 'pause' ? 'RUNNING' : 'WAITING_USER');
    fetchMock.mockResolvedValueOnce(response({ code: 0 }));
    await runControlCommand(action, 'run1', options, Readable.from(['补充', '条件\n']));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[2];
    expect(String(url)).toContain('/api/agent/run/run1/' + action);
    expect(init.method.toUpperCase()).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture-token');
    expect(JSON.parse(init.body)).toEqual(action === 'instruction' ? { instruction: '补充条件' } : {});
    expect(console.log).toHaveBeenCalledWith(JSON.stringify({ runPid: 'run1', action, accepted: true }));
  });
  it.each([
    ['pause', 'RUNNING', 'run1', true], ['pause', 'COMPLETED', 'run1', false],
    ['instruction', 'WAITING_USER', 'run2', false], ['resume', 'RUNNING', 'run1', false],
  ] as const)('rejects stale or unavailable %s on %s', async (action, state, pid, paused) => {
    prepare(state, pid, paused);
    await expect(runControlCommand(action, 'run1', options)).rejects.toThrow(/progress/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each(['  ', 'x'.repeat(2001)])('rejects invalid instruction %#', async value => {
    prepare();
    await expect(runControlCommand('instruction', 'run1', options, Readable.from([value]))).rejects.toThrow(/2000/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('rejects an invalid path before discovery', async () => {
    await expect(runControlCommand('pause', '../run', options)).rejects.toThrow(/Invalid/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('stops when agent is not installed', async () => {
    fetchMock.mockResolvedValueOnce(response({ schemaVersion: 1, agent: { state: 'not_installed' } }));
    await expect(runControlCommand('pause', 'run1', options)).rejects.toThrow(/not installed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('does not acknowledge a rejected claim', async () => {
    prepare();
    fetchMock.mockResolvedValueOnce(response({ code: 409, message: 'Already claimed' }));
    await expect(runControlCommand('resume', 'run1', options)).rejects.toThrow(/Already claimed/);
    expect(console.log).not.toHaveBeenCalled();
  });
});
