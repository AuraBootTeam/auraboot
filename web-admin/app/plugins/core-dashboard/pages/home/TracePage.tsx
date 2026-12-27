import { useEffect, useRef, useState } from 'react';
import {
  Sheet,
  type Plan,
} from '~/plugins/core-designer/components/report-designer/contract/grid/PaperPanel';
import {
  buttonClass,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';

export function TracePage({ run, position }: { run: string; position: string }) {
  const t = useLabel();
  const [open, toggle] = useState(false);
  const [paper, show] = useState<Plan | null>();
  const root = useRef<HTMLDivElement>(null);
  const [number, line, group, series] = position.split('/').map(Number);
  const page = paper?.pages.find((p) => p.number === number);
  const chart = series !== undefined ? page?.lines[line] : undefined;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    request<Plan>('/api/report-runs/' + encodeURIComponent(run) + '/pages/' + number, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((plan) => {
        if (!controller.signal.aborted)
          show(plan.pages.some((p) => p.number === number) ? plan : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) show(null);
      });
    return () => controller.abort();
  }, [run, number, open]);
  useEffect(() => {
    if (!page || !root.current) return;
    const selected = Array.from(
      root.current.querySelectorAll<HTMLElement>(chart ? '[data-lineage]' : '[data-instance]'),
    ).find((node) =>
      chart ? node.dataset.lineage === chart.component : node.dataset.instance === position,
    );
    if (!selected) {
      show(null);
      return;
    }
    selected.style.outline = '3px solid #2563eb';
    selected.style.outlineOffset = '-3px';
    selected.dataset.reviewTarget = 'true';
    const viewport = root.current;
    const sheet = viewport.querySelector<HTMLElement>('[data-testid="paper-sheet"]');
    const fit = () => {
      if (sheet)
        sheet.style.zoom = String(
          Math.max(0.65, Math.min(1, (viewport.clientWidth - 10) / sheet.offsetWidth)),
        );
      const box = selected.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      viewport.scrollTop += box.top - bounds.top - viewport.clientHeight / 3;
      viewport.scrollLeft += box.right - bounds.right + 6;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [page, chart, position]);
  return (
    <div className="space-y-2">
      <button
        className={buttonClass}
        type="button"
        aria-expanded={open}
        onClick={() => {
          show(undefined);
          toggle(!open);
        }}
      >
        {open ? t('收起原页', 'Hide original page') : t('回看原封存页', 'View original page')}
      </button>
      {open &&
        (paper && page ? (
          <div data-testid="trace-page">
            <p>
              {t('原封存页', 'Sealed page')} {number} ·{' '}
              {chart
                ? chart.categories?.[group] + ' · ' + chart.plot?.series[series].label
                : t('行', 'Row') + ' ' + (line + 1)}
            </p>
            <div ref={root} className="max-h-80 overflow-auto rounded border bg-slate-100 p-1">
              <Sheet plan={paper} page={page} />
            </div>
          </div>
        ) : paper === null ? (
          <p role="alert">
            {t(
              '原页不可用，请刷新跟进核对访问权限。',
              'Original page unavailable. Refresh to verify access.',
            )}
          </p>
        ) : (
          <p role="status">{t('正在核查封存页…', 'Checking sealed page…')}</p>
        ))}
    </div>
  );
}
