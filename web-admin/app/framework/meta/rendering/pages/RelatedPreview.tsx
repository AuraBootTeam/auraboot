import { loadRelatedPages, measureUnit, recordTotals } from './recordTotals';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { fetchResult } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';

interface Field {
  code: string;
  visible?: boolean;
  dataType: string;
  refTarget?: { targetEntity?: string; targetModel?: string; valueField?: string };
  uiSchema?: { label?: string; hidden?: boolean; sensitive?: boolean };
  feature?: { sensitive?: boolean };
  extension?: { sensitive?: boolean; masked?: boolean };
  displayName?: string;
}
type Row = Record<string, unknown>;
const safeKey = /^[a-zA-Z][\w-]*$/;
const opaque = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

export function uniqueParent(fields: Field[], model: string) {
  const refs = fields.filter(
    (f) => (f.refTarget?.targetEntity ?? f.refTarget?.targetModel) === model,
  );
  const field = refs[0];
  return refs.length === 1 &&
    field.visible === true &&
    field.dataType === 'reference' &&
    !field.uiSchema?.hidden &&
    safeKey.test(field.code) &&
    (!field.refTarget?.valueField || field.refTarget.valueField === 'pid')
    ? field.code
    : undefined;
}

export function previewCells(fields: Field[], parent: string, row: Row, locale: string) {
  return fields
    .flatMap((f) => {
      const label = f.uiSchema?.label || f.displayName;
      if (
        f.code === parent ||
        !safeKey.test(f.code) ||
        f.visible !== true ||
        !label ||
        typeof label !== 'string' ||
        label === f.code ||
        f.uiSchema?.hidden ||
        f.uiSchema?.sensitive ||
        f.feature?.sensitive ||
        f.extension?.masked ||
        f.extension?.sensitive ||
        !['string', 'text', 'integer', 'decimal', 'date', 'reference'].includes(f.dataType)
      )
        return [];
      const value = row[f.refTarget ? f.code + '_display' : f.code];
      if (typeof value !== 'number' && typeof value !== 'string') return [];
      if (value === '' || opaque.test(String(value))) return [];
      const text =
        typeof value === 'number'
          ? value.toLocaleString(locale, { maximumFractionDigits: 15 })
          : value;
      return [{ label, text, code: f.code }];
    })
    .slice(0, 5);
}

type Props = { model: string; pid: string; locale: string; token?: string };
type Group = {
  code: string;
  entries: { id: string; cells: ReturnType<typeof previewCells> }[];
  more: boolean;
  totals: ReturnType<typeof recordTotals>;
};

async function previews({ model, pid, locale, token }: Props, signal: AbortSignal) {
  async function read<T>(path: string) {
    const response = await fetchResult<T>('/api/' + path, { method: 'get', token, signal });
    if (!ResultHelper.isSuccess(response) || !response.data)
      throw new Error('Related records unavailable');
    return response.data;
  }
  const counts = await read<Record<string, number>>(
    'records/' + encodeURIComponent(model) + '/' + encodeURIComponent(pid) + '/related-counts',
  );
  const codes = Object.keys(counts)
    .filter((c) => safeKey.test(c) && counts[c] > 0)
    .sort()
    .slice(0, 4);
  const groups = await Promise.all(
    codes.map(async (code) => {
      const root = 'dynamic/' + code + '/';
      const fields = await read<Field[]>(root + 'field-meta');
      const fieldName = uniqueParent(fields, model);
      if (!fieldName) return null;
      const filters = JSON.stringify([{ fieldName, operator: 'EQ', value: pid }]);
      const measures = fields
        .filter(
          (f) =>
            f.visible === true &&
            !f.uiSchema?.hidden &&
            !f.feature?.sensitive &&
            !f.extension?.masked &&
            !f.extension?.sensitive &&
            !f.uiSchema?.sensitive &&
            !f.refTarget &&
            safeKey.test(f.code),
        )
        .map((f) => ({
          fieldCode: f.code,
          fieldType: f.dataType,
          label: f.uiSchema?.label || f.displayName || '',
        }))
        .filter((f) => typeof f.label === 'string' && measureUnit(f));
      const size = measures.length ? 50 : 3;
      const { first: page, rows } = await loadRelatedPages(
        (n) =>
          read(
            root +
              (measures.length ? 'list?countMode=exact&pageSize=' : 'list?pageSize=') +
              size +
              '&pageNum=' +
              n +
              '&filters=' +
              encodeURIComponent(filters),
          ),
        fieldName,
        pid,
        !!measures.length,
      );
      const totals = recordTotals(measures, rows ?? [], locale);
      const entries = page.records.slice(0, 3).flatMap((row) => {
        if (row[fieldName] !== pid || typeof row.pid !== 'string' || !opaque.test(row.pid))
          return [];
        const cells = previewCells(fields, fieldName, row, locale);
        return cells.length ? [{ id: row.pid, cells }] : [];
      });
      return entries.length
        ? { code, entries, totals, more: page.hasNext || page.records.length > 3 }
        : null;
    }),
  );
  return groups.filter((item): item is Group => item !== null);
}

export function RelatedPreview(props: Props) {
  const { model, pid, locale, token } = props;
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Group[] | 'error'>();
  const zh = locale.startsWith('zh');
  useEffect(() => {
    const ctrl = new AbortController();
    setResult(undefined);
    previews({ model, pid, locale, token }, ctrl.signal).then(
      (groups) => {
        if (!ctrl.signal.aborted) setResult(groups);
      },
      () => {
        if (!ctrl.signal.aborted) setResult('error');
      },
    );
    return () => ctrl.abort();
  }, [model, pid, locale, token, attempt]);
  if (result === 'error')
    return (
      <button type="button" className="text-accent text-sm" onClick={() => retry((n) => n + 1)}>
        {zh ? '关联记录加载失败，重试' : 'Retry loading related records'}
      </button>
    );
  if (result === undefined)
    return (
      <div role="status" className="text-text-2 p-3 text-sm">
        {zh ? '正在读取关联记录…' : 'Loading related records…'}
      </div>
    );
  if (!result.length) return null;
  return (
    <section
      data-testid="related-preview"
      className="record-surface bg-panel border-border border p-5 print:hidden"
    >
      <h3 className="record-heading">{zh ? '关联记录' : 'Related records'}</h3>
      {result.some((g) => g.totals.length > 0) && (
        <div className="related-totals" data-testid="related-totals">
          {result.flatMap((g) =>
            g.totals.map((m) => (
              <div key={g.code + '.' + m.key}>
                <span>
                  {m.label} · {zh ? '合计' : 'Total'}
                </span>
                <strong>{m.text}</strong>
              </div>
            )),
          )}
        </div>
      )}
      {result.map((group) => (
        <div key={group.code}>
          {group.entries.map((entry) => (
            <Link
              key={entry.id}
              to={'/p/' + group.code + '/view/' + entry.id}
              className="related-row hover:bg-hover border-border flex flex-wrap gap-x-6 gap-y-2 border-b py-3 text-sm"
            >
              {entry.cells.map((cell) => (
                <span key={cell.code} className="first:text-accent min-w-0">
                  <span className="text-text-2 mb-1 block text-xs">{cell.label}</span>
                  <span className="line-clamp-2 break-words">{cell.text}</span>
                </span>
              ))}
            </Link>
          ))}
          {group.more && <small>{zh ? '仅显示前三条' : 'First three records shown'}</small>}
        </div>
      ))}
    </section>
  );
}
