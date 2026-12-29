import { useState, useEffect, useCallback } from 'react';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import {
  buttonClass,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';

export type Navigation = { query: string; filter: string; trail: string[] };
const empty = (): Navigation => ({ query: '', filter: 'all', trail: [''] });
type Page<T> = { items: T[]; next?: string; assigned?: boolean };

// Remember navigation only. A restored page has to pass the current permission check.
export function useCatalogPage<T>(url: string, size: number, remember?: { current?: Navigation }) {
  const [nav, move] = useState<Navigation>(() => remember?.current ?? empty());
  const [data, set] = useState<Page<T>>(),
    [failed, fail] = useState(false),
    [changed, notice] = useState(false);
  const [nonce, bump] = useState(0);
  const refresh = useCallback(() => {
    set(undefined);
    fail(false);
    bump((v) => v + 1);
  }, []);
  const go = (to: Navigation) => {
    set(undefined);
    notice(false);
    fail(false);
    move(to);
  };
  useEffect(() => {
    if (remember) remember.current = nav;
    const params = new URLSearchParams({
      query: nav.query.trim(),
      cursor: nav.trail.at(-1)!,
      size: String(size),
    });
    if (nav.filter !== 'all') params.set('filter', nav.filter);
    let active: AbortController | undefined;
    let loading = false;
    const read = (quiet = false) => {
      if (quiet && loading) return;
      active?.abort();
      if (document.hidden || !navigator.onLine) {
        set(undefined);
        fail(!navigator.onLine);
        return;
      }
      active = new AbortController();
      const { signal } = active;
      loading = true;
      request<Page<T>>(url + '?' + params, { signal })
        .then((page) => {
          if (signal.aborted) return;
          if (
            !Array.isArray(page.items) ||
            page.items.length > size ||
            (page.next && nav.trail.includes(page.next))
          )
            throw Error('INVALID_CATALOG_PAGE');
          if (!page.items.length && nav.trail.length > 1) {
            set(undefined);
            notice(true);
            move({ ...nav, trail: [''] });
            return;
          }
          set(page);
          fail(false);
        })
        .catch((e) => {
          if (signal.aborted) return;
          set(undefined);
          if (e.status === 409 && nav.trail.length > 1) {
            notice(true);
            move({ ...nav, trail: [''] });
          } else fail(true);
        })
        .finally(() => {
          if (!signal.aborted) loading = false;
        });
    };
    const resume = () => read();
    const initial = window.setTimeout(resume, nav.query ? 180 : 0);
    const timer = window.setInterval(() => read(true), 5000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('offline', resume);
    window.addEventListener('online', resume);
    return () => {
      active?.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('offline', resume);
      window.removeEventListener('online', resume);
    };
  }, [url, nav, size, nonce, remember]);
  return {
    nav,
    data,
    failed,
    refresh,
    reset: () => go(empty()),
    search: (query: string) => go({ ...nav, query, trail: [''] }),
    filter: (filter: string) => go({ ...nav, filter, trail: [''] }),
    pager: {
      changed,
      page: nav.trail.length,
      previous:
        nav.trail.length > 1 ? () => go({ ...nav, trail: nav.trail.slice(0, -1) }) : undefined,
      next: data?.next ? () => go({ ...nav, trail: [...nav.trail, data.next!] }) : undefined,
    },
  };
}

export function CatalogPager({
  changed,
  page,
  previous,
  next,
}: {
  changed: boolean;
  page: number;
  previous?: () => void;
  next?: () => void;
}) {
  const t = useLabel();
  return (
    <>
      {changed && (
        <p role="status" className="text-sm text-amber-800">
          {t('目录已变化，已重新加载第一页。', 'Catalog changed. Reloaded the first page.')}
        </p>
      )}
      {(previous || next) && (
        <nav
          className="flex items-center gap-3 text-sm"
          aria-label={t('目录分页', 'Catalog pages')}
        >
          <button type="button" className={buttonClass} disabled={!previous} onClick={previous}>
            {t('上一页', 'Previous')}
          </button>
          <span>{t('第 ' + page + ' 页', 'Page ' + page)}</span>
          <button type="button" className={buttonClass} disabled={!next} onClick={next}>
            {t('下一页', 'Next')}
          </button>
        </nav>
      )}
    </>
  );
}
