import { DocumentLink } from '~/plugins/core-designer/components/report-designer/contract/DrillPath';
import { TracePage } from './TracePage';
import { TraceProof, type ProofRow } from './TraceProof';
import { Link, useLocation } from 'react-router';
import { CatalogPager, type Navigation, useCatalogPage } from './CatalogPager';
import { useState, useEffect, useCallback, useRef } from 'react';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { DependencyPanel } from './DependencyPanel';
import { UpgradeBinding } from '~/plugins/core-designer/components/report-designer/contract/UpgradeBinding';
import { GrantPicker } from '~/plugins/core-designer/components/report-designer/contract/GrantPicker';
import {
  useLabel,
  buttonClass as btn,
  inputClass as input,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { Plan } from './exploration';

type Row = ProofRow &
  Record<string, unknown> & {
    pid: string;
    _model?: string;
    _reference: string;
    _followUp: string;
    _task?: string;
    _source?: number;
    _keys?: string[];
    _op?: string;
    _row?: number;
    _total?: string;
    _without?: string;
    _metric?: string;
    _impact?: string;
    _evidence?: 'ADDITIVE' | 'MARGINAL' | 'INSUFFICIENT';
    _readOnly?: boolean;
    _fields?: Plan['ds']['fields'];
  };
function endpoint(manage: boolean) {
  return '/api/report-portal/' + (manage ? '' : 'explore/') + 'follow-up';
}
export function FollowUpRecord({
  reference,
  manage,
  onClose,
}: {
  reference: string;
  manage: boolean;
  onClose?: () => void;
}) {
  const t = useLabel();
  const [row, set] = useState<Row>(),
    [failed, fail] = useState(false),
    [busy, wait] = useState(false);
  const latest = useRef(0);
  const load = useCallback(
    async (action = 'OPEN', expected?: string) => {
      const version = ++latest.current;
      wait(true);
      fail(false);
      set(undefined);
      try {
        const [record] = await request<Row[]>(endpoint(manage), {
          method: 'POST',
          cache: 'no-store',
          body: JSON.stringify({
            action,
            pid: reference,
            dataset: expected === undefined ? undefined : { _expected: expected },
          }),
        });
        if (version !== latest.current) return;
        if (!record?._fields || record._task !== reference) throw Error('UNAVAILABLE');
        set(record);
      } catch {
        if (version === latest.current) fail(true);
      } finally {
        if (version === latest.current) wait(false);
      }
    },
    [reference, manage],
  );
  useEffect(() => {
    const refresh = () => {
      if (document.hidden || !navigator.onLine) {
        latest.current++;
        set(undefined);
        wait(false);
        fail(true);
      } else void load();
    };
    refresh();
    const tick = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 30000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('offline', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('offline', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [load]);
  return (
    <section
      className="mx-auto max-w-2xl space-y-4 rounded-lg border bg-white p-4"
      data-testid="follow-record"
    >
      {onClose ? (
        <h4 className="font-semibold">{t('跟进详情', 'Follow-up details')}</h4>
      ) : (
        <h2 className="text-lg font-semibold">
          {t('原始记录与个人跟进', 'Source record and follow-up')}
        </h2>
      )}
      {failed && (
        <p role="alert">
          {t(
            '记录不可用或验算值已变化，请刷新并核对权限和来源版本。',
            'Record unavailable. Refresh and verify the current result, access and source revision.',
          )}
        </p>
      )}
      {row && (
        <>
          <p>
            {row._reference} ·{' '}
            {row._followUp === 'acted' ? t('已完成', 'Completed') : t('跟进中', 'In progress')}
          </p>
          <TraceProof row={row} />
          {row._instance && <TracePage run={row._instance.run} position={row._instance.position} />}
          {row._source ? (
            <Contribution row={row} fields={row._fields} />
          ) : (
            <dl className="divide-y">
              {row._fields?.map((f) => (
                <div key={f.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <dt className="text-slate-600">{f.label}</dt>
                  <dd className="font-medium break-all">{String(row[f.id] ?? '—')}</dd>
                </div>
              ))}
            </dl>
          )}
          {row._followUp !== 'acted' && (
            <button
              className={btn}
              disabled={busy}
              onClick={() => {
                if (window.confirm(t('确认完成？', 'Mark complete?')))
                  void load('RESOLVE', row._verification?.current);
              }}
            >
              {row._verification
                ? t('验算并标记完成', 'Recheck and Mark complete')
                : t('标记完成', 'Mark complete')}
            </button>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <button className={btn} disabled={busy} onClick={() => void load()}>
          {t('刷新跟进', 'Refresh follow-up')}
        </button>
        {onClose ? (
          <button className={btn} onClick={onClose}>
            {t('返回核对', 'Back to review')}
          </button>
        ) : (
          <>
            <a href="/inbox" className="text-blue-700">
              {t('返回收件箱', 'Back to inbox')}
            </a>
            <a href="/home?workspace=analysis#explore" className="text-blue-700">
              {t('返回自助分析', 'Return to Explore')}
            </a>
          </>
        )}
      </div>
    </section>
  );
}
function Contribution({ row, fields }: { row: Row; fields?: Plan['ds']['fields'] }) {
  const t = useLabel();
  return (
    <div className="space-y-1" data-testid="contribution">
      <strong>
        {t('来源', 'Source')} {row._source} · {t('记录', 'Row')} {row._row}{' '}
        {row._origin && (
          <span>
            {' '}
            · {t('来源标识', 'Origin')} #{row._origin}
          </span>
        )}
      </strong>
      <p data-testid="trace-evidence">
        {row._evidence === 'ADDITIVE'
          ? t('可加贡献 · 全部来源已与总值核对', 'Additive · all sources reconciled')
          : row._evidence === 'MARGINAL'
            ? t('边际影响 · 单独移除，影响不可相加', 'Marginal · remove one at a time, do not sum')
            : t('证据不足 · 无法核对贡献', 'Insufficient evidence to reconcile')}
      </p>
      <p>{row._keys?.join(' / ')}</p>
      <p>
        {fields?.find((f) => f.id === row._metric)?.label}{' '}
        {row._op === 'countRows'
          ? t('记录数', 'Row count')
          : (
              {
                sum: t('合计', 'Sum'),
                min: t('最小值', 'Minimum'),
                max: t('最大值', 'Maximum'),
                avg: t('平均值', 'Average'),
                count: t('非空计数', 'Non-null count'),
              } as Record<string, string>
            )[row._op ?? '']}{' '}
        · {row._total ?? '—'} → {row._without ?? '—'} · {t('影响', 'Effect')} {row._impact ?? '—'}
      </p>
    </div>
  );
}
export function RecordActions({
  inline = false,
  dataset,
  manage,
  metric,
  run,
  position,
}: {
  inline?: boolean;
  run?: string;
  position?: string;
  dataset?: Plan['ds'];
  manage: boolean;
  metric?: { field: string; op: string };
}) {
  const [reference, inspect] = useState<string>();
  const field = metric?.field ?? '';
  const op = metric?.op ?? 'countRows';
  const t = useLabel();
  const [rows, set] = useState<Row[]>([]),
    [page, jump] = useState(1),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const [narrowed, narrow] = useState<{ field: string; value: string }>();
  const [dimension, choose] = useState(''),
    [literal, write] = useState('');
  const choices = dataset?.fields.filter((f) => ['date', 'string'].includes(f.type)) ?? [];
  const guidance: Record<string, string> = {
    TRACE_INSTANCE: t(
      '该实例无法精确还原分组，请选择明细分组的指标值。',
      'Cannot identify this group. Pick a grouped measure.',
    ),
    TRACE_INPUT_LIMIT: t(
      '来源超过 128 条，请缩小源数据集筛选范围后重查。',
      'Over 128 source records. Narrow the source filters and retry.',
    ),
    TRACE_OUTPUT_LIMIT: t(
      '结果超过 512 行，请缩小期间或分组范围后重查。',
      'Over 512 rows. Narrow dates or groups and retry.',
    ),
    TRACE_TIME_LIMIT: t(
      '重算超过 10 秒，请缩小来源范围。',
      'Replay exceeded 10 seconds. Narrow the source.',
    ),
    TRACE_EXTERNAL_PLAN: t(
      '分布式加工暂不支持逐条追溯。',
      'Distributed transformations cannot be traced row by row.',
    ),
    NO_RECORD_SOURCE: t(
      '该来源不支持记录追溯，请使用业务模型。',
      'Use a model source for record tracing.',
    ),
    TRACE_IDENTITY: t(
      '来源身份缺失或重复，无法唯一定位。',
      'Missing or duplicate source identities.',
    ),
  };
  const path = endpoint(manage);
  const latest = useRef(0);
  const load = useCallback(
    async (next: number, action = 'LIST', pid?: string) => {
      const generation = ++latest.current;
      wait(true);
      fail('');
      try {
        const data = await request<Row[]>(path, {
          method: 'POST',
          body: JSON.stringify({
            dataset: run
              ? { _instance: { run, position } }
              : dataset?.source.kind === 'shared'
                ? {
                    ...dataset,
                    filters: narrowed
                      ? [
                          ...(dataset.filters ?? []),
                          {
                            field: narrowed.field,
                            operator: 'eq',
                            missing: 'reject',
                            value: { kind: 'literal', value: narrowed.value },
                          },
                        ]
                      : dataset.filters,
                    _trace: { field, op },
                  }
                : dataset,
            page: next,
            action,
            pid,
          }),
        });
        if (generation !== latest.current) return;
        set(data);
        jump(next);
      } catch (cause) {
        if (generation !== latest.current) return;
        set([]);
        fail(
          cause instanceof Error
            ? (cause.name === 'Error' ? cause.message : cause.name) || 'unknown'
            : 'unknown',
        );
      } finally {
        if (generation === latest.current) wait(false);
      }
    },
    [dataset, path, field, op, run, position, narrowed],
  );
  useEffect(() => {
    void load(1);
  }, [load]);
  useEffect(() => {
    const recheck = () => {
      if (document.hidden || !navigator.onLine) {
        latest.current++;
        set([]);
        fail('offline');
        wait(false);
      } else void load(page);
    };
    const timer = window.setInterval(() => {
      if (!document.hidden && !busy && !error) void load(page);
    }, 10000);
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    window.addEventListener('offline', recheck);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
      window.removeEventListener('offline', recheck);
    };
  }, [load, page, busy, error]);
  const selected = inline && reference && rows.some((r) => r._task === reference);
  return (
    <section data-testid="record-actions" className="space-y-2 overflow-auto rounded border p-3">
      <h3 className="font-semibold">
        {t('原始记录与个人跟进', 'Source records and personal follow-up')}
      </h3>
      {rows[0] && (!selected || rows[0]._task !== reference) && <TraceProof row={rows[0]} />}
      {selected && (
        <FollowUpRecord
          key={reference}
          reference={reference}
          manage={manage}
          onClose={() => inspect(undefined)}
        />
      )}
      {choices.length > 0 &&
        (narrowed ||
          ['TRACE_INPUT_LIMIT', 'TRACE_OUTPUT_LIMIT', 'TRACE_TIME_LIMIT'].includes(error)) && (
          <div className="space-y-2 rounded border bg-slate-50 p-2">
            <p>
              {t('原筛选', 'Original filters')} · {dataset?.filters?.length ?? 0}{' '}
              {t('项', 'conditions')}{' '}
              {narrowed && (
                <strong>
                  {' '}
                  + {choices.find((f) => f.id === narrowed.field)?.label} = {narrowed.value}
                </strong>
              )}
            </p>
            <p>
              {t(
                '可按月份或分组精确匹配。关联、汇总等步骤之前无法安全下推时，请缩小共享数据集的源范围。',
                'Match a month or group exactly. For joins or aggregates, narrow the source if the filter cannot be pushed down safely.',
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <select
                className={input}
                aria-label={t('限定字段', 'Narrow field')}
                value={dimension}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">{t('选择字段', 'Select field')}</option>
                {choices.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <input
                className={input}
                maxLength={128}
                value={literal}
                onChange={(e) => write(e.target.value)}
                aria-label={t('匹配值', 'Match value')}
              />
              <button
                type="button"
                disabled={busy || !dimension || !literal.trim()}
                className={btn}
                onClick={() => {
                  set([]);
                  narrow({ field: dimension, value: literal.trim() });
                }}
              >
                {t('缩小范围并重查', 'Narrow and retry')}
              </button>
              {narrowed && (
                <button
                  className={btn}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    set([]);
                    narrow(undefined);
                  }}
                >
                  {t('恢复原范围', 'Restore scope')}
                </button>
              )}
            </div>
          </div>
        )}
      {rows[0]?._source && (
        <p className="text-slate-600">
          {t(
            '按当前权限重算。原值 → 排除该记录后的值，影响为两者之差。关联、比率等影响不可相加，无法唯一定位时仅供核查。',
            'Current scope. Original → excluding this record. Effects may overlap. Ambiguous records are read-only.',
          )}
        </p>
      )}
      {error ? (
        <p role="alert">
          {Object.hasOwn(guidance, error)
            ? guidance[error]
            : t(
                '无法确认原始记录，请检查加工步骤、权限或刷新后重试。',
                'Check transformations and permissions or reload.',
              )}
          <button type="button" className={btn} disabled={busy} onClick={() => void load(1)}>
            {t('重新核查', 'Retry trace')}
          </button>
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {rows[0]?._source ? (
                <th>{t('贡献记录', 'Contributions')}</th>
              ) : (
                dataset?.fields.map((f) => <th key={f.id}>{f.label}</th>)
              )}
              <th>{t('收件箱', 'Inbox')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const done = r._followUp?.toLowerCase() === 'acted',
                create = r._followUp === 'none';
              return (
                <tr key={r.pid ?? r._source + '-' + r._row} className="border-t">
                  {r._source ? (
                    <td>
                      <Contribution row={r} fields={r._fields ?? dataset?.fields} />
                    </td>
                  ) : (
                    dataset?.fields.map((f) => <td key={f.id}>{String(r[f.id] ?? '—')}</td>)
                  )}
                  <td>
                    {!r._readOnly && <DocumentLink model={r._model} pid={r.pid} />}
                    {r._task && inline ? (
                      <button className={btn} onClick={() => inspect(r._task)}>
                        {t('查看跟进', 'View follow-up')} · {r._reference}
                      </button>
                    ) : r._task ? (
                      <a
                        className="text-blue-700 underline"
                        href={'/home?workspace=analysis&follow=' + r._task + '#explore'}
                      >
                        {t('查看跟进', 'View follow-up')} · {r._reference}
                      </a>
                    ) : (
                      r._reference
                    )}{' '}
                    {r._readOnly ? (
                      t('仅核查', 'Read only')
                    ) : !create && r._source && r._task && !done ? null : done ? (
                      t('已完成', 'Completed')
                    ) : (
                      <button
                        className={btn}
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              create
                                ? t('加入我的收件箱？', 'Add to my inbox?')
                                : t('确认完成？', 'Mark complete?'),
                            )
                          )
                            void load(page, create ? 'CREATE' : 'DONE', r.pid);
                        }}
                      >
                        {create
                          ? t('发起跟进', 'Follow up')
                          : t('跟进中 · 完成', 'Pending · Resolve')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {!rows.length && !error && (
        <p>{busy ? t('加载中', 'Loading') : t('暂无可见记录', 'No visible records')}</p>
      )}
      <button className={btn} disabled={busy || page === 1} onClick={() => void load(page - 1)}>
        ←
      </button>{' '}
      {page}{' '}
      <button
        className={btn}
        disabled={busy || rows.length < 20 || page >= 500}
        onClick={() => void load(page + 1)}
      >
        →
      </button>
      <button className={btn} disabled={busy} onClick={() => void load(page)}>
        {t('刷新跟进', 'Refresh follow-up')}
      </button>
    </section>
  );
}

type Asset = {
  next?: string;
  mine: boolean;
  pid: string;
  title: string;
  version: number;
  steward?: string;
  decision: number;
  idle: boolean;
  impact?: string;
  seen?: string;
};
const savedResponsibility = new Map<string, Navigation>();
export function MyResponsibilities({ scope }: { scope: string }) {
  const { key } = useLocation();
  const id = scope + '|' + key;
  const remember = useRef<Navigation | undefined>(savedResponsibility.get(id));
  const t = useLabel();
  type Item = { pid: string; title: string; revision: number; changed: boolean };
  const {
    data,
    nav,
    search,
    pager,
    refresh,
    failed: error,
  } = useCatalogPage<Item>('/api/report-portal/stewards/mine', 24, remember);
  const items = data?.items;
  return (
    <section className="space-y-3 rounded border bg-white p-4" data-testid="my-responsibilities">
      <h2 className="font-semibold">{t('我负责的报表', 'My reports')}</h2>
      <div className="flex flex-wrap gap-2">
        <input
          className={input + ' min-w-0 flex-1'}
          type="search"
          maxLength={512}
          aria-label={t('搜索责任报表', 'Search my reports')}
          placeholder={t('搜索责任报表', 'Search my reports')}
          value={nav.query}
          onChange={(e) => search(e.target.value)}
        />
        <button className={btn} type="button" onClick={refresh}>
          {t('刷新', 'Refresh')}
        </button>
      </div>
      {error ? (
        <p role="alert">{t('请刷新并检查访问权限', 'Refresh and check access')}</p>
      ) : !items ? (
        <p>{t('加载中…', 'Loading…')}</p>
      ) : !items.length ? (
        <p>
          {nav.query
            ? t('没有匹配的责任报表', 'No matching reports')
            : data?.assigned
              ? t('暂无可访问的已发布报表', 'No accessible publications')
              : t('暂无负责的报表', 'No reports assigned')}
        </p>
      ) : (
        items.map((r) => (
          <p key={r.pid}>
            <Link
              onClick={() => {
                if (savedResponsibility.size >= 32)
                  savedResponsibility.delete(savedResponsibility.keys().next().value!);
                savedResponsibility.set(id, nav);
              }}
              className="text-blue-700 underline"
              to={'/reports/view/' + encodeURIComponent(r.pid)}
            >
              {r.title} · v{r.revision}
            </Link>{' '}
            ·{' '}
            {r.changed
              ? t('依赖已变化，请联系设计者复核', 'Dependency changed. Contact the designer.')
              : t('暂无依赖变更', 'No dependency changes')}
          </p>
        ))
      )}
      <CatalogPager {...pager} />
    </section>
  );
}

export function AssetStewards() {
  const t = useLabel();
  const mine = new URLSearchParams(window.location.search).get('steward') === 'mine';
  const [assets, set] = useState<Asset[]>([]),
    [term, search] = useState(''),
    [filter, select] = useState(mine ? 'mine' : ''),
    [pid, pick] = useState(''),
    [user, assign] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  const [opened, expand] = useState(mine);
  const [history, move] = useState<string[]>(['']);
  const [reload, refresh] = useState(0);
  const sequence = useRef(0);
  const visible = assets;
  const current = assets.find((a) => a.pid === pid);
  const next = assets.at(-1)?.next;
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const generation = ++sequence.current;
    wait(true);
    fail(false);
    set([]);
    const params = new URLSearchParams({
      query: term,
      scope: filter,
      cursor: history.at(-1) ?? '',
    });
    const timer = setTimeout(
      () => {
        request<Asset[]>('/api/report-portal/stewards?' + params, { signal, cache: 'no-store' })
          .then((rows) => {
            if (!signal.aborted && generation === sequence.current) set(rows);
          })
          .catch(() => {
            if (!signal.aborted) fail(true);
          })
          .finally(() => {
            if (!signal.aborted) wait(false);
          });
      },
      term ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [opened, term, filter, history, reload]);
  function changePage(stack: string[]) {
    move(stack);
    set([]);
    pick('');
    assign('');
  }
  async function load(transfer = false) {
    if (transfer && current) {
      wait(true);
      try {
        await request('/api/report-portal/stewards', {
          method: 'POST',
          body: JSON.stringify({ report: pid, user, expected: current.decision }),
        });
      } catch {
        set([]);
        fail(true);
        wait(false);
        return;
      }
    }
    assign('');
    refresh((n) => n + 1);
  }
  return (
    <details
      data-testid="asset-stewards"
      open={opened}
      className="space-y-3 rounded border bg-white p-4"
      onToggle={(e) => {
        expand(e.currentTarget.open);
      }}
    >
      <summary className="cursor-pointer font-semibold">
        {t('报表资产与负责人', 'Report stewardship')}
      </summary>
      <div className="flex flex-wrap gap-2">
        <input
          className={input}
          aria-label={t('搜索资产', 'Find asset')}
          value={term}
          onChange={(e) => {
            search(e.target.value);
            changePage(['']);
          }}
        />
        <select
          aria-label={t('治理范围', 'Asset scope')}
          className={input}
          value={filter}
          onChange={(e) => {
            select(e.target.value);
            changePage(['']);
          }}
        >
          <option value="">{t('全部', 'All')}</option>
          <option value="mine">{t('我负责的', 'My responsibility')}</option>
          <option value="idle">{t('90 天闲置', '90 days idle')}</option>
          <option value="impact">{t('数据集变更', 'Dataset changes')}</option>
        </select>
        <select
          aria-label={t('选择资产', 'Select asset')}
          className={input}
          value={current?.pid ?? ''}
          onChange={(e) => {
            pick(e.target.value);
            assign('');
          }}
        >
          <option value="">
            {visible.length} {t('份报表', 'reports')}
          </option>
          {visible.map((a) => (
            <option key={a.pid} value={a.pid}>
              {a.impact ? '⚠ ' : ''}
              {a.title} · v{a.version} · {a.pid.slice(-6)}
            </option>
          ))}
        </select>
        <button
          className={btn}
          disabled={busy || history.length === 1}
          onClick={() => changePage(history.slice(0, -1))}
        >
          {t('上一页', 'Previous page')}
        </button>
        <span aria-live="polite">
          {busy ? t('查询中…', 'Loading…') : t('第 ', 'Page ') + history.length}
        </span>
        <button
          className={btn}
          disabled={busy || !next}
          onClick={() => next && changePage([...history, next])}
        >
          {t('下一页', 'Next page')}
        </button>
        <button className={btn} disabled={busy} onClick={() => void load()}>
          {t('刷新资产', 'Reload assets')}
        </button>
      </div>
      {!busy && !error && visible.length === 0 && (
        <p>
          {t('暂无匹配资产', 'No matching assets')}{' '}
          {(term || filter) && (
            <button
              className={btn}
              onClick={() => {
                search('');
                select('');
                changePage(['']);
              }}
            >
              {t('清空筛选', 'Clear filters')}
            </button>
          )}
        </p>
      )}
      {!!visible.length && (
        <ul className="asset-list max-h-60 divide-y overflow-auto">
          {visible.map((r) => (
            <li key={r.pid}>
              <button
                type="button"
                aria-current={r.pid === pid}
                className="w-full py-2 text-left hover:bg-slate-50"
                onClick={() => {
                  pick(r.pid);
                  assign('');
                }}
              >
                {r.title} · v{r.version} · {r.impact || t('暂无依赖变更', 'No dependency changes')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert">
          {t('资产或权限已变化，请刷新。', 'Refresh assets and check permissions.')}
        </p>
      )}
      {current && (
        <>
          <p>
            {current.steward || t('未指派', 'Unassigned')} ·{' '}
            {current.seen
              ? new Date(current.seen).toLocaleDateString()
              : t('无阅读记录', 'No reads')}{' '}
            {current.idle && t('已闲置', 'Idle')}
          </p>
          <DependencyPanel
            key={pid + ':' + current.version}
            pid={pid}
            version={current.version}
            refresh={() => void load()}
          />
          {current.impact && (
            <p className="text-amber-800">
              {t(
                '依赖已升级或撤回，请检查绑定并复核结果',
                'Dependency changed or withdrawn. Review bindings and results',
              )}{' '}
              · {current.impact}
            </p>
          )}
          {current.impact !== '?' &&
            current.impact
              ?.split(', ')
              .map((code) => (
                <UpgradeBinding
                  key={pid + ':' + current.version + ':' + code}
                  pid={pid}
                  version={current.version}
                  code={code}
                  refresh={() => void load()}
                />
              ))}
          <GrantPicker
            key={pid + current.decision}
            kind="user"
            single
            subject={user}
            onChange={assign}
          />
          <button
            className={btn}
            disabled={busy || !user}
            onClick={() => {
              if (
                window.confirm(
                  t(
                    '将发送责任通知，保留现有权限。确认转交？',
                    'Transfer responsibility and keep permissions unchanged?',
                  ) +
                    ' ' +
                    current.title +
                    ' · v' +
                    current.version +
                    ' · ' +
                    (current.impact || t('暂无依赖变更', 'No dependency changes')),
                )
              )
                void load(true);
            }}
          >
            {t('转交负责人', 'Transfer responsibility')}
          </button>
        </>
      )}
    </details>
  );
}
