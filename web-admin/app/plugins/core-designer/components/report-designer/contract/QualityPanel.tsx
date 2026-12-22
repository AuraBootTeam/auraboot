import {
  DynamicRepair,
  MeasureRepair,
  Difference,
  type Comparison,
  type Context,
} from './RepairResults';
import { RepairDesk } from './RepairDesk';
import type { Review } from './repairReview';
import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronRight, RefreshCw } from 'lucide-react';
import { request } from '../services/reportDesignerService';
import { useLabel, buttonClass } from './grid/GridSetup';
import { audit, compiledFinding, inputFinding, type Finding, type Result } from './quality';
import type { ReportDocument } from './report';
import type { PendingInput } from './draftBackup';
import type { Target, Label } from './inspection';

export function useQuality(
  doc: ReportDocument | undefined,
  code: string,
  input: PendingInput | undefined,
  online: boolean,
) {
  const t = useLabel();
  const language = t('中文', 'en');
  const label: Label = useMemo(() => (cn, en) => (language === 'en' ? en : cn), [language]);
  const [iteration, retry] = useState(0);
  const editing = !!input;
  const job = useMemo(
    () => ({ doc, code, online, iteration, editing }),
    [doc, code, online, iteration, editing],
  );
  const [reply, set] = useState<{ job: typeof job; result?: Result }>();
  useEffect(() => {
    if (!job.doc || !job.code.trim() || !job.online || job.editing) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await request<Result>(
          '/api/report-definitions/compile?code=' + encodeURIComponent(job.code),
          { method: 'POST', body: JSON.stringify(job.doc), signal: controller.signal },
        );
        if (!controller.signal.aborted) set({ job, result });
      } catch {
        if (!controller.signal.aborted) set({ job });
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [job]);
  const current = reply?.job === job ? reply : undefined;
  const local = useMemo(() => {
    if (!doc) return [];
    try {
      return audit(doc, label);
    } catch {
      return [
        {
          area: 'layout',
          where: label('报表', 'Report'),
          message: label(
            '无法检查当前结构，请重新编译。',
            'Cannot inspect layout. Recompile the report.',
          ),
        } as Finding,
      ];
    }
  }, [doc, label]);
  const items = useMemo(() => {
    const findings = [...local];
    if (!doc) return findings;
    if (input) {
      const error = inputFinding(doc, input, label);
      if (error) findings.unshift({ ...error, code: 'INPUT' });
    }
    if (current?.result?.diagnostic) {
      const issue = compiledFinding(doc, current.result, label);
      if (issue && !findings.some((f) => f.code === issue.code && f.where === issue.where))
        findings.push(issue);
    }
    return findings;
  }, [current, local, input, label, doc]);
  const errors = items.filter((i) => !i.warning).length;
  const ready = !!current?.result?.digest && !errors && !input;
  const status = input
    ? t('编辑中', 'Editing')
    : !online
      ? t('离线 · 仅本地检查', 'Offline · Local checks only')
      : !code.trim()
        ? t('请填写报表编码', 'Enter a report code')
        : !current
          ? t('正在检查…', 'Checking…')
          : !current.result
            ? t('检查失败，请重试', 'Check failed, retry')
            : ready
              ? t('检查通过', 'Checks passed')
              : t('发布受阻', 'Release blocked');
  return {
    items,
    errors,
    ready,
    status,
    retry: () => retry((n) => n + 1),
    result: current?.result,
  };
}

export function QualityPanel({
  quality: q,
  context,
  doc,
  code,
  rollback,
  locate,
  apply,
  disabled,
  editing,
  focusInput,
}: {
  context?: Context;
  quality: ReturnType<typeof useQuality>;
  locate: (target: Target, code?: string) => void;
  doc: ReportDocument;
  code: string;
  rollback?: () => void;
  apply: (result: Review) => void;
  disabled: boolean;
  editing: boolean;
  focusInput: (code: string) => void;
}) {
  const t = useLabel();
  const [receipt, save] = useState<{
    before: string;
    after: string;
    data: Comparison;
    key: string;
  }>();
  const key = JSON.stringify([code, context]);
  const current =
    receipt && !disabled && !editing && receipt.key === key ? JSON.stringify(doc) : undefined;
  const [proposal, open] = useState<{
    doc: ReportDocument;
    code: string;
    items: Finding[];
    id: number;
    key: string;
  }>();
  useEffect(() => {
    if (
      proposal &&
      (key !== proposal.key ||
        doc !== proposal.doc ||
        code !== proposal.code ||
        editing ||
        disabled)
    )
      open(undefined);
  }, [doc, code, editing, disabled, proposal, key]);
  const start = (items: Finding[]) =>
    open((old) => ({ doc, code, items, key, id: (old?.id ?? 0) + 1 }));
  const [filter, select] = useState('all');
  const [limit, show] = useState(20);
  const [query, search] = useState('');
  const areas = {
    formula: t('公式', 'Formulas'),
    binding: t('数据绑定', 'Bindings'),
    event: t('交互依赖', 'Interactions'),
    layout: t('布局', 'Layout'),
  };
  const visible = q.items.filter(
    (f) =>
      (filter === 'all' ||
        filter === f.area ||
        (filter === 'error' && !f.warning) ||
        (filter === 'warning' && f.warning)) &&
      (f.where + f.message).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const fixes = visible.filter((f) => f.fix && !f.fix.manual);
  return (
    <details
      data-testid="report-quality"
      className="min-w-0 rounded-lg border border-slate-200 bg-white text-sm"
    >
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 font-medium">
        {q.ready ? (
          <CheckCircle2 size={17} className="text-emerald-700" />
        ) : (
          <AlertCircle size={17} className={q.errors ? 'text-red-700' : 'text-slate-500'} />
        )}
        {t('实时诊断', 'Live diagnostics')}
        <span role="status" data-testid="quality-status" className="flex flex-wrap gap-2 text-xs">
          <span className={q.errors ? 'text-red-700' : 'text-slate-600'}>
            {t('错误 ', 'Errors ')}
            {q.errors}
          </span>
          <span className="text-amber-800">
            {t('提醒 ', 'Warnings ')}
            {q.items.length - q.errors}
          </span>
          <span>{q.status}</span>
        </span>
        <ChevronRight size={15} className="ml-auto" />
      </summary>
      <div className="space-y-2 border-t p-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            className={buttonClass}
            aria-label={t('诊断筛选', 'Filter diagnostics')}
            value={filter}
            onChange={(e) => {
              select(e.target.value);
              show(20);
            }}
          >
            {Object.entries({
              all: t('全部问题', 'All issues'),
              error: t('仅错误', 'Errors only'),
              warning: t('仅提醒', 'Warnings only'),
              ...areas,
            }).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <input
            type="search"
            className="min-w-0 rounded border px-2 py-1"
            placeholder={t('搜索位置或问题', 'Find issue or location')}
            aria-label={t('搜索诊断', 'Search diagnostics')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <button
            type="button"
            className={buttonClass + ' inline-flex items-center gap-1'}
            onClick={q.retry}
            disabled={disabled || editing}
          >
            <RefreshCw size={14} />
            {t('重新检查', 'Check again')}
          </button>
          {fixes.length > 1 && (
            <button
              type="button"
              disabled={disabled || editing}
              className={buttonClass}
              onClick={() => start(fixes)}
            >
              {t('批量预览安全修复', 'Review safe fixes')} · {fixes.length}
            </button>
          )}
        </div>
        {q.result?.digest && (
          <p className="text-xs text-slate-600">
            {t('编译计划', 'Compiled plan')} · {q.result.steps} {t('步骤', 'steps')} ·{' '}
            {q.result.edges} {t('依赖', 'dependencies')} · {q.result.stages} {t('阶段', 'stages')}
          </p>
        )}
        {!proposal && context && (
          <>
            <MeasureRepair doc={doc} disabled={disabled || editing} start={start} />
            {q.result?.digest && (
              <DynamicRepair doc={doc} disabled={disabled || editing} start={start} />
            )}
          </>
        )}
        {!proposal &&
          receipt &&
          current &&
          (current === receipt.before || current === receipt.after) && (
            <Difference
              data={receipt.data}
              side={current === receipt.before ? 'before' : 'after'}
            />
          )}
        {proposal &&
          proposal.key === key &&
          proposal.doc === doc &&
          proposal.code === code &&
          !editing &&
          !disabled && (
            <RepairDesk
              key={proposal.id}
              context={context}
              doc={doc}
              code={code}
              disabled={disabled}
              items={proposal.items}
              close={() => open(undefined)}
              locate={locate}
              apply={(r, data) => {
                save(
                  data
                    ? { before: JSON.stringify(doc), after: JSON.stringify(r.next), data, key }
                    : undefined,
                );
                open(undefined);
                apply(r);
              }}
            />
          )}
        {!proposal && rollback && (
          <div
            className="flex flex-wrap items-center gap-2 rounded border border-emerald-200 bg-emerald-50 p-2"
            data-testid="repair-receipt"
          >
            <span>
              {t(
                '已更新草稿。可回滚这组修改，保存后可通过历史恢复。',
                'Draft updated. Roll back this group or use history after saving.',
              )}
            </span>
            <button
              type="button"
              className={buttonClass}
              disabled={disabled || editing}
              data-testid="repair-rollback"
              onClick={rollback}
            >
              {t('回滚本次修复', 'Roll back repair')}
            </button>
          </div>
        )}
        <ul className="max-h-72 overflow-auto">
          {visible.slice(0, limit).map((f, i) => (
            <li
              data-testid="quality-issue"
              key={i}
              className="flex flex-wrap items-center gap-2 border-t py-2"
            >
              <span className={f.warning ? 'text-amber-800' : 'text-red-700'}>
                {f.warning ? t('提醒', 'Warning') : t('错误', 'Error')} · {areas[f.area]}
              </span>
              <strong>{f.where}</strong>
              <span className="min-w-0 flex-1 basis-52 break-words">{f.message}</span>
              {(f.target || f.code === 'INPUT') && (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={disabled || (editing && f.code !== 'INPUT')}
                  onClick={() => (f.target ? locate(f.target, f.code) : focusInput(f.code!))}
                >
                  {t('定位问题', 'Locate issue')}
                </button>
              )}
              {f.area === 'binding' && !f.fix && f.target && (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={disabled || editing}
                  onClick={() => start([f])}
                >
                  {t('检查替代绑定', 'Review replacement bindings')}
                </button>
              )}
              {f.fix && (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={disabled || editing}
                  onClick={() => start([f])}
                >
                  {t('预览修复', 'Preview fix')} · {f.fix.caption}
                </button>
              )}
            </li>
          ))}
        </ul>
        {visible.length > limit && (
          <button className={buttonClass} onClick={() => show((n) => n + 20)}>
            {t('查看更多', 'Show more')}
          </button>
        )}
        {!visible.length && (
          <p>
            {q.items.length
              ? t('没有匹配的问题', 'No matching issues')
              : q.ready
                ? t('未发现阻断发布的问题。', 'No release blockers found.')
                : q.status}
          </p>
        )}
        <p className="text-xs text-slate-500">
          {t(
            '自动检查不读取业务数据。发布前请按实际参数试算，修复可撤销。',
            'Checks do not read business rows. Run a trial with actual inputs before publishing. Fixes can be undone.',
          )}
        </p>
      </div>
    </details>
  );
}
