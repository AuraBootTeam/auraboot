import React from 'react';
import Decimal from 'decimal.js';
import { Plus, X } from 'lucide-react';
import './repeaterAmounts.css';

export type AmountRow = Record<string, unknown>;
export interface AmountColumn {
  key: string;
  label: string;
  numeric: boolean;
  readOnly?: boolean;
}
export interface AmountMapping {
  quantity: string;
  price: string;
}

// Only bind to distinct, explicit numeric children. Never read arbitrary keys
// from records supplied by the data source.
export function amountMapping(value: unknown, fields: AmountColumn[]): AmountMapping | null {
  if (!value || typeof value !== 'object') return null;
  if (
    !fields.length ||
    fields.some((f) => !f.key) ||
    new Set(fields.map((f) => f.key)).size !== fields.length
  )
    return null;
  const { quantity, price } = value as Partial<AmountMapping>;
  const keys = new Set(fields.filter((f) => f.numeric).map((f) => f.key));
  return quantity && price && quantity !== price && keys.has(quantity) && keys.has(price)
    ? { quantity, price }
    : null;
}

export function lineTotal(row: AmountRow, mapping: AmountMapping) {
  const numbers = [row[mapping.quantity], row[mapping.price]].map((value) => {
    if (typeof value === 'number' && Number.isFinite(value)) return new Decimal(value);
    if (typeof value === 'string' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim()))
      return new Decimal(value.trim());
    return null;
  });
  return numbers[0] && numbers[1]
    ? numbers[0].times(numbers[1]).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : null;
}

export function RepeaterAmounts({
  id,
  title,
  locale,
  rows,
  columns,
  mapping,
  onChange,
  errorFor,
}: {
  id: string;
  title: string;
  locale: string;
  rows: AmountRow[];
  columns: AmountColumn[];
  mapping: AmountMapping;
  onChange?: (rows: AmountRow[]) => void;
  errorFor?: (row: number, column: number) => string | undefined;
}) {
  const zh = locale.startsWith('zh');
  const amounts = rows.map((row) => lineTotal(row, mapping));
  const total = amounts.reduce<Decimal>((sum, value) => sum.plus(value ?? 0), new Decimal(0));
  const display = (n: Decimal) => n.toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',');
  const label = zh ? '金额' : 'Amount';
  const template = {
    gridTemplateColumns:
      columns.map((c) => (c.numeric ? 'minmax(75px,1fr)' : 'minmax(112px,2fr)')).join(' ') +
      ' minmax(92px,1fr)' +
      (onChange ? ' 26px' : ''),
  };
  return (
    <section className="amount-lines" data-testid={'runtime-repeater-' + id}>
      {title && <h3>{title}</h3>}
      <div className="amount-scroll">
        <div className="amount-head" style={template}>
          {columns.map((c) => (
            <span key={c.key}>{c.label}</span>
          ))}
          <span>{label}</span>
        </div>
        {rows.map((row, index) => (
          <div
            className="amount-line"
            key={index}
            style={template}
            data-testid={`repeater-row-${id}-${index}`}
          >
            {columns.map((c, j) => {
              const error = errorFor?.(index, j);
              const value = row[c.key];
              const text =
                typeof value === 'string' || typeof value === 'number' ? String(value) : '';
              return (
                <label key={c.key}>
                  <span>{c.label}</span>
                  {onChange && !c.readOnly ? (
                    <input
                      aria-label={c.label + ' ' + (index + 1)}
                      type={c.numeric ? 'number' : 'text'}
                      step={c.numeric ? 'any' : undefined}
                      value={text}
                      aria-invalid={!!error}
                      data-testid={`amount-cell-${id}-${index}-${c.key}`}
                      onChange={(e) => {
                        const raw = e.currentTarget.value;
                        const next = c.numeric && raw !== '' ? Number(raw) : raw;
                        onChange(
                          rows.map((item, i) => (index === i ? { ...item, [c.key]: next } : item)),
                        );
                      }}
                    />
                  ) : (
                    <b>{text || '—'}</b>
                  )}
                  {error && <small role="alert">{error}</small>}
                </label>
              );
            })}
            <div className="amount-value">
              <span>{label}</span>
              {amounts[index] ? display(amounts[index]) : '—'}
            </div>
            {onChange && (
              <button
                type="button"
                aria-label={(zh ? '删除行' : 'Remove row') + ' ' + (index + 1)}
                data-testid={`runtime-repeater-remove-${id}-${index}`}
                onClick={() => onChange(rows.filter((_, i) => index !== i))}
              >
                <X size={15} />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="amount-summary">
        {onChange && (
          <button
            type="button"
            data-testid={'runtime-repeater-add-' + id}
            onClick={() => onChange([...rows, {}])}
          >
            <Plus size={15} />
            {zh ? '添加明细' : 'Add row'}
          </button>
        )}
        <span>{zh ? '合计金额' : 'Total'}</span>
        <output data-testid={'amount-total-' + id}>
          {amounts.includes(null) ? '—' : display(total)}
        </output>
      </div>
    </section>
  );
}
