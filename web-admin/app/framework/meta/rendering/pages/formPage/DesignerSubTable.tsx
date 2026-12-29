import { useEffect, useState } from 'react';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import { fetchResult } from '~/shared/services/http-client';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { useDictCache } from '../hooks/useDictCache';

type Row = Record<string, unknown>;

export default function DesignerSubTable({ block, source, record, recordPid, hasPermission, locale, token }: {
  block: BlockConfig;
  source: Row;
  record: Row;
  recordPid: string;
  hasPermission: (code: string) => boolean;
  locale: string;
  token?: string;
}) {
  const zh = locale.startsWith('zh');
  const children: BlockConfig[] = Array.isArray(block.blocks) ? block.blocks : [];
  const columns = children.filter(col => col.blockType === 'column' && col.field &&
    (!col.props?.permissionCode || hasPermission(col.props.permissionCode)));
  const { model, parentField = 'pid', childField } = source;
  const value = parentField === 'pid' ? recordPid : record[String(parentField)];
  const pageSize = Math.max(1, Math.min(200, Number(source.pageSize) || 50));
  const ready = columns.length > 0 && typeof model === 'string' && !!model &&
    typeof childField === 'string' && !!childField && value != null && value !== '';
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ rows: Row[]; total: number } | null>();
  useEffect(() => {
    if (!ready) return;
    let active = true;
    setResult(undefined);
    void Promise.resolve().then(() => active ? fetchResult<{ records: Row[]; total: number }>(`/api/dynamic/${encodeURIComponent(model)}/list`, {
      method: 'get', token, params: {
        pageNum: page, pageSize,
        filters: JSON.stringify([{ fieldName: childField, operator: 'EQ', value }]),
      },
    }) : undefined).then(response => {
      if (!active || !response) return;
      const rows = response.data?.records;
      setResult(String(response.code) === '0' && Array.isArray(rows)
        ? { rows, total: Number(response.data?.total) || rows.length } : null);
    }).catch(() => { if (active) setResult(null); });
    return () => { active = false; };
  }, [model, childField, value, pageSize, page, token, ready]);
  if (!columns.length) return null;
  if (!ready) return <p>{zh ? '请先设置关联字段并保存主记录' : 'Configure the relation and save the parent record first.'}</p>;
  if (result === null) return <p role="alert">{zh ? '明细加载失败' : 'Unable to load details'}</p>;
  if (!result) return <p role="status">{zh ? '加载中…' : 'Loading…'}</p>;
  return <div className="overflow-auto rounded-card border" data-testid={`designer-subtable-${block.id}`}>
    <DesignerSubTableRows columns={columns} rows={result.rows} locale={locale} token={token} />
    {!result.rows.length && <p className="p-3">{zh ? '暂无明细' : 'No records'}</p>}
    {result.total > pageSize && <div className="flex justify-end gap-3 p-2">
      <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>{zh ? '上一页' : 'Previous'}</button>
      {page}
      <button type="button" disabled={page * pageSize >= result.total} onClick={() => setPage(page + 1)}>{zh ? '下一页' : 'Next'}</button>
    </div>}
  </div>;
}

export function DesignerSubTableRows({ columns, rows, locale, token, previewId }: {
  columns: BlockConfig[];
  rows: Row[];
  locale: string;
  token?: string;
  previewId?: string;
}) {
  const { getDictLabel } = useDictCache({
    dictCodes: columns.flatMap(col => col.props?.dictCode ? [col.props.dictCode] : []), token,
  });
  const format = (col: BlockConfig, raw: unknown) => {
    if (raw == null) return '—';
    if (col.props?.dictCode) return getDictLabel(col.props.dictCode, String(raw)) ?? String(raw);
    if (['number', 'integer', 'decimal'].includes(col.props?.dataType) && Number.isFinite(Number(raw))) {
      return Number(raw).toLocaleString(locale, { maximumFractionDigits: 20 });
    }
    return String(raw);
  };
  const align = (col: BlockConfig) => col.props?.align === 'right' ? 'right' : col.props?.align === 'center' ? 'center' : 'left';
  const width = (col: BlockConfig) => Number(col.layout?.width) || 160;
  return (
    <table data-testid={previewId && `runtime-table-${previewId}`} className="table-fixed text-sm" style={{ width: columns.reduce((sum, col) => sum + width(col), 0) }}>
      <thead className="bg-muted"><tr>{columns.map(col =>
        <th data-testid={previewId && `runtime-column-${col.id}`} key={col.id} className="break-words p-2" style={{ width: width(col), textAlign: align(col) }}>
          {getLocalizedText(col.props?.label, locale) || col.field}
        </th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr className="border-t" key={index}>
        {columns.map(col => <td data-testid={previewId && `runtime-table-cell-${previewId}-${index}-${col.field}`} key={col.id} className="break-words p-2" style={{ textAlign: align(col) }}>
          {format(col, row[col.field!])}
        </td>)}
      </tr>)}</tbody>
    </table>
  );
}
