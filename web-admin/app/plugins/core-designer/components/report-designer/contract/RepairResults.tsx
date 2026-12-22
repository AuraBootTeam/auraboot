import { Coordinates } from './grid/coordinates';
import { formulaRepair } from './diagnostics';
import { useMemo, useEffect, useState, useRef } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, useLabel } from './grid/GridSetup';
import type { Measure, ReportDocument } from './report';
import type { Finding } from './quality';

type Aggregate = Extract<Measure, { kind: 'aggregate' }>;
type Row = {
  kind: string;
  label: string;
  row: number;
  column: number;
  before?: string;
  after?: string;
  delta?: string;
  inputs?: string[];
};
export type Comparison = { proof: string; checked: number; rows: Row[] };
export type Context = { pid?: string; revision?: number; params?: string };

export function DynamicRepair({
  doc,
  disabled,
  start,
}: {
  doc: ReportDocument;
  disabled: boolean;
  start: (items: Finding[]) => void;
}) {
  const t = useLabel();
  const [selected, choose] = useState('');
  const options = useMemo(() => {
    if (doc.layout.kind !== 'cellGrid' || doc.policy.divisionByZero !== 'error') return [];
    const idx = new Coordinates(doc.layout);
    return [...idx.sheets.values()].flatMap((sheet) =>
      sheet.grid.cells.flatMap(({ id, content }) => {
        if (content.kind !== 'formula') return [];
        const expr = content.expr;
        if (
          expr.kind !== 'binary' ||
          expr.op !== 'div' ||
          expr.right.kind !== 'cell' ||
          expr.right.spill ||
          !idx.owners.has(expr.right.cell)
        )
          return [];
        const source = idx.byId(expr.right.cell).content;
        if (source.kind === 'number' || source.kind === 'text') return [];
        return [{ id, where: idx.label(id) }];
      }),
    );
  }, [doc]);
  const cell = options.find((o) => o.id === selected) ?? options[0];
  if (!cell) return null;
  return (
    <fieldset className="flex flex-wrap items-center gap-2" disabled={disabled}>
      <label>
        {t('动态分母', 'Dynamic divisor')}{' '}
        <select className={buttonClass} value={cell.id} onChange={(e) => choose(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.where}
            </option>
          ))}
        </select>
      </label>
      <button
        className={buttonClass}
        type="button"
        data-testid="repair-dynamic"
        onClick={() => {
          const guard = formulaRepair(doc, cell.id);
          if (guard)
            start([
              {
                area: 'formula',
                where: cell.where,
                target: { kind: 'canvas', id: cell.id },
                message: t(
                  '仅当实例分母为零时返回 0',
                  'Return zero only for instances with a zero divisor',
                ),
                fix: {
                  compare: true,
                  manual: true,
                  caption: guard.before + ' → ' + guard.after,
                  change: guard.change,
                },
              },
            ]);
        }}
      >
        {t('试算除零保护', 'Test division guard')}
      </button>
    </fieldset>
  );
}

