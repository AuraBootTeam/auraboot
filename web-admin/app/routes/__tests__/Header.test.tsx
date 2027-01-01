import { createPortal } from 'react-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import Header from '../Header';
vi.mock('react-router', async () => vi.importActual<typeof import('react-router')>('react-router'));

const presentation = vi.hoisted(() => ({ workspace: false, configured: false, headerHeight: 56 }));
vi.mock('~/shared/layout/PagePresentationContext', () => ({
  usePagePresentation: () =>
    presentation.workspace ? { mode: 'workspace', section: 'Delivery', title: 'Projects' } : null,
  usePresentationNavigation: () => ({
    sidebarWidth: 216,
    shell: presentation.configured ? { useThemeTokens: true } : null,
    isOverlay: false,
    headerHeight: presentation.headerHeight,
  }),
}));

const rootLoaderData = vi.hoisted(() => ({
  value: {
    user: { username: 'cat', tenantName: 'AcmeCo' },
    menus: [{ id: 'home', path: '/home' }],
    branding: {
      productName: 'AuraBoot',
      logoUrl: '/android-chrome-192x192.png',
    },
  },
}));

vi.mock('~/root-data', () => ({
  useRootLoaderData: () => rootLoaderData.value,
}));
vi.mock('~/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: 'light', setTheme: vi.fn(), isDark: false }),
}));
vi.mock('~/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (k: string, _params?: Record<string, unknown>, fallback?: string) => fallback ?? k,
    locale: 'en-US',
    setLocale: vi.fn(),
  }),
}));
vi.mock('~/hooks/useHydrated', () => ({ useHydrated: () => true }));
vi.mock('~/hooks/useSSE', () => ({ useSSE: () => null }));
vi.mock('~/ui/inbox/InboxBadge', () => ({ usePendingCount: () => 99 }));
vi.mock('~/ui/notification/NotificationHeaderWidget', () => ({
  NotificationHeaderWidget: ({ pendingCount }: { pendingCount: number }) => (
    <button aria-label="notification center">{pendingCount}</button>
  ),
}));
vi.mock('~/ui/CommandPalette', () => ({
  CommandPalette: () => (
    <button
      data-testid="header-search-trigger"
      className="hidden h-[34px] w-9 items-center justify-center gap-2 rounded-md border border-[#e3e8ee] bg-white px-0 text-sm text-gray-500 sm:flex md:w-48 md:justify-start md:px-3 lg:w-64 xl:w-[360px]"
    >
      Search...
    </button>
  ),
}));
const togglePanel = vi.hoisted(() => vi.fn());
vi.mock('~/contexts/ApplicationCapabilitiesContext', () => ({
  useApplicationCapabilities: () => ({ agent: 'installed', loading: false }),
}));
vi.mock('~/plugins/core-aurabot/components-shell/AuraBotProvider', () => ({
  useAuraBot: () => ({ state: { panelState: 'closed' }, togglePanel }),
}));

// Stub fetch to keep useEffect for spaces quiet
beforeEach(() => {
  presentation.workspace = false;
  presentation.configured = false;
  presentation.headerHeight = 56;
  rootLoaderData.value = {
    user: { username: 'cat', tenantName: 'AcmeCo' },
    menus: [{ id: 'home', path: '/home' }],
    branding: {
      productName: 'AuraBoot',
      logoUrl: '/android-chrome-192x192.png',
    },
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: () => Promise.resolve({}) }));
});

