import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  destroySession: vi.fn(),
  fetchBootstrapStatus: vi.fn(),
  fetchAccessPolicy: vi.fn(),
  getI18nData: vi.fn(),
  getSessionFromRequest: vi.fn(),
  getTokenFromRequest: vi.fn(),
  getUserInfo: vi.fn(),
  getUserMenus: vi.fn(),
  ssrCacheGet: vi.fn(),
  ssrCacheSet: vi.fn(),
}));

vi.mock('~/shared/services/session', () => ({
  getSessionFromRequest: mocks.getSessionFromRequest,
  getImpersonationFromRequest: vi.fn(async () => null),
  restoreOperatorSession: vi.fn(),
  maybeRenewSession: vi.fn(async () => ({ renewed: false })),
  getTokenFromRequest: mocks.getTokenFromRequest,
  sessionStorage: {
    destroySession: mocks.destroySession,
  },
}));

vi.mock('~/shared/services/userService', () => ({
  getUserInfo: mocks.getUserInfo,
}));

vi.mock('~/shared/services/form', () => ({
  getI18nData: mocks.getI18nData,
}));

vi.mock('~/shared/services/menu', () => ({
  getUserMenus: mocks.getUserMenus,
  processMenuData: (menus: unknown[]) => menus,
  transformMenuForUI: (menus: unknown[]) => menus,
}));

vi.mock('~/services/bootstrapStatus', () => ({
  fetchBootstrapStatus: mocks.fetchBootstrapStatus,
}));

vi.mock('~/services/accessPolicy', () => ({ fetchAccessPolicy: mocks.fetchAccessPolicy }));

vi.mock('~/utils/ssr-cache', () => ({
  ssrCacheKey: (pathname: string, locale: string) => `${pathname}:${locale}`,
  ssrLoaderCache: {
    get: mocks.ssrCacheGet,
    set: mocks.ssrCacheSet,
  },
}));

vi.mock('~/middleware/auth_filter', () => ({
  sessionMiddleware: vi.fn(),
}));

vi.mock('~/contexts/I18nContext', () => ({
  I18nProvider: ({ children }: { children: unknown }) => children,
  useI18n: () => ({ isRTL: false }),
}));

vi.mock('~/contexts/ThemeContext', () => ({
  ThemeProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/contexts/ToastContext', () => ({
  ToastProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/contexts/TimezoneContext', () => ({
  TimezoneProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/contexts/ConfirmDialogContext', () => ({
  ConfirmDialogProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/contexts/EntitlementContext', () => ({
  EntitlementProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/contexts/DslRegistryContext', () => ({
  DslRegistryProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/plugins/core-aurabot/components-shell/AuraBotProvider', () => ({
  AuraBotProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/providers/QueryProvider', () => ({
  QueryProvider: ({ children }: { children: unknown }) => children,
}));

vi.mock('~/components/BootstrapBanner', () => ({
  BootstrapBanner: () => null,
}));

vi.mock('~/components/BootstrapNotReady', () => ({
  BootstrapNotReady: () => null,
}));

