// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('react-router');

async function storage(primary?: string, secondary?: string) {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('SESSION_SECRET', primary);
  vi.stubEnv('SESSION_SECRET_SECONDARY', secondary);
  vi.stubEnv('SESSION_COOKIE_SECURE', 'true');
  vi.stubEnv('PUBLIC_URL', 'https://trial.invalid');
  return (await import('~/shared/services/session')).sessionStorage;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Web cookie deployment overlap', () => {
  it('reads both generations during rollout, signs with the primary and retires the old key', async () => {
    const first = randomUUID();
    const next = randomUUID();
    const original = await storage(first);
    const prepared = await storage(first, next);
    const promoted = await storage(next, first);
    const retired = await storage(next);

    // Non-authenticated, ephemeral state only. Exercise React Router serialization.
    const state = await original.getSession();
    state.set('locale', 'zh-CN');
    const oldHeader = await original.commitSession(state);
    const oldCookie = oldHeader.split(';')[0];
    const before = await prepared.getSession(oldCookie);
    expect(before.get('locale')).toBe('zh-CN');
    const bridge = (await prepared.commitSession(before)).split(';')[0];
    expect((await original.getSession(bridge)).get('locale')).toBe('zh-CN');
    const current = await promoted.getSession(bridge);
    expect(current.get('locale')).toBe('zh-CN');
    current.set('locale', 'en-US');
    const updated = (await promoted.commitSession(current)).split(';')[0];
    expect((await prepared.getSession(updated)).get('locale')).toBe('en-US');
    expect((await retired.getSession(updated)).get('locale')).toBe('en-US');
    expect((await original.getSession(updated)).has('locale')).toBe(false);
    expect((await retired.getSession(oldCookie)).has('locale')).toBe(false);
  });

  it('requires an explicit primary during overlap even outside production', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SESSION_SECRET', undefined);
    vi.stubEnv('SESSION_SECRET_SECONDARY', randomUUID());
    await expect(import('~/shared/services/session')).rejects.toThrow(/SESSION_SECRET must/);
  });

  it('rejects missing, blank and duplicate keys before startup', async () => {
    const key = randomUUID();
    await expect(storage()).rejects.toThrow(/SESSION_SECRET must/);
    await expect(storage('  ')).rejects.toThrow(/SESSION_SECRET must/);
    await expect(storage(key, '')).rejects.toThrow(/SESSION_SECRET_SECONDARY must/);
    await expect(storage(key, key)).rejects.toThrow(/SESSION_SECRET_SECONDARY must/);
  });
});
