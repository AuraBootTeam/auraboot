import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Gauge, ListChecks, SlidersHorizontal } from 'lucide-react';
import { request } from '../services/reportDesignerService';
import { useLabel, buttonClass as btn, inputClass as input } from './grid/GridSetup';
import { usePermission } from '~/contexts/AuthContext';
import {
  advice,
  validRule,
  type Audit,
  type PolicyRule,
  type Settings,
  type Metric,
} from './diagnostics';
import type { ReportDocument } from './report';
import { submitValues, type Values } from './panel/engine';

const api = '/api/report-definitions/quality';
const primary =
  'rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50';
type Summary = { pid: string; title: string; version: number };
type Props = { doc: ReportDocument; params: Values; code: string; disabled: boolean };

export function AuditPanel(props: Props) {
  const t = useLabel();
  const [open, set] = useState(false);
  return (
    <details
      className="min-w-0 rounded-lg border border-slate-200 bg-white text-sm"
      data-testid="audit-panel"
      onToggle={(e) => set(e.currentTarget.open)}
    >
      <summary className="cursor-pointer px-3 py-2 font-medium">
        <Activity size={16} className="mr-2 inline text-blue-700" />
        {t('数据质量与性能', 'Data quality and performance')}
      </summary>
      {open && <Workspace {...props} />}
    </details>
  );
}

