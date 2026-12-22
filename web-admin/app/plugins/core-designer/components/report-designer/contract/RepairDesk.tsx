import { useEffect, useMemo, useRef, useState } from 'react';
import { VerifyRepair, type Comparison, type Context } from './RepairResults';
import { buttonClass, useLabel } from './grid/GridSetup';
import type { Finding, Result } from './quality';
import type { ReportDocument } from './report';
import type { Label, Target } from './inspection';
import { bindings, rebind, review, suggestCheck, type Review, type checks } from './repairReview';

type Props = {
  doc: ReportDocument;
  code: string;
  items: Finding[];
  disabled: boolean;
  close: () => void;
  context?: Context;
  apply: (result: Review, data?: Comparison) => void;
  locate?: (target: Target, code?: string) => void;
};
type Check = (typeof checks)[number];

function Plan({ title, plan, errors }: { title: string; plan: Result; errors: number }) {
  const t = useLabel();
  return (
    <section className="min-w-0 rounded-md border bg-white p-3">
      <h4 className="font-medium">
        {title} ·{' '}
        <span className={plan.diagnostic ? 'text-red-700' : 'text-emerald-700'}>
          {plan.diagnostic ? t('编译未通过', 'Compile failed') : t('编译通过', 'Compiled')}
        </span>
      </h4>
      <p className="mt-1 text-xs text-slate-600">
        {t('本地错误', 'Local errors')} {errors}
        {plan.digest && (
          <>
            {' '}
            · {t('步骤', 'Steps')} {plan.steps} · {t('依赖', 'Edges')} {plan.edges} ·{' '}
            {t('阶段', 'Stages')} {plan.stages}
          </>
        )}
      </p>
    </section>
  );
}

function Advice({ data, items }: { data: Review; items: Finding[] }) {
  const t = useLabel();
  const [concern, describe] = useState('');
  const [reply, set] = useState<Check | 'busy' | 'unavailable'>();
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);
  const hints = {
    binding: t(
      '核对字段类型、汇总粒度和指标口径。',
      'Verify field types, grouping and aggregation.',
    ),
    formula: t(
      '分别用零、空值和正常值试算，检查引用结果。',
      'Test zero, null and normal inputs and dependent formulas.',
    ),
    layout: t(
      '检查标题、换行和跨页重复的表头。',
      'Check titles, wrapping and repeating page headers.',
    ),
    event: t(
      '依次触发参数变化和清空，检查联动目标。',
      'Change and clear parameters and inspect linked controls.',
    ),
    trial: t(
      '使用相同筛选条件试算，核对明细与汇总。',
      'Run with matching filters and reconcile details and totals.',
    ),
  };
  const local = items[0].area;
  async function ask() {
    ctl.current?.abort();
    const controller = new AbortController();
    ctl.current = controller;
    set('busy');
    try {
      const choice = await suggestCheck(data, items, controller.signal, concern);
      if (!controller.signal.aborted) set(choice ?? 'unavailable');
    } catch {
      if (!controller.signal.aborted) set('unavailable');
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label>
        {t('复核重点（选填）', 'Review focus (optional)')}
        <input
          className="ml-2 rounded border px-2 py-1"
          value={concern}
          maxLength={240}
          disabled={reply === 'busy'}
          onChange={(e) => {
            describe(e.target.value);
            set(undefined);
          }}
        />
      </label>
      <button
        type="button"
        data-testid="repair-agent"
        className={buttonClass}
        disabled={reply === 'busy'}
        onClick={() => void ask()}
      >
        {t('Agent 复核建议', 'Agent verification advice')}
      </button>
      <span>
        {!reply
          ? t(
              '发送复核重点、问题类别与统计摘要，请勿填写敏感信息。',
              'Sends your focus, categories and counts. Omit sensitive details.',
            )
          : reply === 'busy'
            ? t('正在分析…', 'Analyzing…')
            : reply === 'unavailable'
              ? t('未获得有效建议，保留本地检查。', 'No valid suggestion. Local checks retained.')
              : t('优先复核', 'Priority check') + ' · ' + hints[reply]}
      </span>
      {(!reply || reply === 'unavailable') && <p>{hints[local]}</p>}
    </div>
  );
}

