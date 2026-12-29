import { useApplicationCapabilities } from '~/contexts/ApplicationCapabilitiesContext';
import React, { useState, useEffect, useRef } from 'react';
import { useSSE } from '~/hooks/useSSE';
import { Link, useLocation } from 'react-router';
import { ChevronRight, Settings2 } from 'lucide-react';
import { matchesNavigationTarget } from './NavigationLink';
import { resolveMenuLabel } from './SidebarSubmenu';
import {
  usePagePresentation,
  usePresentationNavigation,
} from '~/shared/layout/PagePresentationContext';
import {
  Bars3Icon,
  SunIcon,
  MoonIcon,
  ComputerDesktopIcon,
  GlobeAltIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { useRootLoaderData } from '~/root-data';
import { COMMUNITY_BRANDING } from '~/config/branding';
import { useTenantTheme } from '~/contexts/TenantThemeContext';
import { useTheme } from '~/contexts/ThemeContext';
import { useI18n } from '~/contexts/I18nContext';
import { useHydrated } from '~/hooks/useHydrated';
import { usePendingCount } from '~/ui/inbox/InboxBadge';
import { NotificationHeaderWidget } from '~/ui/notification/NotificationHeaderWidget';
import { CommandPalette } from '~/ui/CommandPalette';
import { UserMenuWidget } from '~/ui/user/UserMenuWidget';
import { useAuraBot } from '~/plugins/core-aurabot/components-shell/AuraBotProvider';

type MenuEntry = { name: string; nameKey?: string; path?: string; submenu?: MenuEntry[] };

// Only use navigation labels available to this user. Never show raw route IDs.
function currentTrail(items: MenuEntry[], pathname: string, search: string): MenuEntry[] {
  let best: MenuEntry[] = [];
  for (const item of items) {
    const children = item.submenu && currentTrail(item.submenu, pathname, search);
    const path = item.path;
    if (children?.length) {
      if (children.at(-1)?.path?.includes('?')) return [item, ...children];
      best = [item, ...children];
    } else if (path?.startsWith('/') && matchesNavigationTarget(pathname, search, path)) {
      if (path.includes('?')) return [item];
      if (!best.length) best = [item];
    }
  }
  return best;
}

function ActivityCenter({ streamCount }: { streamCount?: number }) {
  const root = useRootLoaderData();
  const pendingCount = usePendingCount(30000, root?.pendingCount, root?.user);
  return <NotificationHeaderWidget expectInitialFrame streamCount={streamCount} pendingCount={pendingCount} />;
}

interface HeaderProps {
  sidebarOpen?: boolean;
  setSidebarOpen?: (open: boolean) => void;
  // Additional config options
  showSidebar?: boolean;
  showNotifications?: boolean;
  showLanguageSwitch?: boolean;
  simplified?: boolean;
}

export default function Header({
  sidebarOpen,
  setSidebarOpen,
  showSidebar = true,
  showNotifications = true,
  showLanguageSwitch = true,
  simplified = false,
}: HeaderProps) {
  const { agent, loading: agentLoading } = useApplicationCapabilities();
  const presentation = usePagePresentation();
  const { sidebarWidth, shell, isOverlay, headerHeight = 56 } = usePresentationNavigation();
  const themedShell = shell?.useThemeTokens === true;
  const workspace = presentation?.mode === 'workspace';
  const { state: aiState, togglePanel: toggleAI } = useAuraBot();
  const rootData = useRootLoaderData();
  const user = rootData?.user ?? null;
  const notificationScope = `${user?.tenantId ?? ''}:${user?.pid ?? user?.id ?? ''}`;
  const [notificationCount, setNotificationCount] = useState<{
    scope: string;
    count: number;
  } | null>(null);
  useEffect(() => {
    delete (window as any).__auraSSEConnectionId;
    return () => {
      delete (window as any).__auraSSEConnectionId;
    };
  }, [notificationScope]);
  const deploymentBranding = rootData?.branding ?? COMMUNITY_BRANDING;
  // Tenant-level skin (ui.theme) wins over deployment branding when configured.
  const tenantTheme = useTenantTheme();
  const branding = {
    ...deploymentBranding,
    logoUrl: tenantTheme?.logoUrl || deploymentBranding.logoUrl,
    productName: tenantTheme?.brandName || deploymentBranding.productName,
  };
  const hasMenus = (rootData?.menus?.length ?? 0) > 0;
  const { theme, setTheme, isDark } = useTheme();
  const { t, locale, setLocale } = useI18n();
  const { pathname, search } = useLocation();
  const labels = React.useMemo(() => {
    if (simplified) return [];
    const trail = currentTrail(rootData?.menus ?? [], pathname, search)
      .map((item) => resolveMenuLabel(t, item))
      .filter(Boolean);
    if (workspace) {
      const section = presentation.section || (trail.length > 1 ? trail[0] : '');
      return [section, presentation.title || trail.at(-1)].filter(
        (value, index, all) => value && all.indexOf(value) === index,
      );
    }
    if (pathname === '/home' || pathname === '/') return [];
    return trail.slice(-2);
  }, [pathname, search, presentation, workspace, rootData?.menus, simplified, t]);
  const brandRail = showSidebar && hasMenus && !workspace && !simplified;
  const homeSearch = !!user && brandRail && (pathname === '/' || pathname === '/home');
  const compactBrand = brandRail && sidebarWidth === 68;
  const isHydrated = useHydrated();

  const [showThemeDropdown, setShowThemeDropdown] = useState(false);
  const [showLangDropdown, setShowLangDropdown] = useState(false);
  // Hydration marker (same pattern as Login.tsx): the SSR header renders the
  // avatar long before React attaches its click handlers, so E2E must be able
  // to wait for interactivity instead of clicking a dead button.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  const themeDropdownRef = useRef<HTMLDivElement>(null);
  const langDropdownRef = useRef<HTMLDivElement>(null);

  const sidebarToggleLabel = sidebarOpen
    ? t('sidebar.closeMenu', undefined, 'Close navigation menu')
    : t('sidebar.openMenu', undefined, 'Open navigation menu');

  // Env chip — visible only when the build is non-production. Reads the Vite
  // mode at build time so production bundles drop the chip entirely.
  const envMode = import.meta.env.MODE;
  const envChipLabel =
    envMode === 'production'
      ? null
      : envMode === 'staging'
        ? 'Staging'
        : envMode === 'test'
          ? 'Test'
          : 'Dev';
  // Hide the trailing "· {tenantName}" indicator when the tenant name already
  // encodes the env (e.g. "AuraBoot Dev") — otherwise "AuraBoot [Dev] · AuraBoot Dev"
  // double-renders the env signal.
  const tenantDuplicatesChip =
    !!envChipLabel &&
    !!user?.tenantName &&
    user.tenantName.toLowerCase().endsWith(envChipLabel.toLowerCase());

  // Connect to SSE for real-time data sync via useSSE hook
  // (provides exponential backoff, tab visibility pause, and proper cleanup)
  useSSE({
    url: '/api/notifications/stream',
    connectionKey: notificationScope,
    enabled: !!user,
    listeners: [
      {
        event: 'unread-count',
        handler: (data: { count?: number }) => {
          if (Number.isSafeInteger(data.count) && data.count! >= 0)
            setNotificationCount({ scope: notificationScope, count: data.count! });
        },
      },
      {
        event: 'data-sync-connected',
        handler: (data: { connectionId?: number }) => {
          if (data.connectionId) {
            (window as any).__auraSSEConnectionId = data.connectionId;
            window.dispatchEvent(
              new CustomEvent('aura:sse-connected', {
                detail: { connectionId: data.connectionId },
              }),
            );
          }
        },
      },
      {
        event: 'data:changed',
        handler: (detail: Record<string, unknown>) => {
          window.dispatchEvent(new CustomEvent('aura:data-changed', { detail }));
        },
      },
    ],
  });

  const toolsRef = useRef<HTMLDetailsElement>(null);
  const toolRow =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text hover:bg-subtle aria-pressed:bg-subtle aria-pressed:text-accent';
  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(event.target as Node))
        toolsRef.current.open = false;
      if (themeDropdownRef.current && !themeDropdownRef.current.contains(event.target as Node)) {
        setShowThemeDropdown(false);
      }
      if (langDropdownRef.current && !langDropdownRef.current.contains(event.target as Node)) {
        setShowLangDropdown(false);
      }
    };

    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (toolsRef.current?.open) {
          toolsRef.current.open = false;
          toolsRef.current.querySelector('summary')?.focus();
        }
        setShowThemeDropdown(false);
        setShowLangDropdown(false);
      }
    };

    // Portal actions bubble through their React owner, outside the Header tree.
    const tools = toolsRef.current;
    const closeAfterPageAction = (event: MouseEvent) => {
      if (
        tools?.open &&
        event.target instanceof Element &&
        event.target.closest('#page-configuration-actions button')
      ) {
        tools.open = false;
      }
    };
    tools?.addEventListener('click', closeAfterPageAction, true);
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscapeKey);
    return () => {
      tools?.removeEventListener('click', closeAfterPageAction, true);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscapeKey);
    };
  }, []);

  const themeOptions = [
    { value: 'light', label: t('theme.light'), icon: SunIcon },
    { value: 'dark', label: t('theme.dark'), icon: MoonIcon },
    { value: 'auto', label: t('theme.auto'), icon: ComputerDesktopIcon },
  ] as const;

  const languageOptions = [
    { value: 'zh-CN', label: '简体中文', flag: '🇨🇳' },
    { value: 'en-US', label: 'English', flag: '🇺🇸' },
    { value: 'ja-JP', label: '日本語', flag: '🇯🇵' },
    { value: 'ko-KR', label: '한국어', flag: '🇰🇷' },
  ];

  return (
    <>
      <header
        data-app-bar=""
        data-search-center={user && !simplified ? (shell || workspace ? 'inset' : 'full') : undefined}
        className={`print-hide fixed top-0 right-0 left-0 z-50 border-b ${themedShell ? 'border-border bg-panel' : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800'} ${workspace ? 'shadow-none ltr:lg:left-[var(--workspace-sidebar-width)] rtl:lg:right-[var(--workspace-sidebar-width)]' : 'shadow-none'}`}
        style={
          shell
            ? {
                insetInlineStart: sidebarWidth,
                insetInlineEnd: 0,
                height: `var(--workspace-header-height, ${headerHeight}px)`,
              }
            : ({ '--workspace-sidebar-width': `${sidebarWidth}px` } as React.CSSProperties)
        }
        data-print="hide"
        data-hydrated={hydrated ? 'true' : 'false'}
      >
        <div
          className={`flex items-center justify-between gap-3 px-2 sm:px-4 lg:pe-8 ${brandRail ? 'lg:ps-0' : 'lg:ps-8'} ${shell ? '' : 'h-14'} bg-transparent`}
          style={shell ? { height: '100%' } : undefined}
        >
          {/* Left: logo and menu button */}
          <div className="flex min-w-0 items-center">
            {showSidebar && hasMenus && (!shell || isOverlay) && (
              <button
                type="button"
                aria-controls="app-sidebar"
                aria-expanded={Boolean(sidebarOpen)}
                aria-label={sidebarToggleLabel}
                data-testid="header-sidebar-toggle"
                className={`text-text-2 hover:bg-hover focus-visible:ring-accent flex size-10 shrink-0 items-center justify-center rounded-lg focus-visible:ring-2 ${shell ? '' : 'lg:hidden'}`}
                onClick={() => setSidebarOpen?.(!sidebarOpen)}
              >
                <Bars3Icon className="size-5" />
              </button>
            )}

            {!workspace && (
              <Link
                to="/"
                className={`ms-2 flex min-w-0 shrink-0 items-center lg:ms-0 ${brandRail ? 'lg:border-border lg:h-14 lg:w-[var(--workspace-sidebar-width)] lg:border-e lg:px-5' : ''}`}
              >
                <img
                  className="size-7 shrink-0"
                  src={branding.logoUrl}
                  alt={branding.productName}
                />
                <span
                  data-testid="header-brand-name"
                  className={`text-text ms-2 hidden truncate text-lg font-semibold tracking-tight ${compactBrand ? '' : homeSearch ? 'max-sm:inline lg:inline xl:inline' : 'lg:inline xl:inline'}`}
                >
                  {branding.productName}
                </span>
                {envChipLabel && (
                  <span
                    data-testid="header-env-chip"
                    className={`bg-subtle text-text-2 ms-2 hidden shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${compactBrand ? '' : 'xl:inline-flex'}`}
                  >
                    {envChipLabel}
                  </span>
                )}
              </Link>
            )}

            {/* Current tenant name — hidden when env chip already encodes it (avoids "AuraBoot [Dev] · AuraBoot Dev") */}
            {!workspace &&
              !simplified &&
              user?.tenantName &&
              !tenantDuplicatesChip &&
              user.tenantName !== branding.productName && (
                <span className="text-text-2 ms-6 hidden max-w-48 min-w-0 items-center text-sm 2xl:flex">
                  <span className="truncate" data-testid="current-tenant-name">
                    {user.tenantName}
                  </span>
                </span>
              )}
            {labels.length > 0 && (
              <div
                data-testid={workspace ? 'workspace-breadcrumb' : 'header-breadcrumb'}
                className={`flex min-w-0 items-center gap-2 text-sm ${brandRail ? 'ms-3 lg:ms-8' : 'ms-2 lg:ms-0'}`}
              >
                {labels.length > 1 && (
                  <>
                    <span className="text-text-2 hidden max-w-48 truncate md:inline">
                      {labels[0]}
                    </span>
                    <ChevronRight
                      aria-hidden
                      className="text-text-3 hidden size-3.5 shrink-0 md:block rtl:rotate-180"
                    />
                  </>
                )}
                <span aria-current="page" className="text-text truncate font-medium">
                  {labels.at(-1)}
                </span>
              </div>
            )}
          </div>

          {(homeSearch || (user && !simplified)) && <CommandPalette />}

          {/* Right: toolbar */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">


            {/* AuraBot remains explicitly accessible on business workspaces. */}
            {user && !simplified && (
              <button
                onClick={toggleAI}
                disabled={agent !== 'installed' || agentLoading}
                data-testid="ai-panel-toggle"
                aria-label="AuraBot"
                aria-expanded={aiState.panelState === 'expanded'}
                className={`disabled:bg-subtle disabled:text-text-3 hidden size-9 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed sm:flex ${
                  aiState.panelState === 'expanded'
                    ? 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400'
                    : 'bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950 dark:text-blue-300 dark:hover:bg-blue-900'
                }`}
                title={
                  !agentLoading && agent === 'installed'
                    ? 'AuraBot (⌘J)'
                    : t(`application.agent.${agentLoading ? 'loading' : agent}`)
                }
              >
                <SparklesIcon aria-hidden="true" className="size-[17px]" />
              </button>
            )}

            {user && !simplified && (
              <span aria-hidden className="bg-border mx-1 hidden h-5 w-px sm:block" />
            )}
            {/* Notification centre bell (unread badge + SSE live updates) */}
            {user && !simplified && showNotifications && (
              <ActivityCenter
                key={`notifications:${notificationScope}`}
                streamCount={
                  notificationCount?.scope === notificationScope
                    ? notificationCount.count
                    : undefined
                }
              />
            )}

            <details
              ref={toolsRef}
              className="relative"
              onToggle={(e) => {
                if (!e.currentTarget.open) {
                  setShowThemeDropdown(false);
                  setShowLangDropdown(false);
                }
              }}
            >
              <summary
                data-testid="header-tools"
                aria-label={locale?.startsWith('zh') ? '更多设置' : 'More settings'}
                className="text-text-2 hover:bg-hover flex size-9 cursor-pointer list-none items-center justify-center rounded-lg [&::-webkit-details-marker]:hidden"
              >
                <Settings2 size={18} />
              </summary>
              <div className="border-border bg-panel absolute end-0 top-full mt-2 w-52 rounded-xl border p-1.5 shadow-lg">
                {!workspace && !simplified && showLanguageSwitch && (
                  <div ref={langDropdownRef} data-testid="lang-toggle">
                    <button
                      className={toolRow}
                      aria-expanded={showLangDropdown}
                      onClick={() => setShowLangDropdown(!showLangDropdown)}
                    >
                      <GlobeAltIcon className="size-4" />
                      {locale?.startsWith('zh') ? '语言' : 'Language'}
                    </button>
                    {showLangDropdown && (
                      <div data-testid="lang-dropdown">
                        {languageOptions.map((o) => (
                          <button
                            key={o.value}
                            className={toolRow}
                            aria-pressed={locale === o.value}
                            onClick={() => {
                              setLocale(o.value);
                              setShowLangDropdown(false);
                            }}
                          >
                            {o.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                <div ref={themeDropdownRef} data-testid="theme-toggle">
                  <button
                    className={toolRow}
                    aria-expanded={showThemeDropdown}
                    onClick={() => setShowThemeDropdown(!showThemeDropdown)}
                  >
                    {isHydrated && isDark ? (
                      <MoonIcon className="size-4" />
                    ) : (
                      <SunIcon className="size-4" />
                    )}
                    {locale?.startsWith('zh') ? '外观' : 'Appearance'}
                  </button>
                  {showThemeDropdown && (
                    <div data-testid="theme-dropdown">
                      {themeOptions.map((o) => (
                        <button
                          key={o.value}
                          className={toolRow}
                          aria-pressed={theme === o.value}
                          onClick={() => {
                            setTheme(o.value);
                            setShowThemeDropdown(false);
                          }}
                        >
                          <o.icon className="size-4" />
                          {o.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!simplified && (
                  <div
                    id="page-configuration-actions"
                    className="border-border mt-1 border-t pt-1 empty:hidden"
                  />
                )}
              </div>
            </details>
            {/* Account menu lives in UserMenuWidget (bottom-start corner) */}
            {!user && (
              <div className="flex items-center space-x-3">
                <Link
                  to="/login"
                  className="font-medium text-gray-600 transition-colors hover:text-gray-900 dark:text-gray-300 dark:hover:text-white"
                >
                  {t('auth.login', undefined, locale?.startsWith('zh') ? '登录' : 'Sign in')}
                </Link>
                <Link
                  to="/signup"
                  className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition-colors hover:bg-blue-700"
                >
                  {t('auth.register', undefined, locale?.startsWith('zh') ? '注册' : 'Sign up')}
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Account entry (avatar + profile/workspace/logout menu) — docked in
          the sidebar footer when the navigation sidebar is present; the
          floating bottom-start widget is the fallback for sidebar-less
          surfaces (e.g. tenant selection, accounts without menus) */}
      {!(showSidebar && hasMenus) && <UserMenuWidget simplified={simplified} />}
    </>
  );
}