function Workspace({ doc, params, code, disabled }: Props) {
  const t = useLabel();
  const [settings, configure] = useState<Settings>();
  const [tab, show] = useState<'draft' | 'batch' | 'rules'>('draft');
  const [list, setList] = useState<Summary[]>([]);
  const [selected, choose] = useState<string[]>([]);
  const [query, search] = useState('');
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [epoch, refresh] = useState(0);
  const [results, set] = useState<Audit[]>([]);
  const [useInputs, toggle] = useState(false);
  const args = JSON.stringify(submitValues(params, doc.panel));
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fail(false);
    void request<Settings>(api + '/rules', { signal: controller.signal })
      .then((s) => {
        if (!controller.signal.aborted) configure(s);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [epoch]);
  useEffect(() => {
    if (tab !== 'batch') return;
    const controller = new AbortController();
    void request<Summary[]>('/api/report-definitions', { signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setList(rows);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [tab, epoch]);
  useEffect(() => {
    set([]);
    wait(false);
    return () => pending.current?.abort();
  }, [doc, code, args, tab, selected, useInputs, settings]);
  async function run() {
    const controller = new AbortController();
    pending.current = controller;
    wait(true);
    fail(false);
    set([]);
    try {
      const post = { method: 'POST', signal: controller.signal };
      const rows =
        tab === 'draft'
          ? [
              await request<Audit>(api + '/inspect', {
                ...post,
                body: JSON.stringify({ code, dsl: doc, parameters: JSON.parse(args) }),
              }),
            ]
          : await request<Audit[]>(api + '/batch', {
              ...post,
              body: JSON.stringify({
                pids: selected,
                parameters: useInputs ? JSON.parse(args) : {},
              }),
            });
      if (!controller.signal.aborted) set(rows);
    } catch {
      if (!controller.signal.aborted) fail(true);
    } finally {
      if (!controller.signal.aborted) wait(false);
    }
  }
  const matching = list.filter((x) => x.title?.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="space-y-3 border-t p-3">
      <div className="flex flex-wrap items-center gap-2">
        {(['draft', 'batch', 'rules'] as const).map((id, i) => {
          const Icon = [Gauge, ListChecks, SlidersHorizontal][i];
          return (
            <button
              type="button"
              key={id}
              className={
                btn +
                ' inline-flex items-center gap-1 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-800'
              }
              aria-pressed={id === tab}
              onClick={() => {
                show(id);
                fail(false);
              }}
            >
              <Icon size={15} />
              {
                [
                  t('当前稿', 'Draft'),
                  t('批量巡检', 'Batch inspection'),
                  t('检查规则', 'Check rules'),
                ][i]
              }
            </button>
          );
        })}
        {settings && (
          <span className="text-xs text-slate-600">
            {settings.editable
              ? t('企业规则版本 ', 'Policy revision ') + settings.policy.revision
              : t('内置规则', 'Built-in rules')}
          </span>
        )}
      </div>
      {tab === 'rules' ? (
        settings && <Rules settings={settings} saved={configure} />
      ) : (
        <>
          {tab === 'batch' ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className={input}
                  type="search"
                  aria-label={t('查找巡检报表', 'Find reports')}
                  placeholder={t('按标题查找', 'Search by title')}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <span>{selected.length} / 8</span>
                <button type="button" className={btn} onClick={() => choose([])}>
                  {t('清空选择', 'Clear selection')}
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={useInputs}
                    onChange={(e) => toggle(e.target.checked)}
                  />{' '}
                  {t(
                    '使用当前参数，默认采用各报表默认值',
                    'Use current inputs instead of report defaults',
                  )}
                </label>
              </div>
              <div className="grid max-h-44 gap-1 overflow-y-auto rounded border p-2 md:grid-cols-2">
                {matching.map((x) => (
                  <label key={x.pid} className="flex min-w-0 items-center gap-2 p-1">
                    <input
                      type="checkbox"
                      checked={selected.includes(x.pid)}
                      disabled={!selected.includes(x.pid) && selected.length >= 8}
                      onChange={(e) =>
                        choose(
                          e.target.checked
                            ? [...selected, x.pid]
                            : selected.filter((id) => id !== x.pid),
                        )
                      }
                    />
                    <span className="truncate">
                      {x.title} · v{x.version}
                    </span>
                  </label>
                ))}
                {!matching.length && t('没有匹配的报表', 'No matching reports')}
              </div>
            </>
          ) : (
            <p className="text-slate-600">
              {t(
                '按试算参数读取当前有权查看的数据。计划成本为数据库估算值，耗时来自实际读取。',
                'Uses current trial inputs and access rights. Costs are estimates and read times are measured.',
              )}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-testid="run-audit"
              className={primary}
              disabled={
                busy ||
                !settings ||
                (tab === 'draft'
                  ? disabled || !code.trim()
                  : !selected.length || (useInputs && disabled))
              }
              onClick={() => void run()}
            >
              {busy
                ? t('检查中…', 'Running…')
                : tab === 'draft'
                  ? t('检查当前数据', 'Inspect current data')
                  : t('开始巡检', 'Run inspection')}
            </button>
            {results.length > 0 && (
              <span role="status">
                {t('已检查 ', 'Checked ')}
                {results.length} · {t('阻断 ', 'Blocked ')}
                {results.filter((r) => r.assessment?.blocked).length} · {t('失败 ', 'Failed ')}
                {results.filter((r) => r.failure).length}
              </span>
            )}
          </div>
          {results.map((a, i) => (
            <Result
              key={a.pid ?? i}
              item={a}
              name={list.find((x) => x.pid === a.pid)?.title}
              batch={tab === 'batch'}
            />
          ))}
        </>
      )}
      {error && (
        <p role="alert">
          {t(
            '未完成检查，请核对参数、数据权限及服务状态。',
            'Check parameters, access and service availability.',
          )}{' '}
          <button className={btn} onClick={() => refresh((x) => x + 1)}>
            {t('刷新配置', 'Reload configuration')}
          </button>
        </p>
      )}
    </div>
  );
}

function Result({ item: a, name, batch }: { item: Audit; name?: string; batch: boolean }) {
  const t = useLabel(),
    assessment = a.assessment;
  const stats = useMemo(
    () =>
      a.reads.reduce(
        (n, r) => ({ rows: n.rows + r.rows, missing: n.missing + r.missing, ms: n.ms + r.millis }),
        { rows: 0, missing: 0, ms: 0 },
      ),
    [a],
  );
  return (
    <details open={!batch} data-testid="audit-result" className="min-w-0 rounded-lg border">
      <summary className="cursor-pointer p-3">
        <strong>{a.title || name || t('报表', 'Report')}</strong>
        {batch && !!a.revision ? ' · v' + a.revision : ''}
        {assessment ? (
          <span className={assessment.blocked ? 'text-red-700' : 'text-blue-800'}>
            {' '}
            · {t('评分 ', 'Score ')}
            {assessment.score}/100 ·{' '}
            {assessment.blocked ? t('阻断运行', 'Run blocked') : t('未阻断', 'Not blocked')} ·{' '}
            {stats.rows} {t('行', 'rows')} · {stats.ms} ms
          </span>
        ) : (
          <span className="text-red-800">
            {' '}
            ·{' '}
            {a.failure === 'BUDGET'
              ? t('超过时间预算，缩小批次', 'Time budget reached')
              : t('检查失败，请核对参数或权限', 'Check failed. Verify inputs and access.')}
          </span>
        )}
      </summary>
      {assessment && (
        <div className="space-y-2 px-3 pb-3">
          <p className="text-xs text-slate-600">
            {t('规则版本 ', 'Policy revision ')}
            {a.policyRevision} ·{' '}
            {t(
              '读取行数按工作表和期间累计，重复键仅供核对。',
              'Rows count each sheet and period. Repeated keys may be valid.',
            )}
          </p>
          {!a.reads.length && (
            <p>
              {t(
                '本次未读取数据集，评分仅反映已执行的检查。',
                'No dataset reads. Score covers executed checks only.',
              )}
            </p>
          )}
          {a.reads.map((r, i) => (
            <section
              key={i}
              data-testid="audit-read"
              className="space-y-2 rounded-md bg-slate-50 p-3"
            >
              <div className="flex flex-wrap gap-2">
                <strong>
                  {r.sheet} {t('数据集 ', 'Dataset ')}
                  {r.dataset}
                </strong>
                {r.history && t('历史期', 'Prior period')} · {r.millis} ms
              </div>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                {[
                  t('读取行', 'Rows read'),
                  t('参与计算', 'Rows used'),
                  t('含缺失值', 'Missing values'),
                  t('分组键重复', 'Repeated keys'),
                ].map((title, j) => (
                  <div className="rounded border bg-white px-3 py-2" key={title}>
                    <div className="text-xs text-slate-600">{title}</div>
                    <strong className="tabular-nums">
                      {[r.scanned, r.rows, r.missing, r.repeated][j]}
                    </strong>
                  </div>
                ))}
              </div>
              {r.plan.length ? (
                <details data-testid="audit-plan">
                  <summary className="cursor-pointer text-blue-800">
                    {t('数据库执行计划', 'Database plan')} · {t('估算成本 ', 'Estimated cost ')}
                    {r.plan[0].cost}
                  </summary>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs whitespace-nowrap">
                      <thead>
                        <tr>
                          <th>{t('算子', 'Operator')}</th>
                          <th>{t('估算行数', 'Plan rows')}</th>
                          <th>{t('累计成本', 'Total cost')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.plan.map((node, n) => (
                          <tr className="border-t" key={n}>
                            <td className="py-1" style={{ paddingLeft: node.depth * 14 }}>
                              {node.depth ? '↳ ' : ''}
                              {node.kind}
                            </td>
                            <td>{node.rows}</td>
                            <td>{node.cost}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ) : (
                <p className="text-xs">
                  {r.unavailable
                    ? t('未取得计划，请检查数据库支持。', 'Could not obtain a database plan.')
                    : t('此读取无可展示计划。', 'No plan for this read.')}
                </p>
              )}
              {assessment.issues
                .filter((x) => x.read === i)
                .map((x, j) => (
                  <p
                    data-testid="audit-advice"
                    key={j}
                    className={x.blocking ? 'text-red-800' : 'text-amber-900'}
                  >
                    {x.deduction > 0 ? '−' + x.deduction + ' · ' : ''}
                    {x.rule || advice(x.kind, t)}
                  </p>
                ))}
            </section>
          ))}
        </div>
      )}
    </details>
  );
}

function Rules({ settings, saved }: { settings: Settings; saved: (next: Settings) => void }) {
  const t = useLabel();
  const canEdit = usePermission('report.publication.review') && settings.editable;
  const [rules, set] = useState(settings.policy.rules);
  const [busy, wait] = useState(false),
    [error, fail] = useState(false);
  useEffect(() => set(settings.policy.rules), [settings]);
  const metric: Record<Metric, string> = {
    ROWS: t('参与计算行数', 'Rows used'),
    MISSING: t('缺失行数', 'Missing rows'),
    REPEATED: t('重复键行数', 'Repeated keys'),
    MILLIS: t('读取毫秒', 'Read milliseconds'),
    COST: t('计划成本', 'Plan cost'),
    SCANNED: t('读取行数', 'Rows read'),
  };
  function change(index: number, next: Partial<PolicyRule>) {
    set(rules.map((x, i) => (i === index ? { ...x, ...next } : x)));
  }
  async function save() {
    wait(true);
    fail(false);
    try {
      saved(
        await request<Settings>(api + '/rules', {
          method: 'PUT',
          body: JSON.stringify({ revision: settings.policy.revision, rules }),
        }),
      );
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="space-y-3">
      <p>
        {t(
          '满分 100，每次读取分别计分，最低为 0。当前期空结果扣 15，缺失扣 8，读取达到 500 毫秒扣 8。低返回比例扣 5，大排序扣 3，高成本嵌套循环扣 5。',
          'Start at 100, deduct per read down to zero. Empty current reads cost 15, missing rows 8, reads ≥500 ms 8, low yield 5, large sorts 3 and costly loops 5.',
        )}
      </p>
      {settings.editable && (
        <>
          <p>
            {t(
              '规则对当前租户和环境生效。阻断规则会拒绝新的运行，不改变已封存快照。计划成本仅在有计划时评价。',
              'Applies to this tenant and environment. Blocking rules reject new runs and preserve existing snapshots. Cost requires a plan.',
            )}
          </p>
          <fieldset disabled={busy || !canEdit} className="space-y-3">
            {rules.map((r, i) => (
              <div
                key={i}
                data-testid="quality-rule"
                className="flex flex-wrap items-end gap-2 rounded-lg bg-slate-50 p-3"
              >
                <label>
                  {t('规则名称', 'Rule name')}
                  <input
                    className={input}
                    value={r.name}
                    maxLength={60}
                    onChange={(e) => change(i, { name: e.target.value })}
                  />
                </label>
                <label>
                  {t('模式', 'Mode')}
                  <select
                    className={input}
                    value={r.scope}
                    onChange={(e) => change(i, { scope: e.target.value as PolicyRule['scope'] })}
                  >
                    <option value="all">{t('全部', 'All')}</option>
                    <option value="block">Block</option>
                    <option value="cellGrid">CellGrid</option>
                  </select>
                </label>
                <label>
                  {t('检查指标', 'Metric')}
                  <select
                    className={input}
                    value={r.metric}
                    onChange={(e) =>
                      change(i, { metric: e.target.value as Metric, blocking: false })
                    }
                  >
                    {Object.entries(metric).map(([key, name]) => (
                      <option value={key} key={key}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('比较', 'Compare')}
                  <select
                    className={input}
                    value={r.comparison}
                    onChange={(e) =>
                      change(i, { comparison: e.target.value as PolicyRule['comparison'] })
                    }
                  >
                    <option value="ABOVE">{t('大于', 'Above')}</option>
                    <option value="BELOW">{t('小于', 'Below')}</option>
                  </select>
                </label>
                <label>
                  {t('阈值', 'Threshold')}
                  <input
                    className={input + ' w-24'}
                    type="number"
                    min={0}
                    value={Number.isFinite(r.threshold) ? r.threshold : ''}
                    onChange={(e) => change(i, { threshold: e.target.valueAsNumber })}
                  />
                </label>
                <label>
                  {t('扣分', 'Deduction')}
                  <input
                    className={input + ' w-20'}
                    type="number"
                    min={1}
                    max={100}
                    value={Number.isFinite(r.penalty) ? r.penalty : ''}
                    onChange={(e) => change(i, { penalty: e.target.valueAsNumber })}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    disabled={['MILLIS', 'COST'].includes(r.metric)}
                    checked={r.blocking}
                    onChange={(e) => change(i, { blocking: e.target.checked })}
                  />{' '}
                  {t('阻断运行', 'Block runs')}
                </label>
                <button
                  type="button"
                  className={btn}
                  onClick={() => set(rules.filter((_, j) => i !== j))}
                >
                  {t('移除规则', 'Remove rule')}
                </button>
              </div>
            ))}
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={btn}
                  disabled={rules.length >= 20}
                  onClick={() =>
                    set([
                      ...rules,
                      {
                        name: '',
                        scope: 'all',
                        metric: 'MISSING',
                        comparison: 'ABOVE',
                        threshold: 0,
                        penalty: 10,
                        blocking: false,
                      },
                    ])
                  }
                >
                  {t('添加检查规则', 'Add quality rule')}
                </button>
                <button
                  type="button"
                  className={primary}
                  disabled={
                    !rules.every(validRule) ||
                    JSON.stringify(rules) === JSON.stringify(settings.policy.rules)
                  }
                  onClick={() => void save()}
                >
                  {t('保存检查规则', 'Save quality rules')}
                </button>
              </div>
            )}
          </fieldset>
          {error && (
            <p role="alert">
              {t(
                '保存失败，请重新打开面板核对最新版本和权限。',
                'Reopen the panel to check the latest revision and permissions.',
              )}
            </p>
          )}
        </>
      )}
    </div>
  );
}