describe('Header — polish', () => {
  it('keeps account links readable on anonymous pages before translations load', () => {
    Object.assign(rootLoaderData.value, { user: null, menus: [] });
    render(<MemoryRouter><Header /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'notification center' })).toBeNull();
    expect(screen.queryByTestId('ai-panel-toggle')).toBeNull();
    expect(screen.queryByTestId('header-search-trigger')).toBeNull();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
    expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe('/signup');
  });

  it('combines activity under one entry on mount and account changes', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      Object.assign(rootLoaderData.value.user, { tenantId: 'tenant-a', pid: 'reader-a' });
      const { rerender } = render(
        <MemoryRouter>
          <Header />
        </MemoryRouter>,
      );
      expect(screen.getAllByRole('button', { name: 'notification center' })).toHaveLength(1);
      expect(screen.getByText('99')).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'notification center', exact: true }),
      ).toBeVisible();
      Object.assign(rootLoaderData.value.user, { tenantId: 'tenant-b', pid: 'reader-b' });
      rerender(
        <MemoryRouter>
          <Header />
        </MemoryRouter>,
      );
      expect(screen.getAllByRole('button', { name: 'notification center' })).toHaveLength(1);
      expect(screen.getByText('99')).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'notification center', exact: true }),
      ).toBeVisible();
      expect(errors.mock.calls.filter((args) => String(args[0]).includes('same key'))).toHaveLength(
        0,
      );
    } finally {
      errors.mockRestore();
    }
  });

  it('renders with h-14 height', () => {
    const { container } = render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    const header = container.querySelector('header');
    expect(header).not.toBeNull();
    // h-14 lives on the inner flex row container
    const inner = header!.querySelector('.h-14');
    expect(inner).not.toBeNull();
    expect(header!.innerHTML).not.toMatch(/\bh-16\b/);
  });

  it('closes the tools menu when a portal action opens page configuration', () => {
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    const toggle = screen.getByTestId('header-tools');
    const tools = toggle.closest('details')!;
    fireEvent.click(toggle);
    expect(tools.open).toBe(true);
    const configure = vi.fn();
    render(
      createPortal(
        <button onClick={configure}>
          <span>Configure page</span>
        </button>,
        document.getElementById('page-configuration-actions')!,
      ),
    );
    fireEvent.click(screen.getByText('Configure page'));
    expect(configure).toHaveBeenCalledOnce();
    expect(tools.open).toBe(false);
  });

  it('expands the search trigger progressively across responsive breakpoints', () => {
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    const trigger = screen.getByTestId('header-search-trigger');
    expect(trigger.className).toMatch(/w-9/);
    expect(trigger.className).toMatch(/md:w-48/);
    expect(trigger.className).toMatch(/lg:w-64/);
    expect(trigger.className).toMatch(/xl:w-\[360px\]/);
  });

  it('renders a Dev env chip', () => {
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    const chip = screen.getByTestId('header-env-chip');
    expect(chip.textContent?.trim().length).toBeGreaterThan(0);
    expect(chip.className).toMatch(/hidden/);
    expect(chip.className).toMatch(/xl:inline-flex/);
  });

  it('keeps the compact header controls inside narrow viewports by collapsing brand text', () => {
    const { container } = render(
      <MemoryRouter>
        <Header sidebarOpen={false} setSidebarOpen={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('header-brand-name').className).toMatch(/hidden/);
    expect(screen.getByTestId('header-brand-name').className).toMatch(/xl:inline/);
    expect(container.querySelector('header .h-14')?.className).toMatch(/px-2/);
  });

  it('localizes the mobile sidebar toggle aria contract', () => {
    const { rerender } = render(
      <MemoryRouter>
        <Header sidebarOpen={false} setSidebarOpen={vi.fn()} />
      </MemoryRouter>,
    );

    const toggle = screen.getByTestId('header-sidebar-toggle');
    expect(toggle).toHaveAttribute('aria-controls', 'app-sidebar');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-label', 'Open navigation menu');

    rerender(
      <MemoryRouter>
        <Header sidebarOpen={true} setSidebarOpen={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('header-sidebar-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('header-sidebar-toggle')).toHaveAttribute(
      'aria-label',
      'Close navigation menu',
    );
  });

  it('exposes the About page from the floating account menu on sidebar-less surfaces', () => {
    rootLoaderData.value = {
      user: { username: 'cat', tenantName: 'AcmeCo' },
      menus: [],
      branding: {
        productName: 'AuraBoot',
        logoUrl: '/android-chrome-192x192.png',
      },
    };

    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'User avatar' }));

    const aboutLink = screen.getByTestId('about-link');
    expect(aboutLink).toHaveAttribute('href', '/about');
    expect(aboutLink).toHaveTextContent('About AuraBoot');
  });

  it('leaves the account entry to the sidebar footer when the navigation sidebar is present', () => {
    render(
      <MemoryRouter>
        <Header sidebarOpen={false} setSidebarOpen={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('user-menu')).not.toBeInTheDocument();
  });

  it('hides the sidebar toggle when the user has no available menus', () => {
    rootLoaderData.value = {
      user: { username: 'cat', tenantName: 'AcmeCo' },
      menus: [],
      branding: {
        productName: 'AuraBoot',
        logoUrl: '/android-chrome-192x192.png',
      },
    };

    render(
      <MemoryRouter>
        <Header sidebarOpen={false} setSidebarOpen={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('header-sidebar-toggle')).not.toBeInTheDocument();
  });
});

