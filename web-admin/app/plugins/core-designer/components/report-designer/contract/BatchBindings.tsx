import { FormulaReplace } from './FormulaReplace';
import { useState, useMemo } from 'react';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import { Coordinates } from './grid/coordinates';
import { formulaText, parseFormula } from './grid/language';
import type { ReportDocument, Measure } from './report';
import { compareResults, pairedTrial } from './trialComparison';

export function BatchBindings({
  doc,
  code,
  params,
  disabled,
  locate,
  apply,
}: {
  doc: ReportDocument;
  code: string;
  params?: string;
  disabled: boolean;
  locate: (id: string) => void;
  apply: (d: ReportDocument) => void;
}) {
  const t = useLabel();
  const [review, set] = useState<{
      next: ReportDocument;
      rows: ReturnType<typeof compareResults>;
    }>(),
    [error, fail] = useState(false),
    [busy, wait] = useState(false);
  const grid = doc.layout.kind === 'cellGrid' ? doc.layout : undefined;
  const formulas = useMemo(() => {
    if (!grid) return [];
    try {
      const idx = new Coordinates(grid);
      return grid.cells.flatMap((c) =>
        c.content.kind === 'formula'
          ? [{ id: c.id, label: idx.label(c.id), text: formulaText(c.content.expr, idx) }]
          : [],
      );
    } catch {
      return undefined;
    }
  }, [grid]);
  if (!formulas)
    return (
      <p>{t('请先修复单元格引用，再批量试算。', 'Fix cell references before a batch trial.')}</p>
    );
  if (!formulas.length && !doc.measures.some((m) => m.kind === 'aggregate' || m.kind === 'derived'))
    return null;
  const symbols = doc.measures.map((m) => m.id);
  async function preview(data: FormData) {
    wait(true);
    set(undefined);
    fail(false);
    try {
      const next = structuredClone(doc);
      for (const m of next.measures) {
        if (m.kind === 'aggregate') {
          m.field = String(data.get('field' + m.id));
          m.op = data.get('op' + m.id) as Extract<Measure, { kind: 'aggregate' }>['op'];
        }
        if (m.kind === 'derived') {
          const text = String(data.get('expr' + m.id));
          if (text !== formulaText(m.expr)) m.expr = parseFormula(text, symbols).expr;
        }
      }
      if (next.layout.kind === 'cellGrid') {
        const idx = new Coordinates(next.layout);
        for (const c of next.layout.cells)
          if (c.content.kind === 'formula') {
            const text = String(data.get('cell' + c.id));
            if (text !== formulaText(c.content.expr, idx))
              c.content.expr = parseFormula(text, idx).expr;
          }
      }
      const [a, b] = await pairedTrial(doc, next, code, params);
      const rows = compareResults(a, b);
      if (!rows.length) throw Error();
      set({ next, rows });
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <details data-testid="batch-bindings" className="space-y-2 rounded border p-3">
      <summary className="cursor-pointer font-semibold">
        {t('批量重绑与公式试算', 'Batch bindings and formula trial')}
      </summary>
      <form
        onChange={() => {
          set(undefined);
          fail(false);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void preview(new FormData(e.currentTarget));
        }}
      >
        <fieldset disabled={busy || disabled} className="space-y-2">
          <FormulaReplace
            locate={locate}
            entries={[
              ...formulas.map((c) => ({ id: 'cell' + c.id, cell: c.id, text: c.text })),
              ...doc.measures.flatMap((m) =>
                m.kind === 'derived' ? [{ id: 'expr' + m.id, text: formulaText(m.expr) }] : [],
              ),
            ]}
          />
          {doc.measures.map((m) =>
            m.kind === 'aggregate' ? (
              <label key={m.id} className="flex flex-wrap items-center gap-2">
                {m.label}
                <select
                  name={'field' + m.id}
                  aria-label={m.label}
                  className={input}
                  defaultValue={m.field}
                >
                  {doc.datasets
                    .find((d) => d.id === m.dataset)
                    ?.fields.filter(
                      (f) =>
                        f.id === m.field ||
                        ['decimal', 'integer'].includes(f.type) ||
                        m.op === 'count',
                    )
                    .map((f) => (
                      <option value={f.id} key={f.id}>
                        {f.label}
                      </option>
                    ))}
                </select>
                <select
                  name={'op' + m.id}
                  className={input}
                  aria-label={t('聚合', 'Aggregate') + ' ' + m.label}
                  defaultValue={m.op}
                >
                  {['sum', 'avg', 'min', 'max', 'count'].map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            ) : m.kind === 'derived' ? (
              <label key={m.id}>
                {m.label}
                <input className={input} name={'expr' + m.id} defaultValue={formulaText(m.expr)} />
              </label>
            ) : null,
          )}
          {formulas.map((c) => (
            <label key={c.id} className="block">
              {c.label} · {c.id}
              <input className={input} name={'cell' + c.id} defaultValue={c.text} />
            </label>
          ))}
          <button type="submit" className={btn}>
            {t('对比两次试算（同一快照）', 'Compare live trials (one snapshot)')}
          </button>
          {error && (
            <p role="alert">
              {t(
                '试算失败，请检查公式、绑定、参数或权限。',
                'Check formulas, fields, parameters and permissions.',
              )}
            </p>
          )}
          {review && (
            <>
              <p>
                {t('差异项', 'Differences')} ·{' '}
                {review.rows.filter((r) => r.before !== r.after).length} / {review.rows.length}
              </p>
              <div className="max-h-60 overflow-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>{t('分组或单元格', 'Group or cell')}</th>
                      <th>{t('修改前', 'Before')}</th>
                      <th>{t('修改后', 'After')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.rows.map((r) => (
                      <tr key={r.key} className={r.before !== r.after ? 'bg-amber-50' : ''}>
                        <td>{JSON.parse(r.key).flat().join(' · ')}</td>
                        <td>{r.before ?? '—'}</td>
                        <td>{r.after ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                disabled={JSON.stringify(doc) === JSON.stringify(review.next)}
                className={btn}
                onClick={() => apply(review.next)}
              >
                {t('确认整批应用', 'Apply batch')}
              </button>
            </>
          )}
        </fieldset>
      </form>
    </details>
  );
}
