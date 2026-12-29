import { ReportDateInput } from '~/plugins/core-designer/components/report-designer/contract/ReportDateInput';
import { useEffect, useRef, useState } from 'react';
import {
  buttonClass as btn,
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { askShared, corrected, period, skill, type Op, type Selection } from './questionPlan';
import { resolveTerms, reviewProposal, type Term } from './businessTerms';
import { GuidedQuestion, why } from './GuidedQuestion';
import { Pulse } from './BusinessPulse';
import { refine } from './analysisDialog';
import type { Plan, Result } from './exploration';

type Suggestion = { proposal: string; tokens?: number };
const ops = ['sum', 'avg', 'count', 'min', 'max'] as const;
export function SharedQuestion({
  p,
  result,
  apply,
  clear,
}: {
  p: Plan;
  result?: Result;
  apply: (p: Plan, r: Result) => void;
  clear: () => void;
}) {
  const t = useLabel();
  const [question, type] = useState(''),
    [busy, lock] = useState(false),
    [issue, warn] = useState(''),
    [pending, review] = useState<Selection>(),
    [needsTime, clarify] = useState(false);
  const prompt = useRef<HTMLInputElement>(null);
  const [explanation, reason] = useState(false);
  const [confirmedPlan, confirmPlan] = useState<Plan>();
  const [answer, answered] = useState<Result>();
  const [history, remember] = useState<{ question: string; selection: Selection }[]>([]);
  const [follow, continueFrom] = useState(false);
  const [terms, setTerms] = useState<Term[]>([]);
  const [alias, nameAlias] = useState('');
  const [target, bind] = useState('');
  const [trace, explain] = useState('');
  const previous = useRef<Plan['ds']['filters'] | undefined>(undefined);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [p]);
  const fields = p.ds.fields;
  const names = fields.map((f) => f.label);
  const source = p.ds.source;
  const revision = JSON.stringify([
    source.kind === 'shared' ? [source.code, source.version] : source.kind,
    fields.map((f) => [f.id, f.label, f.type]),
  ]);
  useEffect(() => {
    review(undefined);
    warn('');
    previous.current = undefined;
    remember([]);
    confirmPlan(undefined);
    reason(false);
    setTerms([]);
    bind('');
    nameAlias('');
    explain('');
    continueFrom(false);
  }, [revision]);
  if (source.kind !== 'shared') return null;
  function manual() {
    explain(t('手动指定', 'Manual selection'));
    let range;
    let required = issue === 'PERIOD';
    try {
      range = period(question);
    } catch {
      required = true;
    }
    clarify(required || !!range);
    review({
      restrict: follow ? history.at(-1)?.selection.restrict : undefined,
      axis: '',
      op: 'sum',
      field: '',
      date: '',
      from: range?.from ?? '',
      until: range?.until ?? '',
    });
    warn('');
  }
  const options = fields.map((f, i) => (
    <option key={f.id} value={f.id}>
      {f.label}
      {names.filter((n) => n === f.label).length > 1
        ? ' · ' + t('第', 'Column ') + (i + 1) + t('列', '')
        : ''}
    </option>
  ));
  function patch(update: Partial<Selection>) {
    if (pending) {
      explain(t('手动调整 · 请复核', 'Manually edited · review required'));
      review({ ...pending, ...update });
    }
    warn('');
  }
  async function operate(confirm: boolean) {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    lock(true);
    reason(false);
    warn('');
    clear();
    try {
      if (confirm && pending) {
        const confirmed = follow
          ? pending
          : { ...pending, clearPeriod: !pending.from, clearRestriction: !pending.restrict };
        const next = corrected(p, confirmed, previous.current);
        const data = await askShared(next, controller.signal);
        if (!controller.signal.aborted) {
          const count = (pending.from ? 2 : 0) + (pending.restrict ? 1 : 0);
          previous.current = count ? next.ds.filters.slice(-count) : undefined;
          review(undefined);
          remember((old) => [...old.slice(-7), { question, selection: pending }]);
          continueFrom(true);
          confirmPlan(next);
          answered(data);
          apply(next, data);
        }
      } else {
        review(undefined);
        const prior = follow ? history.at(-1)?.selection : undefined;
        if (why(question)) {
          if (!prior || !confirmedPlan || JSON.stringify(p) !== JSON.stringify(confirmedPlan))
            throw Error('CLARIFY');
          const checked = await askShared(p, controller.signal);
          if (!controller.signal.aborted) {
            answered(checked);
            reason(true);
            apply(p, checked);
          }
          return;
        }
        const resolved = resolveTerms(p, question, terms);
        const summary = resolved.used.map(([a, b]) => a + ' → ' + b).join(' · ');
        const edit = refine(p, resolved.question, prior);
        if (edit) {
          explain(t('按明确条件解析', 'Explicit conditions') + ' ' + summary);
          review(edit);
          clarify(!!edit.from);
          return;
        }
        const r = await skill<Suggestion>(
          {
            action: 'interpret',
            question: prior
              ? [
                  resolved.question,
                  t('上轮已确认分组与指标', 'Previous group and metric'),
                  fields.find((f) => f.id === prior.axis)?.label,
                  prior.op,
                  fields.find((f) => f.id === prior.field)?.label ?? '*',
                ]
                  .join(' ')
                  .slice(0, 500)
              : resolved.question,
            choices: names,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const {
          selected,
          clarify: required,
          adjusted,
        } = reviewProposal(p, resolved.question, r.proposal);
        explain(
          (adjusted
            ? t('已按字段与问题纠正模型建议', 'Model suggestion corrected against the question')
            : t('模型建议 · 请复核', 'Model suggestion · review required')) +
            ' ' +
            summary,
        );
        if (prior) {
          selected.restrict = prior.restrict;
          if (!selected.from && prior.from)
            Object.assign(selected, { date: prior.date, from: prior.from, until: prior.until });
        }
        review(selected);
        clarify(required || !!selected.from);
      }
    } catch (e) {
      if (!controller.signal.aborted) warn(e instanceof Error ? e.message : '');
    } finally {
      if (active.current === controller) lock(false);
    }
  }
  return (
    <fieldset
      data-testid="shared-question"
      disabled={busy}
      className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/40 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{t('共享问数', 'Ask about this dataset')}</strong>
        <span>
          {source.code} · v{source.version} · {t('按当前权限计算', 'Current access')}
        </span>
      </div>
      <details>
        <summary className="cursor-pointer">
          {t('业务术语与追问示例', 'Terms and follow-up examples')}
        </summary>
        <p>
          {t(
            '本次会话有效。可追问「只看区域=North」「清除筛选」「不限时间」「取消排名」。',
            'Session only. Try 只看区域=North, 清除筛选, 不限时间 or 取消排名.',
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            className={input + ' w-28'}
            aria-label={t('业务术语', 'Business term')}
            placeholder={t('例如回款额', 'Alias')}
            maxLength={32}
            value={alias}
            onChange={(e) => nameAlias(e.target.value)}
          />
          <select
            className={input}
            aria-label={t('术语对应字段', 'Term field')}
            value={target}
            onChange={(e) => bind(e.target.value)}
          >
            <option value="">{t('选择字段', 'Choose field')}</option>
            {options}
          </select>
          <button
            className={btn}
            type="button"
            disabled={
              !target ||
              !alias.trim() ||
              terms.length >= 30 ||
              terms.some((x) => x.name === alias.trim())
            }
            onClick={() => {
              setTerms([...terms, { name: alias.trim(), field: target }]);
              nameAlias('');
              review(undefined);
            }}
          >
            {t('添加术语', 'Add term')}
          </button>
        </div>
        {terms.map((term) => (
          <button
            type="button"
            key={term.name}
            className={btn}
            onClick={() => {
              setTerms(terms.filter((x) => x !== term));
              review(undefined);
            }}
          >
            {term.name} → {fields.find((f) => f.id === term.field)?.label} ×
          </button>
        ))}
      </details>
      {history.length > 0 && (
        <div className="space-y-1">
          {result && answer === result && (
            <div className="space-y-2 rounded-xl border p-3">
              <strong>{history.at(-1)?.question}</strong> · {t('共享数据集', 'Shared data')} v
              {source.version}
              <Pulse p={p} data={result} />
              <GuidedQuestion
                p={p}
                result={result}
                show={explanation}
                ask={(q) => {
                  continueFrom(true);
                  review(undefined);
                  warn('');
                  type(q);
                  prompt.current?.focus();
                }}
              />
              <div className="flex flex-wrap gap-2">
                {['取消排名', '不限时间', '清除筛选'].map((q, i) => (
                  <button
                    type="button"
                    key={q}
                    className={btn}
                    disabled={busy}
                    onClick={() => {
                      continueFrom(true);
                      review(undefined);
                      warn('');
                      type(q);
                      prompt.current?.focus();
                    }}
                  >
                    {t(q, ['Remove ranking', 'Any time', 'Clear filter'][i])}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label>
            <input
              type="checkbox"
              checked={follow}
              onChange={(e) => {
                continueFrom(e.target.checked);
                review(undefined);
                warn('');
              }}
            />{' '}
            {t('追问上一轮，沿用已确认口径', 'Follow up with last confirmed settings')}
          </label>
          <details>
            <summary className="cursor-pointer">
              {t('最近问数 · 重新核对', 'Recent questions · review again')} ({history.length})
            </summary>
            {history.map(({ question: q, selection: s }, i) => (
              <button
                className={btn + ' block'}
                type="button"
                key={i}
                onClick={() => {
                  type(q);
                  explain(t('历史口径', 'Previous settings'));
                  review(s);
                  clarify(!!s.from);
                  warn('');
                  clear();
                }}
              >
                {q} · {fields.find((f) => f.id === s.axis)?.label} · {s.op.toUpperCase()}{' '}
                {fields.find((f) => f.id === s.field)?.label ?? '*'} {s.from} {s.until}
              </button>
            ))}
          </details>
        </div>
      )}
      <div className="flex gap-2">
        <input
          data-testid="shared-input"
          className={input + ' min-w-0 flex-1'}
          maxLength={500}
          aria-label={t('输入数据问题', 'Data question')}
          placeholder={t('例如：上月各区域的金额合计', 'Example: total sales by region last month')}
          ref={prompt}
          value={question}
          onChange={(e) => {
            type(e.target.value);
            review(undefined);
            warn('');
            clear();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && question.trim()) {
              e.preventDefault();
              void operate(false);
            }
          }}
        />
        <button
          type="button"
          className={btn}
          onClick={() => operate(false)}
          disabled={!question.trim()}
        >
          {busy ? t('处理中…', 'Working…') : t('提问', 'Ask')}
        </button>
      </div>
      {issue && (
        <p role="alert">
          {issue === 'DENY'
            ? t('无法处理这个请求。', 'Request denied.')
            : issue === 'CLARIFY'
              ? t(
                  '请明确分组和指标，同名字段请在下方手动选择。',
                  'Clarify the group and metric. Select duplicate labels manually.',
                )
              : issue === 'PERIOD'
                ? t(
                    '请明确日期范围，按月数据须从月初到下一月初。',
                    'Specify the date range. Monthly fields require whole months.',
                  )
                : t(
                    '未生成可确认的口径。请明确分组、指标和算法，例如“按区域金额合计，降序取前1名”，或手动指定口径。',
                    'Specify the group, metric and aggregation or choose them manually.',
                  )}
        </p>
      )}
      {!pending && issue && issue !== 'DENY' && (
        <button type="button" className={btn} onClick={manual}>
          {t('手动指定口径', 'Specify manually')}
        </button>
      )}
      {pending && (
        <div data-testid="shared-review" className="space-y-3">
          <p className="font-medium">{trace}</p>
          {!follow && !!previous.current?.length && (
            <p>
              {t(
                '新问题将替换上次问数的时间与等值筛选。',
                'A new question replaces the last question range and equality filter.',
              )}
            </p>
          )}
          {pending.restrict && (
            <p>
              {t('限定', 'Restrict')} ·{' '}
              {fields.find((f) => f.id === pending.restrict?.field)?.label} ={' '}
              {pending.restrict.value}
            </p>
          )}
          {pending.clearRestriction && (
            <p>{t('移除问数追加的等值筛选', 'Remove the last question equality filter')}</p>
          )}
          <p>
            {t(
              '确认后替换当前分组与指标，新时间段替换上次问数范围，保留其他筛选。仅执行下列条件，不自动添加地区等值筛选。',
              'New dates replace the last suggested range. Other filters stay. No implicit value filters.',
            )}
          </p>
          {p.ds.filters.map((f, i) => (
            <p key={i}>
              {t('当前筛选', 'Current filter')} · {fields.find((x) => x.id === f.field)?.label}{' '}
              {
                { eq: '=', gt: '>', ge: '≥', lt: '<', le: '≤', ne: '≠' }[
                  f.operator as 'eq' | 'gt' | 'ge' | 'lt' | 'le' | 'ne'
                ]
              }{' '}
              {String('value' in f.value ? f.value.value : '')}
            </p>
          ))}
          <p>
            {t(
              '记录数统计共享加工后的行数，可能与原始订单笔数不同。',
              'Counts refer to processed rows and may differ from original orders.',
            )}
          </p>
          <p data-testid="ask-scope">
            {pending.op === 'count'
              ? pending.field
                ? t('非空计数', 'Non-null count')
                : t('加工后行数', 'Processed rows')
              : {
                  sum: t('合计', 'Sum'),
                  avg: t('平均', 'Mean'),
                  min: t('最小', 'Min'),
                  max: t('最大', 'Max'),
                }[pending.op]}{' '}
            {fields.find((f) => f.id === pending.field)?.label}
            {needsTime && (
              <span>
                {' '}
                · {pending.from || '?'} ≤{' '}
                {fields.find((f) => f.id === pending.date)?.label ?? t('日期', 'Date')} &lt;{' '}
                {pending.until || '?'}
              </span>
            )}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <label>
              {t('指标排序', 'Metric order')}
              <select
                data-testid="ask-sort"
                className={input + ' w-full'}
                value={pending.sort ?? p.sort}
                onChange={(e) => patch({ sort: e.target.value as Plan['sort'] })}
              >
                <option value="source">
                  {(pending.top ?? p.top)
                    ? t('默认降序', 'Default descending')
                    : t('原序', 'Source')}
                </option>
                <option value="desc">{t('降序', 'Descending')}</option>
                <option value="asc">{t('升序', 'Ascending')}</option>
              </select>
            </label>
            <label>
              Top N
              <input
                data-testid="ask-top"
                className={input + ' w-full'}
                type="number"
                min={0}
                max={10000}
                value={(pending.top ?? p.top) || ''}
                onChange={(e) => patch({ top: Number(e.target.value) })}
              />
            </label>
            <label>
              {t('分组', 'Group')}
              <select
                data-testid="ask-axis"
                className={input + ' w-full'}
                value={pending.axis}
                onChange={(e) => patch({ axis: e.target.value })}
              >
                <option value="" disabled>
                  {t('请选择', 'Select')}
                </option>
                {options}
              </select>
            </label>
            <label>
              {t('口径', 'Aggregation')}
              <select
                data-testid="ask-op"
                className={input + ' w-full'}
                value={pending.op}
                onChange={(e) => patch({ op: e.target.value as Op })}
              >
                {ops.map((op, i) => (
                  <option key={op} value={op}>
                    {
                      [
                        t('合计', 'Sum'),
                        t('平均', 'Mean'),
                        t('计数', 'Count'),
                        t('最小', 'Min'),
                        t('最大', 'Max'),
                      ][i]
                    }
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('指标字段', 'Metric')}
              <select
                data-testid="ask-field"
                className={input + ' w-full'}
                value={pending.field}
                onChange={(e) => patch({ field: e.target.value })}
              >
                <option value="">{t('记录数', 'Rows')}</option>
                {options}
              </select>
            </label>
            <label>
              {t('时间字段', 'Time field')}
              <select
                data-testid="ask-date"
                className={input + ' w-full'}
                value={pending.date}
                onChange={(e) => patch({ date: e.target.value })}
              >
                <option value="">{t('未指定', 'Unset')}</option>
                {options.filter((_, i) => ['string', 'date'].includes(fields[i].type))}
              </select>
            </label>
            {(['from', 'until'] as const).map((key) => (
              <label key={key}>
                {key === 'from'
                  ? t('开始（含）', 'Start (inclusive)')
                  : t('截止（不含）', 'End (exclusive)')}
                <ReportDateInput
                  type="date"
                  className={input + ' w-full'}
                  data-testid={'ask-' + key}
                  value={pending[key]}
                  onChange={(e) => patch({ [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          {previous.current?.some((f) => f.operator === 'ge') && (
            <button
              type="button"
              className={btn}
              onClick={() => {
                patch({ from: '', until: '', date: '', clearPeriod: true });
                clarify(false);
              }}
            >
              {t('移除上轮问数时间范围', 'Remove prior question range')}
            </button>
          )}
          {pending.clearPeriod && !pending.from && (
            <p>
              {t(
                '仅清除未更改的上轮时间范围，保留个人筛选。',
                'Only the unchanged prior range will be removed. Personal filters remain.',
              )}
            </p>
          )}
          {needsTime && (
            <p role="alert">
              {t(
                '请核对时间字段与起止日，结束日不包含在内。',
                'Verify the time field and exclusive end date.',
              )}
            </p>
          )}
          <button
            className={btn}
            type="button"
            data-testid="ask-confirm"
            disabled={
              !pending.axis ||
              (!pending.field && pending.op !== 'count') ||
              (needsTime && (!pending.from || !pending.until || !pending.date))
            }
            onClick={() => operate(true)}
          >
            {needsTime
              ? t('确认时间并查询', 'Confirm range and run')
              : t('确认并查询', 'Confirm and run')}
          </button>
          <button type="button" className={btn} onClick={() => review(undefined)}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      )}
    </fieldset>
  );
}
