import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EntitlementProvider, useEntitlement } from '../EntitlementContext';

const auth = vi.hoisted(() => ({ user: { id: 'u', tenantId: 'a' }, isAuthenticated: true }));
vi.mock('../AuthContext', () => ({ useAuth: () => auth }));

function Probe() {
  const state = useEntitlement();
  return <button onClick={state.refresh}>{state.ready ? 'ready' : 'loading'}</button>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  auth.user.tenantId = 'a';
});

it('skips only the initial no-op entitlement fetch and refreshes on demand and tenant change', async () => {
  const fetcher = vi.fn(async () => Response.json({ data: { enabled: false, entitlements: [] } }));
  vi.stubGlobal('fetch', fetcher);
  const tree = () => <EntitlementProvider initiallyDisabled><Probe /></EntitlementProvider>;
  const page = render(tree());
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('ready'));
  await screen.findByText('ready');
  expect(fetcher).toHaveBeenCalledTimes(1);
  auth.user.tenantId = 'b';
  page.rerender(tree());
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  await screen.findByText('ready');
});

it('keeps discovery for older servers and providers without a disabled marker', async () => {
  const fetcher = vi.fn(async () => Response.json({ data: { enabled: true, entitlements: [] } }));
  vi.stubGlobal('fetch', fetcher);
  render(<EntitlementProvider><Probe /></EntitlementProvider>);
  await screen.findByText('ready');
  expect(fetcher).toHaveBeenCalledWith('/api/entitlements');
});
