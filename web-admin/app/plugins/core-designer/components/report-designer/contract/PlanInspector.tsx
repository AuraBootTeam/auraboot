import { useMemo, useState } from 'react';
import { buildGraph, type Inspection, type Target } from './inspection';
import type { ReportDocument } from './report';
import { buttonClass, inputClass, useLabel } from './grid/GridSetup';

type Props = {
  doc: ReportDocument;
  info: Inspection;
  locate: (target: Target) => void;
  disabled: boolean;
};

export function PlanInspector(props: Props) {
  const t = useLabel();
  const [open, show] = useState(false);
  return (
    <details
      data-testid="plan-inspector"
      className="mt-2 text-sm"
      onToggle={(e) => show(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {t('依赖与性能诊断', 'Dependencies and performance')}
      </summary>
      {open && <Inspector {...props} />}
    </details>
  );
}
function Inspector({ doc, info, locate, disabled }: Props) {
  const t = useLabel();
  const chinese = t('zh', 'en') === 'zh';
  const labels = useMemo(
    () => buildGraph(doc, info, (zh, en) => (chinese ? zh : en)),
    [doc, info, chinese],
  );
  const widths = info.widths ?? [];
  const max = Math.max(1, ...widths);
  const [stage, filter] = useState(-1);
  const [search, query] = useState('');
  const [selected, select] = useState<number>();
  const [page, go] = useState(0);
  const filtered = labels.filter(
    (n) =>
      (stage < 0 || n.stage === stage) &&
      n.label.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const current = labels[selected ?? -1] ?? filtered[0];
  const perPage = 10;
  function follow(index: number) {
    filter(-1);
    query('');
    select(index);
    go(Math.floor(index / perPage));
  }
  const busiest = labels
    .filter((n) => n.op !== 'LAYOUT')
    .reduce<
      typeof current | undefined
    >((best, n) => (!best || best.inputs.length < n.inputs.length ? n : best), undefined);
  return (
    <div className="mt-3 min-w-0 space-y-3 rounded-lg border border-teal-200 bg-white p-3 text-slate-800">
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs tabular-nums">
        <span>
          {t('校验与编译', 'Validate and compile')} {((info.bindMicros ?? 0) / 1000).toFixed(2)} ms
        </span>
        <span>
          {t('阶段调度', 'Stage planning')} {((info.scheduleMicros ?? 0) / 1000).toFixed(2)} ms
        </span>
        <span>
          {t('最宽阶段', 'Widest stage')} · {max} {t('步', 'steps')}
        </span>
      </div>
      <p className="text-xs text-slate-600">
        {t(
          '阶段表示依赖顺序。耗时仅含服务端编译与调度，数据执行请查看试算。',
          'Stages show dependency order. Timings cover server compilation and scheduling. Use trial runs for execution data.',
        )}
      </p>
      <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto">
        {widths.map((width, i) => (
          <button
            type="button"
            key={i}
            disabled={info.truncated}
            aria-pressed={stage === i}
            className="rounded border px-2 py-1 text-xs aria-pressed:border-blue-600 aria-pressed:bg-blue-50"
            onClick={() => {
              filter(i === stage ? -1 : i);
              go(0);
              select(undefined);
            }}
          >
            {t('阶段', 'Stage')} {i + 1} · {width}
            <span
              className="mt-1 block h-1 rounded bg-blue-500"
              style={{ width: (100 * width) / max + '%' }}
            />
          </button>
        ))}
      </div>
      {info.truncated ? (
        <p role="status">
          {t(
            '依赖图超过展示上限，仅显示阶段统计。',
            'Graph exceeds the display budget. Only stage totals are available.',
          )}
        </p>
      ) : (
        <>
          {busiest && busiest.inputs.length > 0 && (
            <button
              type="button"
              className="text-left text-xs text-blue-700 underline"
              onClick={() => follow(busiest.index)}
            >
              {t('直接输入最多（不含布局）', 'Most direct inputs excluding layout')} ·{' '}
              {busiest.label} · {busiest.inputs.length}
            </button>
          )}
          <div className="grid min-w-0 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="min-w-0">
              <input
                className={inputClass + ' w-full'}
                type="search"
                aria-label={t('查找编译步骤', 'Find plan step')}
                placeholder={t('查找坐标、指标或区块', 'Find address, measure or block')}
                value={search}
                onChange={(e) => {
                  query(e.target.value);
                  go(0);
                  select(undefined);
                }}
              />
              <div data-testid="plan-steps" className="my-2 max-h-56 overflow-auto">
                {filtered.slice(page * perPage, (page + 1) * perPage).map((n) => (
                  <button
                    type="button"
                    key={n.index}
                    aria-pressed={n.index === current?.index}
                    onClick={() => select(n.index)}
                    className="flex w-full justify-between gap-2 rounded px-2 py-1 text-left hover:bg-slate-100 aria-pressed:bg-blue-100"
                  >
                    <span className="break-all">{n.label}</span>
                    <span className="shrink-0 text-xs">
                      {t('阶段', 'Stage')} {n.stage + 1}
                    </span>
                  </button>
                ))}
                {!filtered.length && <p>{t('未找到步骤', 'No steps found')}</p>}
              </div>
              {filtered.length > perPage && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={!page}
                    onClick={() => {
                      go(page - 1);
                      select(filtered[(page - 1) * perPage].index);
                    }}
                  >
                    {t('上一页', 'Previous')}
                  </button>
                  {page + 1} / {Math.ceil(filtered.length / perPage)}
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={(page + 1) * perPage >= filtered.length}
                    onClick={() => {
                      go(page + 1);
                      select(filtered[(page + 1) * perPage].index);
                    }}
                  >
                    {t('下一页', 'Next')}
                  </button>
                </div>
              )}
            </div>
            {current && (
              <div className="min-w-0 space-y-3 rounded-lg bg-slate-50 p-3" data-testid="plan-step">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="break-all">{current.label}</strong>
                  {current.target && (
                    <button
                      type="button"
                      disabled={disabled}
                      className={buttonClass}
                      onClick={() => locate(current.target!)}
                    >
                      {t('定位来源', 'Locate source')}
                    </button>
                  )}
                </div>
                {(['inputs', 'outputs'] as const).map((side) => (
                  <div key={side} data-testid={'plan-' + side}>
                    <div className="mb-1 text-xs text-slate-600">
                      {side === 'inputs'
                        ? t('直接依赖', 'Direct inputs')
                        : t('直接影响', 'Direct dependents')}{' '}
                      · {current[side].length}
                    </div>
                    <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
                      {current[side].map((i) => (
                        <button
                          type="button"
                          key={i}
                          className={buttonClass + ' break-all'}
                          onClick={() => follow(i)}
                        >
                          {labels[i].label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
