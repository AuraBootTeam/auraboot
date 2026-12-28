import { ReportDateInput } from '../ReportDateInput';
import { QuickDates } from '../ReaderTools';
import { StudioPreview, useTrialParameters } from '../StudioPreview';
import { ReadTimings, type Timing } from './ReadTimings';
import { PanelContext, PanelFields } from '../panel/Panel';
import { submitValues } from '../panel/engine';
import { PaperPanel } from './PaperPanel';
import type { Edit } from './commands';
import { useState, useRef, useEffect } from 'react';
import { Calculator, StepForward } from 'lucide-react';
import type { CellGridReport, Cell, CellExpr } from '../report';
import { MatrixPreview, type Instance } from '../MatrixPreview';
import { CalendarPreview, type CalendarGrid } from '../CalendarPreview';
import { request } from '../../services/reportDesignerService';
import { Coordinates, address, type Point } from './coordinates';
import { formulaText } from './language';
import { buttonClass, inputClass, useLabel } from './GridSetup';

type Trace = {
  cell: string;
  row: unknown[];
  column: unknown[];
  steps: { pointer: string; operator: string; value: string | null }[];
};
export type Trial = {
  reads?: Timing[];
  preview: {
    instances: Instance[];
    calendar: CalendarGrid;
    sheets?: { name: string; calendar: CalendarGrid }[];
    digest: string;
  };
  calculation: {
    run?: string;
    resumed: boolean;
    evaluated: number;
    reused: number;
    removed: number;
    traceTruncated: boolean;
    traces: Trace[];
  };
};
export type Params = Record<string, string | { start: string; end: string }>;

