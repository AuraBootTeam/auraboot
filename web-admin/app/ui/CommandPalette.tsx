import React, { useCallback, useEffect, useState } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import { useHydrated } from '~/hooks/useHydrated';

export { loadRecent, saveRecent, toRecordHit } from './commandPaletteData';

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [Dialog, setDialog] = useState<typeof import('./CommandPaletteDialog').default | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const { t: rawT } = useI18n();
  const isHydrated = useHydrated();
  // t() with fallback (I18nContext returns key if missing, so we detect and use fallback)
  const t = useCallback(
    (key: string, fallback?: string) => {
      const val = rawT(key);
      return val === key && fallback ? fallback : val;
    },
    [rawT],
  );

  // Keyboard shortcut: Cmd+K / Ctrl+K
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    if (!open || Dialog) return;
    let active = true;
    setFailed(false);
    import('./CommandPaletteDialog').then(
      (module) => {
        if (active) setDialog(() => module.default);
      },
      () => {
        if (active) {
          setFailed(true);
          setOpen(false);
        }
      },
    );
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', cancel);
    return () => {
      active = false;
      window.removeEventListener('keydown', cancel);
    };
  }, [open, Dialog]);

  const isMac = isHydrated && typeof navigator !== 'undefined' && /Mac/.test(navigator.userAgent);

  return (
    <>
      {/* Trigger button in header */}
      <button
        type="button"
        aria-busy={open && !Dialog}
        onClick={() => setOpen(true)}
        aria-label={t('search.placeholder', 'Search...')}
        className="border-border bg-subtle text-text-2 hover:bg-hover hidden h-9 w-9 shrink-0 items-center justify-center gap-2 rounded-lg border text-sm transition-colors sm:flex md:w-48 md:justify-start md:px-3 lg:w-64 xl:w-[360px]"
        data-testid="header-search-trigger"
        aria-keyshortcuts="Control+k Meta+k"
        aria-haspopup="dialog"
      >
        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
          />
        </svg>
        <span className="hidden truncate md:inline">{t('search.placeholder', 'Search...')}</span>
        <kbd className="bg-panel border-border text-text-2 ms-auto hidden shrink-0 items-center rounded border px-1.5 py-0.5 text-[11px] leading-4 font-medium md:inline-flex">
          {isMac ? '⌘' : 'Ctrl'}K
        </kbd>
      </button>

      {failed && <span role="alert">{t('common.loadFailed', 'Unable to load search')}</span>}
      {Dialog && <Dialog open={open} setOpen={setOpen} />}
    </>
  );
}
