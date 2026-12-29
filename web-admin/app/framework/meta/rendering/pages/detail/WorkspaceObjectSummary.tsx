import React from 'react';
import { WorkspaceCell, type WorkspaceCellPresentation } from '~/framework/meta/runtime/renderers/WorkspaceCells';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import type { LocalizedText } from '~/framework/meta/schemas/types';

export interface ObjectSummaryItem { field: string; label: string | LocalizedText; presentation: WorkspaceCellPresentation; }
/** Object summary is field-driven; business pages only declare their information order. */
export function WorkspaceObjectSummary({ items, record, locale, timezone, t }: { items: ObjectSummaryItem[]; record: Record<string, any>; locale: string; timezone: string; t: (key: string) => string }) {
  return <div className={`record-summary record-surface border-border bg-panel mb-5 grid grid-cols-1 gap-y-4 border px-2 py-5 tabular-nums sm:grid-cols-2 ${items.length === 5 ? 'xl:grid-cols-5 md:grid-cols-3' : items.length === 3 ? 'md:grid-cols-3' : items.length === 2 ? 'md:grid-cols-2' : items.length === 1 ? 'sm:grid-cols-1' : 'md:grid-cols-4'}`} data-testid="object-summary">
    {items.map((item, index) => <div key={item.field} className={`min-w-0 px-5 ${index ? 'md:border-border md:border-l' : ''}`}>
      <p className="text-text-2 mb-2 text-xs font-medium">{getLocalizedText(item.label, locale, t)}</p>
      <div data-testid={`object-summary-${item.field}`}><WorkspaceCell value={record[item.field]} record={record} column={{ field: item.field, presentation: { ...item.presentation, size: 'summary' }, timezone }} locale={locale} /></div>
    </div>)}
  </div>;
}
