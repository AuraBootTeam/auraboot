import type { CSSProperties, ReactNode } from 'react';

// Designer spans describe a 12-column grid. Keep legacy groups stacked and let
// narrow hosts (including drawers) stack even on a wide desktop.
type GridBlock = { id?: string; span?: number; layout?: { span?: number } };

export function renderBlockGroup<T extends GridBlock>(
  blocks: readonly T[],
  render: (block: T, index: number) => ReactNode,
  stackedClass = '',
) {
  const spanOf = (block: GridBlock) => block.span ?? block.layout?.span;
  if (!blocks.some(block => typeof spanOf(block) === 'number')) {
    return stackedClass ? <div className={stackedClass}>{blocks.map(render)}</div> : blocks.map(render);
  }
  return (
    <div className="@container/blocks">
      <div className="grid grid-cols-1 gap-5 @[40rem]/blocks:grid-cols-12">
        {blocks.map((block, index) => {
          const child = render(block, index);
          if (!child) return null;
          const span = Math.max(1, Math.min(12, Math.round(Number(spanOf(block)) || 12)));
          return (
            <div key={block.id || index} data-form-span={span}
              style={{ '--form-span': span } as CSSProperties}
              className="min-w-0 @[40rem]/blocks:[grid-column:span_var(--form-span)]">
              {child}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// A flex row needs the same 12-column proportions as a grid, minus its own gap.
export function formActionWidth(span: unknown, gapRem: number): CSSProperties | undefined {
  if (typeof span !== 'number' || !Number.isFinite(span) || span <= 0) return undefined;
  const ratio = Math.min(12, span) / 12;
  return { width: `calc(${ratio * 100}% - ${(1 - ratio) * gapRem}rem)` };
}

// Explicit edge regions preserve the relative order of siblings in the same region.
export function orderByFormRegion<T extends { region?: string; blockType?: string }>(items: readonly T[]): T[] {
  const rank = (item: T) => {
    // Published reports sit outside the form. Keep them at the outer edge.
    if (item.blockType === 'report-embed') return item.region === 'header' ? -2 : 2;
    if (item.region === 'header' || item.region === 'toolbar') return -1;
    return item.region === 'footer' ? 1 : 0;
  };
  return [...items].sort((left, right) => rank(left) - rank(right));
}