export function RepairDesk({ doc, code, items, disabled, context, apply, locate, close }: Props) {
  const t = useLabel();
  const en = t('中', 'en') === 'en';
  const label = useMemo<Label>(() => (zh, english) => (en ? english : zh), [en]);
  const [choices, select] = useState<string[]>([]);
  const [attempt, retry] = useState(0);
  const slots = useMemo(
    () => (items.length === 1 ? bindings(doc, items[0], label) : []),
    [doc, items, label],
  );
  const selected = useMemo(() => {
    if (items[0].fix) return items;
    const f = rebind(items[0], slots, choices);
    return f ? [f] : undefined;
  }, [items, slots, choices]);
  const job = useMemo(
    () => ({ doc, code, selected, attempt, label }),
    [doc, code, selected, attempt, label],
  );
  const [response, show] = useState<{ job: typeof job; result?: Review }>();
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    root.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  useEffect(() => {
    if (!job.selected) return;
    const controller = new AbortController();
    void review(job.doc, job.code, job.selected, job.label, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) show({ job, result });
      })
      .catch(() => {
        if (!controller.signal.aborted) show({ job });
      });
    return () => controller.abort();
  }, [job]);
  const result = response?.job === job ? response.result : undefined;
  const reasons = {
    compile: t(
      '候选仍有编译错误。请先调整引用或配置。',
      'The candidate failed compilation. Check references or settings.',
    ),
    regression: t(
      '候选引入了新的诊断，原稿已保留。',
      'New diagnostics detected. Original retained.',
    ),
    unresolved: t(
      '所选问题尚未消除，原稿已保留。',
      'A selected problem remains. Original retained.',
    ),
    ok: t(
      '仅修改当前草稿，保存与发布仍需单独操作。',
      'Applies to the draft only. Save and publish separately.',
    ),
  };
  return (
    <section
      ref={root}
      data-testid="repair-review"
      className="min-w-0 space-y-3 rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-sm break-words text-slate-800"
    >
      <header className="flex flex-wrap items-center gap-2">
        <strong>
          {t('智能修复审阅', 'Review repairs')} · {items.length}
        </strong>
        <button type="button" className={buttonClass + ' ml-auto'} onClick={close}>
          {t('放弃建议', 'Discard proposal')}
        </button>
      </header>
      <ul className="max-h-40 space-y-1 overflow-auto">
        {(selected ?? items).map((f, i) => (
          <li key={i}>
            {f.target && locate ? (
              <button
                type="button"
                className="font-medium text-blue-700 underline"
                onClick={() => locate(f.target!, f.code)}
              >
                {f.where}
              </button>
            ) : (
              <strong>{f.where}</strong>
            )}{' '}
            · {f.message}
            {f.fix && <span className="ml-2 text-blue-800">{f.fix.caption}</span>}
          </li>
        ))}
      </ul>
      {!!slots.length && (
        <div className="grid gap-2 sm:grid-cols-2">
          {slots.map((s, i) => (
            <label key={i} className="grid min-w-0 gap-1">
              {s.label}
              <select
                data-testid="repair-binding"
                className={buttonClass + ' max-w-full min-w-0'}
                value={choices[i] ?? ''}
                onChange={(e) => {
                  const next = choices.slice();
                  next[i] = e.target.value;
                  select(next);
                }}
              >
                <option value="">
                  {s.options.length
                    ? t('请选择替代项', 'Choose replacement')
                    : t('没有兼容项', 'No compatible option')}
                </option>
                {s.options.map((o, j) => (
                  <option key={o.id} value={o.id}>
                    {j + 1} · {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {!selected ? (
        <p>
          {!slots.length
            ? t(
                '没有可安全替代的绑定。请定位并手动检查数据集。',
                'No suitable replacement. Inspect the dataset manually.',
              )
            : t(
                '请明确选择绑定，系统不会猜测业务口径。',
                'Choose each binding explicitly. Business meaning must be confirmed.',
              )}
        </p>
      ) : !result ? (
        response?.job === job ? (
          <p role="alert">
            {t(
              '无法核对两次编译，原稿未变。',
              'Cannot verify both compilations. Original retained.',
            )}{' '}
            <button type="button" className={buttonClass} onClick={() => retry(attempt + 1)}>
              {t('重试', 'Retry')}
            </button>
          </p>
        ) : (
          <p role="status">{t('正在独立编译原稿与候选…', 'Compiling original and candidate…')}</p>
        )
      ) : (
        <>
          {result.before.diagnostic && (
            <p className="text-amber-800">
              {t(
                '原稿无法编译，没有可对比的数值基线。这里只核对结构与编译结果。',
                'Original cannot compile. Only structure and compilation can be compared.',
              )}
            </p>
          )}
          {!!slots.length && (
            <p>
              {t(
                '仅替换字段，标题和汇总方式保持不变。请核对口径。',
                'Only fields change. Verify existing titles and aggregations.',
              )}
            </p>
          )}
          {items.some((i) => i.area === 'formula' && i.fix?.manual) && (
            <p>
              {t(
                '除数为零时将返回 0，请确认这符合报表口径。',
                'Division by zero will return 0. Verify this convention before applying.',
              )}
            </p>
          )}
          <div data-testid="repair-plans" className="grid gap-2 sm:grid-cols-2">
            <Plan
              title={t('修复前', 'Before')}
              plan={result.before}
              errors={result.prior.filter((i) => !i.warning).length}
            />
            <Plan
              title={t('修复后', 'After')}
              plan={result.after}
              errors={result.remaining.filter((i) => !i.warning).length}
            />
          </div>
          <div
            className="max-h-40 overflow-auto rounded border bg-white p-2"
            data-testid="repair-changes"
          >
            <p className="font-medium">
              {t('变更', 'Changes')} · {result.delta.count}
              {result.before.digest &&
                result.after.digest &&
                ' · ' +
                  (result.before.digest === result.after.digest
                    ? t('编译摘要一致', 'Same compilation digest')
                    : t('编译摘要已更新', 'Compilation digest changed'))}
            </p>
            {result.delta.rows.map((r, i) => (
              <div key={i} className="grid gap-1 border-t py-1 sm:grid-cols-[1fr_2fr_2fr]">
                <span>{r.label}</span>
                <del className="text-red-800">{r.before}</del>
                <ins className="text-emerald-800">{r.after}</ins>
              </div>
            ))}
            {result.delta.count > result.delta.rows.length && (
              <p>{t('仅列出前 200 项', 'First 200 changes shown')}</p>
            )}
          </div>
          <div data-testid="repair-impact" className="flex flex-wrap items-center gap-2">
            <strong>{t('候选下游影响', 'Candidate downstream impact')}</strong>
            {result.impact ? (
              <>
                {result.impact.length}
                {result.impact.slice(0, 12).map((n) =>
                  n.target && locate ? (
                    <button
                      type="button"
                      className={buttonClass}
                      key={n.index}
                      onClick={() => locate(n.target!)}
                    >
                      {n.label}
                    </button>
                  ) : (
                    <span key={n.index}>{n.label}</span>
                  ),
                )}
              </>
            ) : (
              t(
                '计划未提供完整映射，请复核相关组件。',
                'Incomplete mapping. Check related components.',
              )
            )}
          </div>
          {!!result.remaining.length && (
            <p>
              {t('仍需检查', 'Still to check')} · {result.remaining.length} ·{' '}
              {result.remaining[0].where} {result.remaining[0].message}
            </p>
          )}
          <Advice data={result} items={selected} />
          <footer className="flex flex-wrap items-center gap-2">
            <span className={result.decision !== 'ok' ? 'text-red-700' : ''}>
              {reasons[result.decision]}
            </span>
            {selected[0].fix?.compare && result.decision === 'ok' ? (
              <VerifyRepair
                doc={doc}
                code={code}
                next={result.next}
                context={context ?? {}}
                apply={(data) => apply(result, data)}
              />
            ) : (
              <button
                type="button"
                data-testid="repair-confirm"
                className="ml-auto rounded-md bg-blue-700 px-4 py-2 font-medium text-white disabled:opacity-40"
                disabled={disabled || result.decision !== 'ok'}
                onClick={() => apply(result)}
              >
                {t('确认修复', 'Confirm repair')}
              </button>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
