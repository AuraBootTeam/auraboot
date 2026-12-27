import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

let mockPreferences: Record<string, unknown> | null = null;
let mockIsAuthenticated = true;
vi.mock('~/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { tenantId: 10 }, preferences: mockPreferences, isAuthenticated: mockIsAuthenticated }),
}));

const tenantGet = vi.fn();
vi.mock('~/shared/services/tenantPreferenceService', () => ({
  tenantPreferenceService: {
    get: (key: string) => tenantGet(key),
    set: vi.fn(),
  },
}));

import { TenantThemeProvider } from '../TenantThemeContext';
import { TimezoneProvider, useTimezone } from '../TimezoneContext';

function Probe() {
  const { timezone, formats } = useTimezone();
  return (
    <div>
      <span data-testid="tz">{timezone}</span>
      <span data-testid="datetime-fmt">{formats.datetime}</span>
    </div>
  );
}

function renderProbe() {
  return render(
    <TimezoneProvider>
      <Probe />
    </TimezoneProvider>,
  );
}

function renderProbeWithSkipTenantPreferences() {
  return render(
    <TimezoneProvider skipTenantPreferences>
      <Probe />
    </TimezoneProvider>,
  );
}

describe('TimezoneContext resolution chain', () => {
  beforeEach(() => {
    mockPreferences = null;
    mockIsAuthenticated = true;
    tenantGet.mockReset();
  });

  it('does not fetch tenant preferences for anonymous public routes', async () => {
    mockIsAuthenticated = false;
    mockPreferences = null;

    renderProbe();

    await waitFor(() => expect(screen.getByTestId('tz').textContent).toBeTruthy());
    expect(tenantGet).not.toHaveBeenCalled();
  });

  it('does not fetch tenant preferences when the root marks a public route as skipped', async () => {
    mockIsAuthenticated = true;
    mockPreferences = null;

    renderProbeWithSkipTenantPreferences();

    await waitFor(() => expect(screen.getByTestId('tz').textContent).toBeTruthy());
    expect(tenantGet).not.toHaveBeenCalled();
  });

  it('falls back to the tenant ui.timezone preference when the user has none', async () => {
    mockPreferences = {}; // logged in, but no personal timezone
    // Use a tenant tz different from any China dev machine's local tz so the
    // test only passes when the tenant preference is actually consumed (a
    // browser-tz fallback would yield a different value).
    tenantGet.mockImplementation((key: string) =>
      Promise.resolve(
        key === 'ui.timezone'
          ? 'America/New_York'
          : key === 'ui.datetime.format'
            ? 'YYYY/MM/DD HH:mm'
            : null,
      ),
    );

    renderProbe();

    await waitFor(() => expect(screen.getByTestId('tz').textContent).toBe('America/New_York'));
    expect(screen.getByTestId('datetime-fmt').textContent).toBe('YYYY/MM/DD HH:mm');
  });

  it('prefers the user personal timezone over the tenant preference', async () => {
    mockPreferences = { timezone: 'America/New_York' };
    tenantGet.mockResolvedValue('Asia/Shanghai');

    renderProbe();

    await waitFor(() => expect(screen.getByTestId('tz').textContent).toBe('America/New_York'));
  });
});

describe('tenant display snapshot', () => {
  beforeEach(() => {
    mockIsAuthenticated = true;
    tenantGet.mockReset().mockResolvedValue(null);
  });

  it('uses the resolved timezone and theme without reloading each key', async () => {
    mockPreferences = { tenantDisplay: { tenantId: '10', theme: { accent: '#123' } }, timezone: 'Asia/Tokyo' };
    const tree = <TenantThemeProvider><TimezoneProvider><Probe /></TimezoneProvider></TenantThemeProvider>;
    const view = render(tree);
    expect(screen.getByTestId('tz')).toHaveTextContent('Asia/Tokyo');
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#123');
    mockPreferences = { tenantDisplay: { tenantId: '10' }, timezone: null };
    view.rerender(<TenantThemeProvider><TimezoneProvider><Probe /></TimezoneProvider></TenantThemeProvider>);
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('');
    expect(screen.getByTestId('tz')).toHaveTextContent(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(tenantGet).not.toHaveBeenCalled();
  });

  it('reloads all keys when a snapshot belongs to a different tenant', async () => {
    mockPreferences = { tenantDisplay: { tenantId: '9', theme: { accent: '#abc' } } };
    render(<TenantThemeProvider><TimezoneProvider><Probe /></TimezoneProvider></TenantThemeProvider>);
    await waitFor(() => expect(tenantGet).toHaveBeenCalledTimes(3));
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('');
  });
});
