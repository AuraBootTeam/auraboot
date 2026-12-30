import { ArrowUp, ListFilter, ChartNoAxesCombined, Ellipsis, X } from 'lucide-react';
import { useLabel } from './grid/GridSetup';
import './mobileReading.css';

export function ReaderDock({
  filter,
  tools,
  expand,
  unfold,
}: {
  filter: boolean;
  tools: boolean;
  expand: (open: boolean) => void;
  unfold: () => void;
}) {
  const t = useLabel();
  function jump(nav: HTMLElement, selector: string) {
    const root = nav.closest('main');
    requestAnimationFrame(() => {
      const target =
        Array.from(root?.querySelectorAll<HTMLElement>(selector) ?? []).find(
          (el) => el.offsetHeight,
        ) ?? root?.querySelector<HTMLElement>('.reader-head');
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    });
  }
  return (
    <nav className="reader-dock" aria-label={t('阅读导航', 'Reading navigation')}>
      <button onClick={(e) => jump(e.currentTarget, '.reader-head')}>
        <ArrowUp />
        {t('顶部', 'Top')}
      </button>
      {filter && (
        <button
          onClick={(e) => {
            unfold();
            jump(e.currentTarget, '.reader-filters');
          }}
        >
          <ListFilter />
          {t('筛选', 'Filters')}
        </button>
      )}
      <button
        onClick={(e) =>
          jump(
            e.currentTarget,
            '[data-testid="published-analysis"],[data-testid="reader-query"],[data-testid="sealed-preview"],[data-testid="rank-summary"],[data-testid="readable-detail"]',
          )
        }
      >
        <ChartNoAxesCombined />
        {t('结果', 'Results')}
      </button>
      <button
        aria-expanded={tools}
        onClick={(e) => {
          expand(!tools);
          jump(e.currentTarget, '.reader-head');
        }}
      >
        {tools ? <X /> : <Ellipsis />}
        {tools ? t('收起工具', 'Hide tools') : t('更多工具', 'More tools')}
      </button>
    </nav>
  );
}
