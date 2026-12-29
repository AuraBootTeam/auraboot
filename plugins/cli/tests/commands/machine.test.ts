import { describe, expect, it } from 'vitest';
import { envelope, machineArgs } from '../../src/output/machine.js';

describe('command protocol', () => {
  it.each([['--agent-mode'], ['--format', 'json'], ['--format=json'], ['--json']])('handles %s', (...args) => {
    expect(machineArgs([...args, 'plugin', 'build'])).toBe(true);
    expect(machineArgs(['--env', 'local', ...args, 'mcp', 'serve'])).toBe(false);
  });
  it('keeps array data, local fields and error codes', () => {
    expect(envelope('query', 0, '[1,2]', '')).toMatchObject({ data: [1, 2], ok: true });
    expect(envelope('query', 0, '{"ok":false,"errors":[{"code":"X"}]}', ''))
      .toMatchObject({ ok: false, exitCode: 1, errors: [{ code: 'X' }] });
    expect(envelope('show', 5, '', 'Session expired')).toMatchObject({ ok: false, errors: [{ code: 'E-AUTH' }] });
    expect(envelope('show', 3, '', '')).toMatchObject({ ok: false, errors: [{ code: 'E-FORBIDDEN' }] });
  });
});