export function MeasureRepair({
  doc,
  disabled,
  start,
}: {
  doc: ReportDocument;
  disabled: boolean;
  start: (items: Finding[]) => void;
}) {
  const t = useLabel();
  const [id, pick] = useState('');
  const [field, bind] = useState('');
  const [operation, set] = useState<Aggregate['op']>();
  const measures = doc.measures.filter((m): m is Aggregate => m.kind === 'aggregate');
  const m = measures.find((x) => x.id === id) ?? measures[0];
  if (!m) return null;
  const op = operation ?? m.op;
  const fields =
    doc.datasets
      .find((d) => d.id === m.dataset)
      ?.fields.filter((f) => op === 'count' || ['integer', 'decimal'].includes(f.type)) ?? [];
  const label = (key: string) => fields.find((f) => f.id === key)?.label ?? key;
  const next = field || m.field;
  const ops = {
    sum: t('求和', 'Sum'),
    avg: t('平均', 'Average'),
    min: t('最小', 'Minimum'),
    max: t('最大', 'Maximum'),
    count: t('非空计数', 'Count non-null'),
  };
  const caption = label(m.field) + ' · ' + ops[m.op] + ' → ' + label(next) + ' · ' + ops[op];
  return (
    <fieldset
      className="flex flex-wrap items-center gap-2 rounded-md border bg-slate-50 p-2"
      disabled={disabled}
    >
      <legend>{t('指标修复与试算', 'Measure repairs')}</legend>
      <select
        className={buttonClass}
        aria-label={t('修复指标', 'Measure to repair')}
        value={m.id}
        onChange={(e) => {
          pick(e.target.value);
          bind('');
          set(undefined);
        }}
      >
        {measures.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      <select
        className={buttonClass}
        data-testid="repair-field"
        aria-label={t('重绑字段', 'Rebind field')}
        value={next}
        onChange={(e) => bind(e.target.value)}
      >
        {fields.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      <select
        className={buttonClass}
        data-testid="repair-operation"
        aria-label={t('聚合口径', 'Aggregation')}
        value={op}
        onChange={(e) => set(e.target.value as Aggregate['op'])}
      >
        {Object.entries(ops).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
      <button
        type="button"
        data-testid="repair-review-results"
        className={buttonClass}
        disabled={!fields.some((f) => f.id === next) || (next === m.field && op === m.op)}
        onClick={() =>
          start([
            {
              area: 'binding',
              where: m.label,
              message: t('核对指标口径', 'Check measure definition'),
              target: { kind: 'model', dataset: m.dataset, measure: m.id },
              fix: {
                manual: true,
                compare: true,
                caption,
                change: (copy) => {
                  const item = copy.measures.find((x) => x.id === m.id);
                  if (item?.kind === 'aggregate') {
                    item.field = next;
                    item.op = op;
                  }
                },
              },
            },
          ])
        }
      >
        {t('比较结果', 'Compare results')}
      </button>
    </fieldset>
  );
}

export function Difference({ data, side }: { data: Comparison; side?: 'before' | 'after' }) {
  const t = useLabel();
  const [limit, more] = useState(50);
  const rows = data.rows;
  return (
    <section
      data-testid={side ? 'repair-restored' : 'repair-difference'}
      className="min-w-0 rounded-md border border-teal-200 bg-white p-3"
    >
      <strong className="text-teal-800">
        {side
          ? side === 'before'
            ? t('已撤销 · 原始结果', 'Undone · Original results')
            : t('已应用 · 修复结果', 'Applied · Repaired results')
          : t('独立验算通过', 'Independent check passed')}
      </strong>
      <p className="text-xs text-slate-600">
        {t('同一参数与快照', 'Same parameters and snapshot')} · {data.checked}{' '}
        {t('项核验', 'checks')} · {rows.filter((r) => r.kind !== 'total').length}{' '}
        {t('处变化', 'changes')} ·{' '}
        {t('合计按源数据核算，差额为修复后减原值。', 'Source totals. Delta is after minus before.')}
      </p>
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-right text-xs tabular-nums">
          <thead className="sticky top-0 bg-slate-100">
            <tr>
              <th className="p-2 text-left">{t('位置与依赖', 'Location and inputs')}</th>
              {side !== 'after' && <th>{t('原值', 'Before')}</th>}
              {side !== 'before' && <th>{t('修复后', 'After')}</th>}
              {!side && <th>{t('差额', 'Delta')}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((r, i) => (
              <tr
                key={i}
                data-kind={r.kind}
                className={r.kind === 'total' ? 'bg-teal-50 font-medium' : 'border-t'}
              >
                <td className="p-2 text-left">
                  {r.kind === 'total' ? t('合计', 'Total') + ' · ' : ''}
                  {r.label}
                  {r.row > 0 && ' [' + r.row + ', ' + r.column + ']'}
                  {!!r.inputs?.length && (
                    <div className="text-slate-500">← {r.inputs.join(' · ')}</div>
                  )}
                </td>
                {side !== 'after' && <td>{r.before ?? '∅'}</td>}
                {side !== 'before' && <td>{r.after ?? '∅'}</td>}
                {!side && <td className="font-semibold">{r.delta ?? '—'}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        {limit < rows.length && (
          <button type="button" className={buttonClass} onClick={() => more(limit + 50)}>
            {t('查看更多', 'Show more')}
          </button>
        )}
      </div>
    </section>
  );
}

export function VerifyRepair({
  doc,
  code,
  next,
  context,
  apply,
}: {
  doc: ReportDocument;
  code: string;
  next: ReportDocument;
  context: Context;
  apply: (data: Comparison) => void;
}) {
  const t = useLabel();
  const body =
    context.params &&
    JSON.stringify({
      before: doc,
      after: next,
      parameters: JSON.parse(context.params),
      code: code.trim() || 'StudioDraft',
      pid: context.pid,
      revision: context.revision,
    });
  const [attempt, retry] = useState(0);
  const [data, show] = useState<Comparison>();
  const [failed, fail] = useState<number>();
  const [busy, set] = useState(false);
  const active = useRef<AbortController | null>(null);
  function compare(payload: string, signal: AbortSignal) {
    return request<Comparison>('/api/report-definitions/quality/repair', {
      method: 'POST',
      body: payload,
      signal,
    });
  }
  useEffect(() => {
    if (!body) return;
    const ctl = new AbortController();
    compare(body, ctl.signal)
      .then((r) => {
        if (!ctl.signal.aborted) show(r);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(e.message === 'NO_EVIDENCE' ? 204 : e.status || 500);
      });
    return () => ctl.abort();
  }, [body, attempt]);
  useEffect(() => () => active.current?.abort(), []);
  if (!body)
    return <p role="alert">{t('请先补齐有效参数。', 'Provide valid parameters first.')}</p>;
  if (failed)
    return (
      <div role="alert">
        {failed === 204
          ? t(
              '没有可验证的异常实例，已保留原稿。',
              'No failing instance to verify. Original retained.',
            )
          : failed === 409
            ? t(
                '原稿、权限或数据已变化，请重新核对。',
                'Draft, grants or data changed. Review again.',
              )
            : failed === 403
              ? t('没有试算权限。', 'Trial access denied.')
              : t(
                  '无法完成验算。请检查数据权限、参数、诊断与实例上限。',
                  'Verification unavailable. Check access, parameters, diagnostics and instance limits.',
                )}
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            show(undefined);
            fail(undefined);
            retry(attempt + 1);
          }}
        >
          {t('重新试算', 'Recalculate')}
        </button>
      </div>
    );
  if (!data) return <p role="status">{t('正在验算明细与合计…', 'Checking details and totals…')}</p>;
  return (
    <div className="w-full space-y-2">
      <Difference data={data} />
      <button
        type="button"
        disabled={busy}
        data-testid="repair-confirm"
        className="rounded-md bg-blue-700 px-4 py-2 text-white disabled:opacity-40"
        onClick={async () => {
          const controller = new AbortController();
          active.current = controller;
          set(true);
          try {
            const result = await compare(
              JSON.stringify({ ...JSON.parse(body), expected: data.proof }),
              controller.signal,
            );
            if (controller.signal.aborted) return;
            if (result.proof !== data.proof) fail(409);
            else apply(result);
          } catch (e) {
            if (!controller.signal.aborted) fail((e as { status?: number }).status || 500);
          } finally {
            set(false);
          }
        }}
      >
        {busy ? t('正在复核…', 'Rechecking…') : t('确认修复', 'Confirm repair')}
      </button>
    </div>
  );
}
