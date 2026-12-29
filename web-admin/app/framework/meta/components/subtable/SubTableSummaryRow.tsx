/**
 * SubTableSummaryRow — Fixed footer row showing aggregated values (SUM, AVG, COUNT, MIN, MAX).
 *
 * Updates reactively when row data changes.
 * Styled with bold text and gray background for visual distinction.
 */

import React, { useMemo } from 'react';
import type { ColumnConfig, SummaryConfig } from '~/framework/meta/schemas/types';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';

export interface SubTableSummaryRowProps {
  columns: ColumnConfig[];
  rows: Record<string, any>[];
  summary: SummaryConfig;
  locale?: string;
  t?: (key: string) => string;
  /** Extra columns count (actions, sortable handle, etc.) */
  extraColCount?: number;
}

export interface ComputedSummaryValue {
  field: string;
  value: number;
  label?: string | any;
}

export const SubTableSummaryRow: React.FC<SubTableSummaryRowProps> = ({
  columns,
  rows,
  summary,
  locale = 'zh-CN',
  t = (k: string) => k,
  extraColCount = 0,
}) => {
  const summaryValues = useMemo(() => computeSummary(rows, summary), [rows, summary]);

  if (summaryValues.length === 0 || rows.length === 0) return null;

  return (
    <tfoot className="border-t-2 border-border bg-accent-weak text-text tabular-nums" data-testid="subtable-summary">
      <tr>
        {columns.map((col: ColumnConfig, colIndex: number) => {
          const summaryItem = summaryValues.find((s) => s.field === col.field);
          if (summaryItem) {
            return (
              <td
                key={col.field}
                className={`px-4 py-2.5 text-sm font-semibold whitespace-nowrap tabular-nums text-text ${
                  col.align === 'right'
                    ? 'text-right'
                    : col.align === 'center'
                      ? 'text-center'
                      : 'text-left'
                }`}
              >
                {summaryItem.label && (
                  <span className="mr-1 text-text-2">
                    {getLocalizedText(summaryItem.label, locale, t)}:
                  </span>
                )}
                {formatSummaryNumber(summaryItem.value)}
              </td>
            );
          }
          // First column without a summary value shows the summary label.
          if (colIndex === 0 && !summaryValues.some((s) => s.field === col.field)) {
            return (
              <td key={col.field} className="px-4 py-2.5 text-sm font-semibold text-text-2">
                {t('common.total') !== 'common.total' ? t('common.total') : locale.startsWith('en') ? 'Total' : '合计'}
              </td>
            );
          }
          return <td key={col.field} className="px-4 py-2.5" />;
        })}
        {/* Fill extra columns (actions, drag handle) */}
        {Array.from({ length: extraColCount }).map((_, i) => (
          <td key={`extra-${i}`} className="px-4 py-2.5" />
        ))}
      </tr>
    </tfoot>
  );
};

/**
 * Compute aggregated summary values from rows based on SummaryConfig.
 */
export function computeSummary(
  rows: Record<string, any>[],
  summary?: SummaryConfig,
): ComputedSummaryValue[] {
  if (!summary?.fields || rows.length === 0) return [];

  return summary.fields.map((sf) => {
    const values = rows.map((r) => Number(r[sf.field]) || 0);
    let value = 0;

    switch (sf.aggregation) {
      case 'sum':
        value = values.reduce((a, b) => a + b, 0);
        break;
      case 'avg':
        value = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
        break;
      case 'count':
        value = rows.length;
        break;
      case 'min':
        value = values.length > 0 ? Math.min(...values) : 0;
        break;
      case 'max':
        value = values.length > 0 ? Math.max(...values) : 0;
        break;
    }

    return { field: sf.field, value, label: sf.label };
  });
}

// A quota is consumed by sums only. Another aggregate may precede the sum
// on the same field, and hidden columns must never enter the capacity strip.
export function computeVisibleTotals(
  rows: Record<string, unknown>[],
  summary: SummaryConfig | undefined,
  columns: Pick<ColumnConfig, 'field'>[],
): ComputedSummaryValue[] {
  const visible = new Set(columns.map(column => column.field));
  const fields = summary?.fields?.filter(item => item.aggregation === 'sum' && visible.delete(item.field));
  return fields?.length ? computeSummary(rows, { fields }) : [];
}

function formatSummaryNumber(num: number): string {
  return num.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}