function TraceView({
  traces,
  cell,
  idx,
  select,
}: {
  traces: Trace[];
  cell: Cell;
  idx: Coordinates;
  select: (q: Point) => void;
}) {
  const t = useLabel();
  const [member, setMember] = useState(0);
  const [step, setStep] = useState(0);
  if (cell.content.kind !== 'formula' || cell.id !== traces[0]?.cell) return null;
  const expr = cell.content.expr;
  const current = traces[member] ?? traces[0];
  const names: Record<string, string> = {
    condition: t('判断', 'Condition'),
    then: t('成立', 'True branch'),
    else: t('否则', 'False branch'),
    left: t('左值', 'Left'),
    right: t('右值', 'Right'),
    value: t('输入', 'Input'),
  };
  return (
    <div className="space-y-2 rounded-lg border bg-white p-3" data-testid="formula-trace">
      <div className="flex flex-wrap items-center gap-3">
        <strong>
          {address(idx.point(cell.id))} · {t('计算过程', 'Evaluation')}
        </strong>
        <select
          aria-label={t('调试实例', 'Trace instance')}
          className={inputClass}
          value={member}
          onChange={(e) => {
            setMember(Number(e.target.value));
            setStep(0);
          }}
        >
          {traces.map((x, i) => (
            <option value={i} key={i}>
              {[...x.row, ...x.column].join(' / ') || t('合计', 'Grand total')}
            </option>
          ))}
        </select>
        <button
          className={buttonClass + ' flex items-center gap-1'}
          onClick={() => setStep((step + 1) % current.steps.length)}
        >
          <StepForward size={14} />
          {t('下一步', 'Next step')}
        </button>
        <span className="text-xs text-slate-500">
          {step + 1} / {current.steps.length}
        </span>
      </div>
      <ol className="max-h-60 overflow-auto">
        {current.steps.map((event, i) => {
          const path = event.pointer.split('/').filter(Boolean);
          const sub = path.reduce<CellExpr>(
            (node, k) => (node as unknown as Record<string, CellExpr>)[k],
            expr,
          );
          const output =
            event.value === 'true'
              ? t('真', 'True')
              : event.value === 'false'
                ? t('假', 'False')
                : (event.value ?? t('空值', 'Null'));
          return (
            <li
              key={i}
              className={
                'flex items-center gap-2 border-b px-2 py-1.5 last:border-0 ' +
                (step === i ? 'bg-blue-50' : '')
              }
            >
              <button
                className="flex flex-1 items-center gap-3 text-left"
                aria-current={i === step ? 'step' : undefined}
                onClick={() => setStep(i)}
              >
                <span className="w-6 text-slate-500">{i + 1}</span>
                <span className="w-16">{names[path.at(-1) ?? ''] ?? t('结果', 'Result')}</span>
                <code className="min-w-0 flex-1 break-all">{formulaText(sub, idx).slice(1)}</code>
                <strong className="tabular-nums">{output}</strong>
              </button>
              {sub.kind === 'cell' && (
                <button
                  className="text-blue-700"
                  disabled={idx.owners.get(sub.cell) !== idx}
                  onClick={() => select(idx.point(sub.cell))}
                >
                  {t('定位', 'Locate')}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function TrialPanel({
  stored,
  run,
  doc,
  code,
  cell,
  idx,
  select,
  disabled,
}: {
  doc: CellGridReport;
  code: string;
  cell?: Cell;
  idx: Coordinates;
  select: (q: Point) => void;
  disabled: boolean;
  stored?: { pid: string; revision: number };
  run: (edit: Edit) => void;
}) {
  const t = useLabel();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { ctx, plain, setParams, params } = useTrialParameters(doc, stored);
  const [current, setCurrent] = useState<{ doc: CellGridReport; trial: Trial; elapsed: number }>();
  const previous = useRef<string | undefined>(undefined);
  const serial = useRef(0);
  useEffect(() => {
    serial.current++;
    setPending(false);
    setError('');
    setCurrent(undefined);
  }, [doc, params, code]);
  async function calculate(mode: 'full' | 'incremental' | 'trace') {
    const token = ++serial.current;
    setPending(true);
    setError('');
    setCurrent(undefined);
    try {
      const start = performance.now();
      const trial = await request<Trial>('/api/report-definitions/calculate', {
        method: 'POST',
        body: JSON.stringify({
          code,
          dsl: doc,
          parameters: submitValues(params, doc.panel),
          previous: mode === 'full' ? undefined : previous.current,
          trace: mode === 'trace' ? cell?.id : undefined,
        }),
      });
      if (token !== serial.current) return;
      previous.current = trial.calculation.run;
      setCurrent({ doc, trial, elapsed: Math.round(performance.now() - start) });
    } catch (e) {
      if (token !== serial.current) return;
      previous.current = undefined;
      const msg = e instanceof Error ? e.name + ' ' + e.message : '';
      setError(
        msg.includes('DIV_ZERO')
          ? t(
              '分母为零，请检查除法或调整空值策略。',
              'Zero divisor. Check the formula or null policy.',
            )
          : msg.includes('MULTIPLE_CELL_VALUES')
            ? t(
                '引用返回多条数据，请选用汇总函数。',
                'Reference has multiple values. Use a reduction.',
              )
            : t(
                '试算失败，请检查公式、数据权限、报表编码与参数。',
                'Check the formula, data access, report code and parameters.',
              ),
      );
    } finally {
      if (token === serial.current) setPending(false);
    }
  }
  const trial = current?.doc === doc ? current.trial : undefined;
  const stats = trial?.calculation;
  const calendar =
    trial?.preview.sheets?.find((s) => s.name === doc.layout.sheet?.name)?.calendar ??
    trial?.preview.calendar;
  const available = doc.parameters.filter((p) => p.input === 'user');
  return (
    <PanelContext.Provider value={doc.panel ? ctx : null}>
      <StudioPreview doc={doc} params={params} invalid={ctx.invalid}>
        {doc.panel ? (
          <PanelFields ctx={ctx} />
        ) : (
          <ParameterFields available={available} params={plain} setParams={setParams} />
        )}
      </StudioPreview>
      <section className="space-y-3 border-t bg-slate-50 p-3" data-testid="trial-panel">
        {doc.panel ? (
          <PanelFields ctx={ctx} />
        ) : (
          available.length > 0 && (
            <details>
              <summary className="cursor-pointer text-slate-700">
                {t('试算参数', 'Trial parameters')}
              </summary>
              <ParameterFields available={available} params={plain} setParams={setParams} />
            </details>
          )
        )}
        <fieldset
          className="flex flex-wrap items-center gap-2"
          disabled={ctx.invalid || disabled || pending || !doc.layout.cells.length || !code}
        >
          <button
            className="flex items-center gap-2 rounded-md bg-blue-700 px-3 py-1.5 text-white disabled:opacity-50"
            onClick={() => calculate('incremental')}
          >
            <Calculator size={16} />
            {pending ? t('计算中…', 'Calculating…') : t('增量试算', 'Recalculate')}
          </button>
          <button className={buttonClass} onClick={() => calculate('full')}>
            {t('全量重算', 'Full calculation')}
          </button>
          <button
            className={buttonClass}
            disabled={cell?.content.kind !== 'formula'}
            onClick={() => calculate('trace')}
          >
            {t('调试公式', 'Debug formula')}
          </button>
          {stats && (
            <span className="text-sm text-slate-700" role="status">
              {stats.resumed ? t('增量', 'Incremental') : t('全量', 'Full')} ·{' '}
              {t('计算', 'Evaluated')} {stats.evaluated} · {t('复用', 'Reused')} {stats.reused} ·{' '}
              {t('移除', 'Removed')} {stats.removed} · {t('试算往返', 'Trial round trip')}{' '}
              {current?.elapsed} ms
            </span>
          )}
        </fieldset>
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        {stats && cell && stats.traces?.length > 0 && (
          <TraceView key={stats.run} traces={stats.traces} cell={cell} idx={idx} select={select} />
        )}
        {stats?.traceTruncated && (
          <p>
            {t(
              '仅显示前 100 个实例和最多 4096 步。',
              'Trace limited to 100 instances and 4096 steps.',
            )}
          </p>
        )}
        {trial && (
          <div className="space-y-4 rounded-lg border bg-white p-3">
            <ReadTimings reads={trial.reads ?? []} datasets={doc.datasets} />
            <MatrixPreview doc={doc} instances={trial.preview.instances} />
            {calendar && calendar.months.length > 0 && (
              <CalendarPreview doc={doc} grid={calendar} />
            )}
          </div>
        )}
        <PaperPanel {...{ stored, doc, code, params, idx, select, run, disabled }} />
      </section>
    </PanelContext.Provider>
  );
}

export function ParameterFields({
  available,
  params,
  setParams,
}: {
  available: CellGridReport['parameters'];
  params: Params;
  setParams: (v: Params) => void;
}) {
  const t = useLabel();
  return (
    <div className="flex flex-wrap gap-3 py-2">
      {available.map((param) => {
        const v = params[param.id] ?? param.default ?? '';
        if (param.kind === 'dateRange') {
          const pair = typeof v === 'object' ? v : { start: '', end: '' };
          return (
            <div className="flex flex-wrap items-center gap-2" key={param.id}>
              {param.label}
              {!param.period && (
                <QuickDates
                  label={param.label}
                  value={pair}
                  change={(range) => setParams({ ...params, [param.id]: range })}
                />
              )}
              {(['start', 'end'] as const).map((key) => (
                <ReportDateInput
                  className={inputClass}
                  type="date"
                  key={key}
                  aria-label={
                    param.label + (key === 'start' ? t('开始', ' start') : t('结束', ' end'))
                  }
                  value={pair[key]}
                  onChange={(e) =>
                    setParams({ ...params, [param.id]: { ...pair, [key]: e.target.value } })
                  }
                />
              ))}
            </div>
          );
        }
        return (
          <label className="grid gap-1" key={param.id}>
            {param.label}
            {param.kind === 'select' ? (
              <select
                className={inputClass}
                value={String(v)}
                onChange={(e) => setParams({ ...params, [param.id]: e.target.value })}
              >
                <option value="">{t('全部', 'All')}</option>
                {param.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <ReportDateInput
                className={inputClass}
                type={param.kind === 'date' ? 'date' : 'text'}
                value={String(v)}
                onChange={(e) => setParams({ ...params, [param.id]: e.target.value })}
              />
            )}
          </label>
        );
      })}
    </div>
  );
}
