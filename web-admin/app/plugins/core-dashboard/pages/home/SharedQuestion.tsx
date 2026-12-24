import { useEffect, useRef, useState } from 'react';
import {
  buttonClass as btn,
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import {
  askShared,
  corrected,
  decode,
  period,
  skill,
  type Op,
  type Selection,
} from './questionPlan';
import type { Plan, Result } from './exploration';

type Suggestion = { proposal: string; tokens?: number };
const ops = ['sum', 'avg', 'count', 'min', 'max'] as const;
export function SharedQuestion({
  p,
  apply,
  clear,
}: {
  p: Plan;
  apply: (p: Plan, r: Result) => void;
  clear: () => void;
}) {
  const t = useLabel();
  const [question, type] = useState(''),
    [busy, lock] = useState(false),
    [issue, warn] = useState(''),
    [pending, review] = useState<Selection>(),
    [needsTime, clarify] = useState(false);
  const previous = useRef<Plan['ds']['filters'] | undefined>(undefined);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [p]);
  const fields = p.ds.fields;
  const names = fields.map((f) => f.label);
  const source = p.ds.source;
  const revision = JSON.stringify([source, fields]);
  useEffect(() => {
    review(undefined);
    warn('');
    previous.current = undefined;
  }, [revision]);
  if (source.kind !== 'shared') return null;
  function manual() {
    let range;
    let required = issue === 'PERIOD';
    try {
      range = period(question);
    } catch {
      required = true;
    }
    clarify(required || !!range);
    review({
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
    if (pending) review({ ...pending, ...update });
    warn('');
  }
  async function operate(confirm: boolean) {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    lock(true);
    warn('');
    clear();
    try {
      if (confirm && pending) {
        const next = corrected(p, pending, previous.current);
        const data = await askShared(next, controller.signal);
        if (!controller.signal.aborted) {
          if (pending.from) previous.current = next.ds.filters.slice(-2);
          review(undefined);
          apply(next, data);
        }
      } else {
        review(undefined);
        const r = await skill<Suggestion>(
          { action: 'interpret', question, choices: names },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const { selected, clarify: required } = decode(p, question, r.proposal);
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
      <div className="flex gap-2">
        <input
          data-testid="shared-input"
          className={input + ' min-w-0 flex-1'}
          maxLength={500}
          aria-label={t('输入数据问题', 'Data question')}
          placeholder={t('例如：上月各区域的金额合计', 'Example: total sales by region last month')}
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
                    '未执行，请重试或检查共享版本、字段及读取权限。',
                    'Retry or check the shared version, fields and access.',
                  )}
        </p>
      )}
      {!pending && (issue === 'CLARIFY' || issue === 'PERIOD') && (
        <button type="button" className={btn} onClick={manual}>
          {t('手动指定口径', 'Specify manually')}
        </button>
      )}
      {pending && (
        <div data-testid="shared-review" className="space-y-3">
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
                <input
                  type="date"
                  className={input + ' w-full'}
                  data-testid={'ask-' + key}
                  value={pending[key]}
                  onChange={(e) => patch({ [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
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