it('keeps language switching available in workspaces and honors explicit opt-out', () => {
  presentation.workspace = true;
  const { rerender } = render(
    <MemoryRouter>
      <Header />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByTestId('header-tools'));
  fireEvent.click(screen.getByRole('button', { name: 'Language' }));
  expect(screen.getByTestId('lang-dropdown')).toBeVisible();
  rerender(
    <MemoryRouter>
      <Header showLanguageSwitch={false} />
    </MemoryRouter>,
  );
  expect(screen.queryByTestId('lang-toggle')).not.toBeInTheDocument();
});

it('keeps the explicit AI action available in a business workspace', () => {
  presentation.workspace = true;
  render(
    <MemoryRouter>
      <Header />
    </MemoryRouter>,
  );
  expect(screen.getByTestId('workspace-breadcrumb')).toBeInTheDocument();
  const button = screen.getByRole('button', { name: 'AuraBot' });
  expect(button).toBeVisible();
  expect(button).toHaveClass('size-9');
  expect(button).toHaveAttribute('title', 'AuraBot (⌘J)');
  expect(button).not.toHaveTextContent('AuraBot');
  expect(button.querySelector('svg')).toBeInTheDocument();
  fireEvent.click(button);
  expect(togglePanel).toHaveBeenCalledTimes(1);
});

it('renders the configured header with the shared actual-height variable and keeps utility controls', () => {
  presentation.workspace = true;
  presentation.configured = true;
  presentation.headerHeight = 55;
  const { container } = render(
    <MemoryRouter>
      <Header />
    </MemoryRouter>,
  );
  expect(container.querySelector('header')).toHaveStyle({
    height: 'var(--workspace-header-height, 55px)',
  });
  expect(screen.getByTestId('ai-panel-toggle')).toBeInTheDocument();
  expect(screen.getByTestId('header-search-trigger')).toBeInTheDocument();
});

it('keeps one search entry without repeating the dashboard heading', () => {
  render(
    <MemoryRouter initialEntries={['/home']}>
      <Header />
    </MemoryRouter>,
  );
  expect(screen.queryByTestId('header-breadcrumb')).toBeNull();
  expect(screen.getAllByTestId('header-search-trigger')).toHaveLength(1);
});

it('uses the matching nested page label for query-specific navigation', () => {
  Object.assign(rootLoaderData.value, {
    menus: [
      {
        name: 'Delivery',
        submenu: [
          { path: '/items', name: 'All' },
          { path: '/items?mine=1', name: 'My tasks' },
        ],
      },
    ],
  });
  render(
    <MemoryRouter initialEntries={['/items?mine=1']}>
      <Header />
    </MemoryRouter>,
  );
  const trail = screen.getByTestId('header-breadcrumb');
  expect(trail).toHaveTextContent('Delivery');
  expect(trail).toHaveTextContent('My tasks');
  expect(trail).not.toHaveTextContent('All');
});