describe('root loader authentication guard', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.fetchBootstrapStatus.mockResolvedValue(null);
    mocks.fetchAccessPolicy.mockResolvedValue({ userRegistrationPolicy: 'closed' });
    mocks.getI18nData.mockResolvedValue({});
    mocks.getSessionFromRequest.mockResolvedValue({ get: vi.fn() });
    mocks.getUserInfo.mockResolvedValue({ user: null, permissions: null, preferences: null });
    mocks.getUserMenus.mockResolvedValue([]);
    mocks.ssrCacheGet.mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('starts independent shell reads before bootstrap finishes', async () => {
    let release!: (value: null) => void;
    const pendingBootstrap = new Promise<null>((resolve) => {
      release = resolve;
    });
    mocks.fetchBootstrapStatus.mockReturnValue(pendingBootstrap);
    mocks.getTokenFromRequest.mockResolvedValue(null);
    const { loader } = await import('~/root');
    const pending = loader({ request: new Request('http://localhost/login') } as any);
    await vi.waitFor(() => expect(mocks.fetchBootstrapStatus).toHaveBeenCalledTimes(1));
    try {
      expect(mocks.fetchAccessPolicy).toHaveBeenCalledTimes(1);
    } finally {
      release(null);
      await pending;
    }
  });

  it('redirects anonymous private routes even when route middleware is bypassed', async () => {
    mocks.getTokenFromRequest.mockResolvedValue(null);

    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/documents'),
    } as any);

    expect(result).toMatchObject({
      url: '/login?redirectTo=%2Fdocuments',
      status: 302,
    });
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
  });

  it.each(['/home', '/p/showcase_all_fields', '/p/showcase_all_fields/'])('reuses empty authorized navigation on %s without a second menu request', async (path) => {
    mocks.getTokenFromRequest.mockResolvedValue('valid-token');
    mocks.getUserInfo.mockResolvedValue({ user: { tenantId: '123' }, menus: [] });
    mocks.getI18nData.mockResolvedValue({});
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [] })));
    const { loader } = await import('~/root');
    const request = new Request('http://localhost' + path);
    const result = await loader({ request } as any);
    expect(result).toMatchObject({ menus: [] });
    expect(mocks.getUserInfo).toHaveBeenCalledWith(request, undefined, true);
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
  });

  it('reuses initial messages, empty spaces and zero pending count without duplicate reads', async () => {
    mocks.getTokenFromRequest.mockResolvedValue('valid-token');
    mocks.getUserInfo.mockResolvedValue({
      user: { tenantId: '123', pid: 'caller' }, menus: [],
      initial: {
        messages: { title: 'Orders' }, spaces: [], pendingCount: 0,
        bootstrapStatus: { initialized: true, inProgress: false, missingParts: [] },
        accessPolicy: { deploymentMode: 'single' },
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [] })));
    const { loader } = await import('~/root');
    const request = new Request('http://localhost/p/orders');
    const result = await loader({ request } as any);
    expect(result).toMatchObject({ pendingCount: 0, spaces: [], i18n: { title: 'Orders' },
      bootstrapStatus: { initialized: true }, accessPolicy: { deploymentMode: 'single' } });
    expect(mocks.fetchBootstrapStatus).not.toHaveBeenCalled();
    expect(mocks.fetchAccessPolicy).not.toHaveBeenCalled();
    expect(mocks.getI18nData).not.toHaveBeenCalled();
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/my-spaces'), expect.anything());
  });

  it('runs authenticated reads while shell metadata is pending', async () => {
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    mocks.fetchBootstrapStatus.mockReturnValue(delayed.then(() => null));
    mocks.getTokenFromRequest.mockResolvedValue('valid-token');
    mocks.getUserInfo.mockResolvedValue({ user: { tenantId: '123' } });
    mocks.getUserMenus.mockResolvedValue([]);
    mocks.getI18nData.mockResolvedValue({});
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [] })));
    const { loader } = await import('~/root');
    const pending = loader({ request: new Request('http://localhost/home') } as any);
    try {
      await vi.waitFor(() => expect(mocks.getUserMenus).toHaveBeenCalledOnce());
    } finally {
      release();
      await pending;
    }
  });

  it('starts menus after authentication while translations and spaces are pending', async () => {
    let authenticate!: () => void;
    let releaseReads!: () => void;
    const identity = new Promise<void>((resolve) => {
      authenticate = resolve;
    });
    const reads = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => reads.then(() => Response.json({ data: [{ id: 'space' }] }))),
    );
    mocks.getTokenFromRequest.mockResolvedValue('valid-token');
    mocks.getUserInfo.mockReturnValue(identity.then(() => ({ user: { tenantId: '123' } })));
    mocks.getI18nData.mockReturnValue(reads.then(() => ({ hello: 'Hello' })));
    mocks.getUserMenus.mockResolvedValue([{ id: 'home' }]);

    const { loader } = await import('~/root');
    const request = new Request('http://localhost/home');
    const pending = loader({ request } as any);
    try {
      await vi.waitFor(() => expect(mocks.getUserInfo).toHaveBeenCalledTimes(1));
      expect(mocks.getUserMenus).not.toHaveBeenCalled();
      authenticate();
      await vi.waitFor(() => expect(mocks.getUserMenus).toHaveBeenCalledWith(request));
    } finally {
      authenticate();
      releaseReads();
      await pending;
    }
    expect(await pending).toMatchObject({
      menus: [{ id: 'home' }],
      spaces: [{ id: 'space' }],
      i18n: { hello: 'Hello' },
    });
    expect(mocks.getUserMenus).toHaveBeenCalledTimes(1);
  });

  it('does not destroy an authenticated session when user resolution is temporarily unavailable', async () => {
    mocks.getTokenFromRequest.mockResolvedValue('still-valid-token');
    // Hermetic: stub every network dependency the loader may touch — an
    // unstubbed one leaves a real fetch in the path (observed as transient
    // 'fetch failed' locally and on CI, 2026-11-14).
    mocks.fetchBootstrapStatus.mockResolvedValue(null);
    mocks.fetchAccessPolicy.mockResolvedValue({ userRegistrationPolicy: 'closed' });
    mocks.getUserInfo.mockRejectedValue(new Error('Network error: fetch failed'));

    const { loader } = await import('~/root');

    await expect(
      loader({ request: new Request('http://localhost/p/inv_fg_pack_rule/edit/record-1') } as any),
    ).rejects.toThrow('Network error: fetch failed');
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
    expect(mocks.destroySession).not.toHaveBeenCalled();
  });

  it('marks dependency timeouts as 503 with a correlated stage without destroying the session', async () => {
    vi.stubEnv('EDITION', 'standard');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValue(
          new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
        ),
    );
    const { loader } = await import('~/root');
    await expect(
      loader({
        request: new Request('http://localhost/xy/display', {
          headers: { 'X-Request-Id': 'timeout-test' },
        }),
      } as any),
    ).rejects.toMatchObject({
      data: { code: 'root_dependency_unavailable', requestId: 'timeout-test', stage: 'branding' },
      init: { status: 503 },
    });
    expect(mocks.destroySession).not.toHaveBeenCalled();
  });

  it('destroys an authenticated session only after an authoritative auth rejection', async () => {
    mocks.getTokenFromRequest.mockResolvedValue('invalid-token');
    mocks.getUserInfo.mockResolvedValue({ user: null, permissions: null, preferences: null });
    mocks.destroySession.mockResolvedValue('__session=; Max-Age=0');

    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/p/inv_fg_pack_rule/edit/record-1'),
    } as any);

    expect(result).toMatchObject({
      url: '/login?redirectTo=%2Fp%2Finv_fg_pack_rule%2Fedit%2Frecord-1',
    });
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
    expect(mocks.destroySession).toHaveBeenCalledTimes(1);
  });

  it('keeps anonymous public routes available without user or menu fetches', async () => {
    mocks.getTokenFromRequest.mockResolvedValue(null);

    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/login'),
    } as any);

    expect(result).toMatchObject({
      user: null,
      menus: [],
      i18n: {},
      locale: 'zh-CN',
      runtimeProfile: 'admin',
      icpCompliance: {
        enabled: false,
        siteDisplayName: 'AuraBoot',
      },
      branding: {
        productName: 'AuraBoot',
        poweredByText: 'Powered by AuraBoot',
      },
      buildIdentity: {
        version: 'development',
        revision: 'local',
      },
    });
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
  });

  it.each([undefined, '   '])('uses Community identity when no explicit edition is supplied (%s)', async (edition) => {
    vi.stubEnv('EDITION', edition);
    mocks.getTokenFromRequest.mockResolvedValue(null);
    const { loader } = await import('~/root');
    const result = await loader({ request: new Request('http://localhost/login') } as any);
    expect(result).toMatchObject({
      edition: 'community',
      branding: { productName: 'AuraBoot', mode: 'community' },
    });
  });

  it('injects ICP settings from the BFF runtime environment', async () => {
    vi.stubEnv('ICP_COMPLIANCE_ENABLED', 'true');
    vi.stubEnv('ICP_SITE_TITLE', 'Runtime title');
    vi.stubEnv('ICP_RECORD_NUMBER', 'Runtime ICP record');
    mocks.getTokenFromRequest.mockResolvedValue(null);

    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/login'),
    } as any);

    expect(result).toMatchObject({
      icpCompliance: {
        enabled: true,
        siteTitle: 'Runtime title',
        recordNumber: 'Runtime ICP record',
        siteDisplayName: 'AuraBoot Runtime title',
      },
    });
  });

  it('loads commercial branding through the BFF-only runtime boundary', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          branding: {
            mode: 'commercial',
            productName: 'Northstar',
            poweredByText: 'Powered by Northstar',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { resolveDeploymentBrandingFromBff } = await import('~/root');
    await expect(
      resolveDeploymentBrandingFromBff({
        EDITION: 'standard',
        BFF_INTERNAL_URL: 'http://bff.internal:4000',
      }),
    ).resolves.toMatchObject({
      mode: 'commercial',
      productName: 'Northstar',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3500/api/runtime/branding',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('fails closed when commercial branding cannot be resolved by the BFF', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));

    const { resolveDeploymentBrandingFromBff } = await import('~/root');
    await expect(
      resolveDeploymentBrandingFromBff({ EDITION: 'standard', BFF_PORT: '4001' }),
    ).rejects.toMatchObject({
      name: 'RootDependencyUnavailableError',
      dependency: 'branding',
      upstreamStatus: 503,
    });
  });

  it('refreshes published branding on a public-route cache hit without mutating the cached locale bundle', async () => {
    vi.stubEnv('EDITION', 'standard');
    mocks.getTokenFromRequest.mockResolvedValue(null);
    const cached = {
      locale: 'en-US',
      branding: { productName: 'Stale release' },
      i18n: { retained: true },
    };
    mocks.ssrCacheGet.mockReturnValue(cached);
    const appearance = {
      version: 1,
      template: 'split',
      defaultLocale: 'zh-CN',
      content: { headline: { mode: 'hidden' } },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        async (url: string) =>
          new Response(
            JSON.stringify(
              String(url).includes('/api/runtime/branding')
                ? {
                    branding: {
                      mode: 'commercial',
                      productName: 'Northstar',
                      authAppearance: appearance,
                    },
                  }
                : { code: '0', data: {} },
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );
    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/login', { headers: { Cookie: 'locale=en-US' } }),
    } as any);
    expect(result).toMatchObject({
      i18n: { retained: true },
      branding: { productName: 'Northstar', authAppearance: appearance },
    });
    expect(cached.branding.productName).toBe('Stale release');
    expect(mocks.getI18nData).not.toHaveBeenCalled();
  });

  it.each(['/login', '/admin-login', '/signup', '/forgot-password', '/reset-password'])(
    'requests published appearance only on authentication page %s',
    async (pathname) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ branding: { mode: 'commercial' } })));
      vi.stubGlobal('fetch', fetchMock);
      const { resolveDeploymentBrandingFromBff } = await import('~/root');
      await resolveDeploymentBrandingFromBff({ EDITION: 'standard' }, 'branding-route', pathname);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3500/api/runtime/branding?include=auth-appearance',
        expect.anything(),
      );
    },
  );

  it.each(['/xy/display', '/xy/display/class-123', '/home', '/login-other'])(
    'does not request login appearance for application route %s',
    async (pathname) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ branding: { mode: 'commercial' } })));
      vi.stubGlobal('fetch', fetchMock);
      const { resolveDeploymentBrandingFromBff } = await import('~/root');
      await resolveDeploymentBrandingFromBff({ EDITION: 'standard' }, 'branding-route', pathname);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3500/api/runtime/branding',
        expect.anything(),
      );
    },
  );

  it('always emits a stable product title when ICP mode is disabled', async () => {
    const { COMMUNITY_BRANDING } = await import('~/config/branding');
    const { meta } = await import('~/root');

    expect(
      meta({
        data: {
          branding: COMMUNITY_BRANDING,
          icpCompliance: { enabled: false },
        } as any,
      }),
    ).toEqual([{ title: 'AuraBoot' }]);
  });

  it('keeps commercial branding in the title when ICP records are enabled', async () => {
    const { COMMUNITY_BRANDING } = await import('~/config/branding');
    const { meta } = await import('~/root');

    expect(
      meta({
        data: {
          branding: { ...COMMUNITY_BRANDING, mode: 'commercial', productName: 'Northstar' },
          icpCompliance: { enabled: true, siteDisplayName: 'AuraBoot Filed Site' },
        } as any,
      }),
    ).toEqual([{ title: 'Northstar' }]);
  });

  it('declares browser identity links from the resolved branding contract', async () => {
    const { COMMUNITY_BRANDING } = await import('~/config/branding');
    const { resolveBrandingDocumentLinks } = await import('~/root');

    expect(resolveBrandingDocumentLinks(COMMUNITY_BRANDING).map(link => link.href)).not.toContain('/favicon.ico');
    expect(resolveBrandingDocumentLinks({ ...COMMUNITY_BRANDING, faviconUrl: '/custom.ico' }))
      .toContainEqual({ rel: 'icon', href: '/custom.ico' });
    expect(resolveBrandingDocumentLinks(COMMUNITY_BRANDING)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rel: 'manifest', href: '/manifest.json' }),
        expect.objectContaining({ rel: 'icon', href: '/favicon-32x32.png' }),
        expect.objectContaining({ rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }),
      ]),
    );
  });

  it('keeps storefront runtime public even when an admin token exists', async () => {
    mocks.getTokenFromRequest.mockResolvedValue('admin-token');

    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/s/demo/products/sample-product'),
    } as any);

    expect(result).toMatchObject({
      user: null,
      menus: [],
      i18n: {},
      locale: 'zh-CN',
      runtimeProfile: 'storefront',
    });
    expect(mocks.getI18nData).toHaveBeenCalledWith('zh-CN', expect.any(Request), false);
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
  });

  it('keeps checkout runtime public and isolated from admin menus', async () => {
    mocks.getTokenFromRequest.mockResolvedValue(null);

    const { loader } = await import('~/root');
    const result = await loader({
      request: new Request('http://localhost/checkout/chk_123/payment'),
    } as any);

    expect(result).toMatchObject({
      user: null,
      menus: [],
      runtimeProfile: 'checkout',
    });
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.getUserMenus).not.toHaveBeenCalled();
  });
});
