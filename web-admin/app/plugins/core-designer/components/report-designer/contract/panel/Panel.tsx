import { ReportDateInput } from '../ReportDateInput';
import { QuickDates } from '../ReaderTools';
import { EventDebug } from './EventFlow';
import {
  locked,
  required,
  matchesInput,
  invalidRule,
  ordered,
  dependencies,
  inputSources,
} from './bindings';
import { OptionPicker, type Publication } from './OptionPicker';
import { periodRange, periodName } from './period';
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useState,
  useId,
  useEffect,
  useRef,
} from 'react';
import type { ParameterPanel, Parameter, PanelControl } from '../report';
import { inputClass as input, buttonClass as button, useLabel } from '../grid/GridSetup';
import { PersonalQueries } from './PersonalQueries';
import { restoreQuery, type Values, dispatch, initialize, type Signal, type Value } from './engine';
const Dashboard = lazy(() => import('./PanelDashboard'));
const empty: ParameterPanel = { columns: 2, controls: [], rules: [] };
export function usePanel(
  config: ParameterPanel | undefined,
  parameters: Parameter[],
  publication?: Publication,
  resume?: Values,
) {
  const panel = config ?? empty;
  const key = JSON.stringify([config, config ? parameters : null, publication]);
  const [store, save] = useState(() => {
    const initial = initialize(panel, config ? parameters : []);
    // A restored publication runs via the cancellable opening effect. A
    // synthetic change pulse here would race the StrictMode probe unmount.
    const restored = config && resume ? restoreQuery(panel, parameters, initial, resume) : initial;
    return {
      key,
      state: resume && publication?.publication ? { ...restored, refresh: 0 } : restored,
    };
  });
  const state = store.key === key ? store.state : initialize(panel, parameters);
  if (store.key !== key) save({ key, state });
  const send = (signal: Signal) =>
    save((prev) => ({ key, state: dispatch(panel, parameters, prev.state, signal) }));
  const reset = () =>
    save({
      key,
      state: {
        ...initialize(panel, parameters),
        external: (state.external ?? 0) + 1,
        refresh: state.refresh,
      },
    });
  const invalid =
    !!config &&
    (!!state.error ||
      parameters.some((p) => {
        if (p.input !== 'user') return false;
        if (invalidRule(p, state.values)) return true;
        const value = state.values[p.id];
        if (Array.isArray(value)) return required(p, state.values) && !value.length;
        if (typeof value === 'object') return !value.start || !value.end || value.start > value.end;
        return required(p, state.values) && !value;
      }));
  const clearRegion = () =>
    save((prev) => ({ ...prev, state: { ...prev.state, region: undefined } }));
  const restore = (values: Values) =>
    save((prev) =>
      prev.state === state
        ? { key, state: restoreQuery(panel, parameters, prev.state, values) }
        : prev,
    );
  return { state, send, reset, panel, parameters, invalid, clearRegion, restore, publication };
}
type Context = ReturnType<typeof usePanel>;
export const PanelContext = createContext<Context | null>(null);
export function useBus() {
  return useContext(PanelContext);
}
function Control({ p, c, ctx }: { p: Parameter; c: PanelControl; ctx: Context }) {
  const t = useLabel(),
    id = useId(),
    state = ctx.state;
  const value = state.values[p.id] ?? '';
  const update = (v: Value) => ctx.send({ event: 'change', source: p.id, value: v });
  if (
    (c.lookup || ['organization', 'department', 'member'].includes(c.widget)) &&
    p.kind === 'text'
  )
    return (
      <OptionPicker
        label={p.label}
        multiple={!!p.multiple}
        parameter={p.id}
        report={ctx.publication}
        spec={c.lookup}
        widget={c.widget}
        values={state.values}
        update={update}
      />
    );
  const choices = p.kind === 'select' ? p.options : (c.choices ?? []);
  const v = typeof value === 'string' ? value : '';
  if (p.kind === 'dateRange') {
    const pair =
      typeof value === 'object' && !Array.isArray(value) ? value : { start: '', end: '' };
    const spec = p.period;
    if (spec)
      return (
        <div className="flex flex-wrap items-center gap-1">
          <ReportDateInput
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            className={input}
            aria-label={p.label + t('期间日期', ' period date')}
            value={pair.start}
            onChange={(e) => {
              const day = e.target.value;
              if (!day) return update('');
              try {
                update(periodRange(day, spec.unit, spec.firstMonth));
              } catch {
                update('');
              }
            }}
          />
          {pair.start && (
            <output data-testid="selected-period" className="text-xs text-blue-800">
              {periodName(spec, pair.start)} {pair.start} – {pair.end}
            </output>
          )}
        </div>
      );
    return (
      <div className="flex flex-wrap items-center gap-1">
        <QuickDates
          showMonth={c.widget !== 'monthRange'}
          label={p.label}
          value={pair}
          change={update}
        />
        {(['start', 'end'] as const).map((k) => (
          <ReportDateInput
            className={input}
            key={k}
            type="date"
            aria-label={p.label + (k === 'start' ? t('开始', ' start') : t('结束', ' end'))}
            value={pair[k]}
            onChange={(e) => {
              const next = { ...pair, [k]: e.target.value };
              update(next.start || next.end ? next : '');
            }}
          />
        ))}
        {c.widget === 'monthRange' && (
          <ReportDateInput
            className={input}
            aria-label={p.label + t('整月', ' month')}
            type="month"
            value={
              pair.start.endsWith('-01') &&
              pair.start.slice(0, 7) === pair.end.slice(0, 7) &&
              new Date(pair.end + 'T00:00:00Z').getUTCDate() ===
                new Date(
                  Number(pair.start.slice(0, 4)),
                  Number(pair.start.slice(5, 7)),
                  0,
                ).getDate()
                ? pair.start.slice(0, 7)
                : ''
            }
            onChange={(e) => {
              const s = e.target.value;
              if (!s) {
                update('');
                return;
              }
              const [year, month] = s.split('-').map(Number);
              update({ start: s + '-01', end: s + '-' + new Date(year, month, 0).getDate() });
            }}
          />
        )}
      </div>
    );
  }
  if (c.widget === 'chips' || c.widget === 'toggle')
    return (
      <div className="flex flex-wrap gap-1">
        {choices.map((o) => (
          <button
            key={o.value}
            className={v === o.value ? 'report-reader-primary rounded-md px-3 py-1' : button}
            aria-pressed={v === o.value}
            onClick={() => update(v === o.value && !required(p, state.values) ? '' : o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    );
  if (p.kind === 'select' && c.widget !== 'search')
    return (
      <select
        aria-label={p.label}
        className={input}
        value={v}
        onChange={(e) => update(e.target.value)}
      >
        <option value="">{t('全部', 'All')}</option>
        {choices.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  return (
    <div className="flex min-w-0 items-center gap-2">
      {c.widget === 'slider' && (
        <input
          className="min-w-0 flex-1"
          aria-label={p.label + t('滑块', ' slider')}
          type="range"
          min={c.minimum ?? 0}
          max={c.maximum ?? 100}
          step={c.step ?? 1}
          value={v || c.minimum || 0}
          onChange={(e) => update(e.target.value)}
        />
      )}
      {c.widget === 'search' ? (
        <Search key={v} p={p} choices={choices} value={v} update={update} id={id} />
      ) : (
        <ReportDateInput
          aria-label={p.label}
          className={input + (c.widget === 'slider' ? ' w-24' : ' w-full')}
          type={p.kind === 'number' ? 'number' : p.kind === 'date' ? 'date' : 'text'}
          value={v}
          onChange={(e) => update(e.target.value)}
        />
      )}
    </div>
  );
}
function Search({
  p,
  value,
  choices,
  update,
  id,
}: {
  p: Parameter;
  value: string;
  choices: { value: string; label: string }[];
  update: (v: string) => void;
  id: string;
}) {
  const [draft, set] = useState(value);
  const commit = () => {
    if (p.kind !== 'select' || !draft || choices.some((o) => o.value === draft)) update(draft);
    else set(value);
  };
  return (
    <>
      <input
        className={input + ' w-full'}
        type="search"
        aria-label={p.label}
        list={id}
        value={draft}
        onChange={(e) => set(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <datalist id={id}>
        {choices.map((o) => (
          <option value={o.value} key={o.value}>
            {o.label}
          </option>
        ))}
      </datalist>
    </>
  );
}
export function PanelFields({
  ctx,
  scope,
  compact,
}: {
  ctx: Context;
  scope?: string;
  compact?: boolean;
}) {
  const t = useLabel(),
    { panel, state, parameters, send, invalid } = ctx;
  const controls = [
    ...panel.controls,
    ...parameters
      .filter((p) => p.input === 'user' && !panel.controls.some((c) => c.parameter === p.id))
      .map((p) => ({ parameter: p.id, widget: 'auto', span: 1 }) as PanelControl),
  ];
  const dash = panel.dashboard;
  const single =
    !!scope &&
    dash &&
    controls.length === 1 &&
    controls[0].widget === 'chips' &&
    controls[0].parameter === dash.parameter &&
    !invalid &&
    !state.error;
  const linked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A table pick can originate several screens below its linked filter.
    if (!scope || !dash || state.error || state.steps?.[0]?.event !== 'pick') return;
    if (
      !state.steps.some(
        (step) =>
          step.status === 'executed' &&
          step.target === dash.parameter &&
          step.kind === 'set' &&
          step.before !== step.after,
      )
    )
      return;
    const dashboard = linked.current;
    if (
      dashboard &&
      (dashboard.getBoundingClientRect().top < 0 ||
        dashboard.getBoundingClientRect().top >= window.innerHeight)
    )
      dashboard.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [scope, dash, state.error, state.steps]);
  const fields = (
    <div
      className={compact ? 'grid min-w-0 flex-1 basis-48 gap-3' : 'grid gap-3'}
      style={{ gridTemplateColumns: 'repeat(' + panel.columns + ',minmax(0,1fr))' }}
    >
      {controls.map((c, i) => {
        const p = parameters.find((p) => p.input === 'user' && p.id === c.parameter);
        if (
          !p ||
          state.hidden[p.id] ||
          (p.visibleWhen && !matchesInput(p.visibleWhen, state.values))
        )
          return null;
        return (
          <fieldset
            key={p.id}
            disabled={locked(p, state.values) || state.disabled[p.id]}
            className="min-w-0 space-y-1"
            style={{ gridColumn: 'span ' + c.span }}
          >
            {c.section && c.section !== controls[i - 1]?.section && (
              <div className="mb-1 font-semibold text-blue-800">{c.section}</div>
            )}
            <div className="text-xs text-slate-600">
              {p.label}
              {required(p, state.values) ? ' *' : ''}
            </div>
            <Control p={p} c={c} ctx={ctx} />
            {invalidRule(p, state.values) && (
              <p role="alert" className="text-xs text-red-700">
                {p.validationMessage || t('未通过参数校验', 'Validation failed')}
              </p>
            )}
          </fieldset>
        );
      })}
    </div>
  );
  return (
    <section
      data-testid="global-panel"
      data-single={single || undefined}
      className={
        compact
          ? 'flex flex-wrap items-center gap-3 rounded-lg bg-white p-3 text-sm'
          : 'space-y-3 rounded-xl border bg-white p-4 text-sm'
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong>{t('全局参数', 'Global parameters')}</strong>

        {!scope && !compact && <ParameterDebug ctx={ctx} />}
        {!scope && !compact && (
          <EventDebug state={state} parameters={parameters} rules={panel.rules} />
        )}
        <button className={button + ' ml-auto'} onClick={ctx.reset}>
          {t('恢复默认值', 'Reset defaults')}
        </button>
        {panel.rules.map(
          (r, i) =>
            r.event === 'click' &&
            r.enabled !== false && (
              <button
                className={scope && dash ? button : 'report-reader-primary rounded-md px-3 py-1.5'}
                key={i}
                onClick={() => send({ event: 'click', index: i })}
              >
                {r.label}
              </button>
            ),
        )}
      </div>
      {single ? (
        <details className="reader-single">
          <summary>
            {parameters.find((p) => p.id === dash.parameter)?.label} · {t('单选', 'Single choice')}
          </summary>
          {fields}
        </details>
      ) : (
        fields
      )}
      {state.error ? (
        <p role="alert" className="text-red-700">
          {state.error === 'CYCLE'
            ? t('事件循环或执行超限，已撤销本次更改', 'Event loop or limit. Changes reverted.')
            : state.error === 'PARAMETER_FORMULA'
              ? t(
                  '默认公式计算失败，请检查除数、精度和引用',
                  'Check the divisor, precision and references in the default formula',
                )
              : t('表达式与参数类型不匹配，请核对输入', 'Check expression types and inputs')}
        </p>
      ) : invalid ? (
        <p className="text-amber-800">
          {parameters.some((p) => invalidRule(p, state.values))
            ? t('请修正参数校验错误后重试', 'Resolve validation errors before running')
            : t('请填写必填项和完整日期范围', 'Complete required fields and date ranges')}
        </p>
      ) : (
        state.trace.length > 0 && (
          <p data-testid="event-trace" className={single ? 'sr-only' : 'text-xs text-teal-800'}>
            {t('已执行规则', 'Executed rules')} {state.trace.join(' → ')}
          </p>
        )
      )}
      {dash && (
        <div ref={linked}>
          <Suspense fallback={null}>
            <Dashboard
              binding={dash}
              multiple={state.region?.group === dash.group ? state.region.keys : undefined}
              value={state.values[dash.parameter]}
              emit={(value, keys) =>
                send({
                  event: 'dashboard',
                  value,
                  region: keys ? { group: dash.group, keys } : undefined,
                })
              }
            />
          </Suspense>
        </div>
      )}
      {scope && (
        <PersonalQueries
          key={scope + '.' + ctx.publication?.publication}
          ctx={ctx}
          scope={scope + '.' + (ctx.publication?.publication ?? 0)}
        />
      )}
    </section>
  );
}

function ParameterDebug({ ctx }: { ctx: Context }) {
  const t = useLabel(),
    { state, parameters } = ctx;
  let plan: Parameter[];
  try {
    plan = ordered(parameters, ctx.panel);
  } catch {
    return (
      <span role="alert">
        {t('无法计算参数，请检查依赖循环和公式', 'Check dependencies and formulas')}
      </span>
    );
  }
  const labels = new Map(plan.map((p) => [p.id, p.label]));
  return (
    <details
      className="min-w-0 basis-full rounded-md border bg-white p-2 text-xs"
      data-testid="parameter-debug"
    >
      <summary className="cursor-pointer font-medium">
        {t('参数调试器', 'Parameter debugger')}
      </summary>
      <ol className="mt-2 divide-y">
        {plan.map((p, i) => {
          const flags = [
            state.recalculated?.includes(p.id) && t('重算', 'Recalculated'),
            state.overrides?.[p.id] && t('手动覆盖', 'Overridden'),
            (state.hidden[p.id] || (p.visibleWhen && !matchesInput(p.visibleWhen, state.values))) &&
              t('隐藏', 'Hidden'),
            matchesInput(p.clearWhen, state.values) && t('已清空', 'Cleared'),
            (state.disabled[p.id] || matchesInput(p.disabledWhen, state.values)) &&
              t('禁用', 'Disabled'),
            locked(p, state.values) && t('只读', 'Locked'),
            required(p, state.values) && t('必填', 'Required'),
            invalidRule(p, state.values) && t('校验失败', 'Invalid'),
          ].filter(Boolean);
          const parent = ctx.panel.controls.find((c) => c.parameter === p.id)?.lookup?.dependsOn;
          const refs = [...new Set([...dependencies(p), ...(parent ? [parent] : [])])].map((id) =>
            labels.get(id),
          );
          return (
            <li key={p.id} className="flex flex-wrap gap-2 py-2">
              <span>
                {i + 1}. {refs.length ? refs.join(' + ') + ' → ' : ''}
                <strong>{p.label}</strong>
              </span>
              <code className="break-all">{JSON.stringify(state.values[p.id] ?? null)}</code>
              {p.validWhen && (
                <span>
                  {t('校验', 'Check')} ·{' '}
                  {inputSources(p.validWhen)
                    .map((id) => labels.get(id))
                    .join(', ')}
                </span>
              )}
              <span className="text-blue-800">{flags.join(' · ')}</span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
