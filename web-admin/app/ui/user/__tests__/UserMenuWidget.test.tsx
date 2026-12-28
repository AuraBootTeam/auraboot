import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { UserMenuWidget } from '../UserMenuWidget';

const rootLoaderData = vi.hoisted(() => ({ value: {} as Record<string, any> }));

vi.mock('~/root-data', () => ({
  useRootLoaderData: () => rootLoaderData.value,
}));

vi.mock('~/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (k: string, _params?: Record<string, unknown>, fallback?: string) => fallback ?? k,
    locale: 'en-US',
    setLocale: vi.fn(),
  }),
}));

const authedRootData = {
  user: { name: 'Admin User', email: 'admin@auraboot.com', tenantId: 't-1' },
  permissions: { permissionCodes: [] },
  accessPolicy: { deploymentMode: 'multi', actorSwitchEnabled: false },
  branding: { productName: 'AuraBoot', logoUrl: '/logo.png' },
};

describe('UserMenuWidget', () => {
  beforeEach(() => {
    rootLoaderData.value = authedRootData;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, json: () => Promise.resolve({}) }),
    );
  });

  it('pins the avatar to the bottom-start corner outside the header', () => {
    const { container } = render(
      <MemoryRouter>
        <UserMenuWidget />
      </MemoryRouter>,
    );

    const menu = screen.getByTestId('user-menu');
    expect(menu.className).toMatch(/\bfixed\b/);
    expect(menu.className).toMatch(/\bbottom-4\b/);
    expect(menu.className).toMatch(/ltr:left-4/);
    expect(menu.className).toMatch(/rtl:right-4/);
    // Rendered as a viewport-level widget, not inside the header toolbar
    expect(container.querySelector('header')).toBeNull();
    expect(menu.className).toMatch(/print-hide/);
  });

  it('opens the account menu upward with the standard actions', () => {
    render(
      <MemoryRouter>
        <UserMenuWidget />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('user-dropdown')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));

    const dropdown = screen.getByTestId('user-dropdown');
    expect(dropdown.className).toMatch(/\bbottom-full\b/);
    expect(screen.getByTestId('about-link')).toHaveAttribute('href', '/about');
    expect(dropdown.querySelector('a[href="/logout"]')).not.toBeNull();
    expect(screen.getByText('Admin User')).toBeInTheDocument();
    expect(screen.getByText('admin@auraboot.com')).toBeInTheDocument();
    expect(screen.queryByTestId('open-platform-link')).toBeNull();
    expect(screen.queryByTestId('platform-console-link')).toBeNull();
    expect(screen.getByTestId('profile-link')).toHaveAttribute('href', '/personal/profile');
    fireEvent.click(screen.getByTestId('profile-link'));
    expect(screen.queryByTestId('user-dropdown')).toBeNull();
  });

  it('keeps platform navigation out of the account menu for authenticated collaborators', () => {
    rootLoaderData.value = {
      ...authedRootData,
      permissions: { permissionCodes: [] },
    };
    render(
      <MemoryRouter>
        <UserMenuWidget />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));
    expect(screen.queryByTestId('open-platform-link')).toBeNull();
    expect(screen.queryByTestId('platform-console-link')).toBeNull();
  });

  it('renders nothing for anonymous visitors', () => {
    rootLoaderData.value = { accessPolicy: {}, branding: authedRootData.branding };

    const { container } = render(
      <MemoryRouter>
        <UserMenuWidget />
      </MemoryRouter>,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it.each([['1', true], ['t-2', false]])('allows return from the system tenant in single mode (%s)', (tenantId, visible) => {
    rootLoaderData.value = {
      ...authedRootData,
      user: { ...authedRootData.user, tenantId },
      spaces: [{ spaceType: 'business', tenantId: 't-2', tenantName: 'Business' }],
      accessPolicy: { deploymentMode: 'single', actorSwitchEnabled: false },
    };
    render(<MemoryRouter><UserMenuWidget /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));
    expect(Boolean(screen.queryByTestId('tenant-switch-t-2'))).toBe(visible);
  });

  it('uses root spaces and loads identities only when opened', async () => {
    rootLoaderData.value = {
      ...authedRootData,
      spaces: [{ spaceType: 'business', tenantId: 't-2', tenantName: 'Second' }],
      accessPolicy: { deploymentMode: 'multi', actorSwitchEnabled: true },
    };
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        data: [
          {
            partyId: 'p-1',
            partyMembershipId: 'm-1',
            displayName: 'Purchaser',
            lifecycleStatus: 'active',
            membershipStatus: 'active',
          },
        ],
      }),
    );
    render(
      <MemoryRouter>
        <UserMenuWidget />
      </MemoryRouter>,
    );
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));
    expect(screen.getByTestId('tenant-switch-t-2')).toBeInTheDocument();
    expect(await screen.findByTestId('actor-switch-p-1')).toBeEnabled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/actors');
  });

  it('retries missing spaces on open and aborts when closed', async () => {
    rootLoaderData.value = { ...authedRootData, spaces: [] };
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ data: [{ spaceType: 'business', tenantId: 't-3', tenantName: 'Third' }] }),
    );
    render(
      <MemoryRouter>
        <UserMenuWidget />
      </MemoryRouter>,
    );
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));
    expect(await screen.findByTestId('tenant-switch-t-3')).toBeInTheDocument();
    const [path, init] = vi.mocked(fetch).mock.calls[0];
    expect(path).toBe('/api/tenant-selection/my-spaces');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(init?.signal?.aborted).toBe(true);
  });

  it('skips identity lookups in simplified mode', async () => {
    render(
      <MemoryRouter>
        <UserMenuWidget simplified />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('renders a full-width identity row in the sidebar variant', () => {
    render(
      <MemoryRouter>
        <UserMenuWidget variant="sidebar" />
      </MemoryRouter>,
    );

    const menu = screen.getByTestId('user-menu');
    expect(menu.className).toMatch(/w-full/);
    expect(menu.className).not.toMatch(/\bfixed\b/);

    const trigger = screen.getByRole('button', { name: /User avatar/ });
    expect(trigger.className).toMatch(/w-full/);
    // Identity text is part of the row itself, not hidden behind the popover
    expect(trigger).toHaveTextContent('Admin User');
    expect(trigger).not.toHaveTextContent('admin@auraboot.com');
    expect(trigger).toHaveTextContent('AU');
    fireEvent.click(trigger);
    expect(screen.getByTestId('user-dropdown')).toHaveTextContent('admin@auraboot.com');
  });

  it('collapses the sidebar row to the avatar only and widens the popover', () => {
    render(
      <MemoryRouter>
        <UserMenuWidget variant="sidebar" collapsed />
      </MemoryRouter>,
    );

    const trigger = screen.getByRole('button', { name: /User avatar/ });
    expect(trigger.className).toMatch(/justify-center/);
    expect(trigger).not.toHaveTextContent('admin@auraboot.com');

    fireEvent.click(trigger);
    expect(screen.getByTestId('user-dropdown').className).toMatch(/\bw-64\b/);
  });

  it('opens the sidebar-variant menu upward across the full row width', () => {
    render(
      <MemoryRouter>
        <UserMenuWidget variant="sidebar" />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /User avatar/ }));

    const dropdown = screen.getByTestId('user-dropdown');
    expect(dropdown.className).toMatch(/\bbottom-full\b/);
    expect(dropdown.className).toMatch(/w-full/);
    expect(screen.getByTestId('about-link')).toHaveAttribute('href', '/about');
  });
});
