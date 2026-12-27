import { render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '../I18nContext';

function TranslationProbe({ i18nKey }: { i18nKey: string }) {
  const { t } = useI18n();
  return <span data-testid="translation">{t(i18nKey)}</span>;
}

describe('I18nContext missing-key warnings', () => {
  const originalFetch = globalThis.fetch;
  const originalLocalStorage = window.localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: vi.fn((key: string) => store.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
          store.set(key, value);
        }),
        removeItem: vi.fn((key: string) => {
          store.delete(key);
        }),
        clear: vi.fn(() => {
          store.clear();
        }),
      },
    });
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: originalLocalStorage,
    });
  });

  it('renders immediately and cancels obsolete cache writes', () => {
    const idle = vi.fn().mockReturnValue(42);
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', cancel);
    try {
      const page = (title: string) => (
        <I18nProvider initialData={{ title }} initialLocale="zh-CN">
          <TranslationProbe i18nKey="title" />
        </I18nProvider>
      );
      const view = render(page('first'));
      expect(screen.getByTestId('translation').textContent).toBe('first');
      expect(localStorage.getItem('i18n_cache_v2:public:zh-CN')).toBeNull();
      view.rerender(page('new'));
      expect(cancel).toHaveBeenCalledWith(42);
      idle.mock.calls.at(-1)![0]();
      expect(localStorage.getItem('i18n_cache_v2:public:zh-CN')).toBe(JSON.stringify({ title: 'new' }));
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the localized view label for generated detail actions', () => {
    render(
      <I18nProvider initialData={{ 'common.button.view': '查看' }} initialLocale="zh-CN">
        <TranslationProbe i18nKey="common.button.detail" />
      </I18nProvider>,
    );
    expect(screen.getByTestId('translation')).toHaveTextContent('查看');
  });

  it('publishes the initial default UI locale for subsequent BFF business requests', async () => {
    document.cookie = 'locale=;path=/;max-age=0';
    render(
      <I18nProvider initialData={{ search: { placeholder: '搜索' } }} initialLocale="zh-CN">
        <TranslationProbe i18nKey="search.placeholder" />
      </I18nProvider>,
    );
    expect(screen.getByTestId('translation')).toHaveTextContent('搜索');
    await waitFor(() => expect(document.cookie).toMatch(/(?:^|;\s*)locale=zh-CN(?:;|$)/));
  });

  it('does not warn while client-side i18n recovery is still in progress', async () => {
    globalThis.fetch = vi.fn(
      () =>
        new Promise(() => {
          // Keep recovery pending for this assertion.
        }),
    ) as unknown as typeof fetch;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    render(
      <I18nProvider initialData={{}} initialLocale="zh-CN">
        <TranslationProbe i18nKey="search.placeholder" />
      </I18nProvider>,
    );

    expect(screen.getByTestId('translation')).toHaveTextContent('search.placeholder');
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith('/api/i18n/zh-CN');
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('does not use cached translations during the hydration-sensitive first render', () => {
    window.localStorage.setItem(
      'i18n_cache_zh-CN',
      JSON.stringify({
        search: {
          placeholder: 'Cached Search',
        },
      }),
    );

    const html = renderToString(
      <I18nProvider initialData={{}} initialLocale="zh-CN">
        <TranslationProbe i18nKey="search.placeholder" />
      </I18nProvider>,
    );

    expect(html).toContain('i18n-loading');
    expect(html).toContain('search.placeholder');
    expect(html).not.toContain('Cached Search');
  });

  it('never displays an unverified tenant or legacy bundle during failed recovery', async () => {
    localStorage.setItem('i18n_cache_zh-CN', '{"title":"legacy"}');
    localStorage.setItem('i18n_cache_v2:tenant-A:zh-CN', '{"title":"other"}');
    localStorage.setItem('i18n_cache_v2:tenant-B:zh-CN', '{"title":"stale"}');
    globalThis.fetch = vi.fn().mockResolvedValue({ json: async () => ({ code: 'failed' }) });
    render(<I18nProvider cacheScope="tenant-B" initialData={{}} initialLocale="zh-CN">
      <TranslationProbe i18nKey="title" />
    </I18nProvider>);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.getByTestId('translation').textContent).toBe('title');
  });

  it('warns after recovery finishes and the key is still missing', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      json: async () => ({
        code: '0',
        data: {},
      }),
    }) as unknown as typeof fetch;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    render(
      <I18nProvider initialData={{}} initialLocale="zh-CN">
        <TranslationProbe i18nKey="search.placeholder" />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        '[i18n] Missing translation key: "search.placeholder" (locale: zh-CN)',
      );
    });
  });
});
