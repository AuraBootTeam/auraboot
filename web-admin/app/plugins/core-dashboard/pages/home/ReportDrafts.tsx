import { GrantPicker } from '~/plugins/core-designer/components/report-designer/contract/GrantPicker';
import { rankMeasure } from './analysisOrder';
import Decimal from 'decimal.js';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import {
  buttonClass as btn,
  inputClass as input,
  useLabel,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import { block, grid, plan, ranked, type Result, type Plan } from './exploration';

export type Mode = 'grid' | 'block';
export type Item = {
  id: string;
  revision: number;
  title: string;
  status: 'PRIVATE' | 'RETURNED' | 'PENDING' | 'ACCEPTED';
  mode: Mode;
  reportPid?: string;
  requester?: string;
  intent?: { role: string; name: string };
};
type Proposal = Pick<Plan, 'sort' | 'rank' | 'top' | 'view' | 'rows' | 'columns'> & {
  levels?: Plan['levels'] | null;
  source: ReturnType<typeof block>;
  mode: Mode;
};
type Values = Record<string, string | null>;
type Ledger = { rows: { key: unknown[]; values: Values }[]; totals: Values };
// The server emits canonical plain decimal strings. Keep the global Decimal configuration intact.
export function amountDelta(a?: string | null, b?: string | null) {
  if (a == null || b == null || ![a, b].every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) return;
  const Exact = Decimal.clone({ precision: a.length + b.length + 1 });
  const delta = new Exact(b).minus(a);
  return (delta.gt(0) ? '+' : '') + delta.toFixed();
}
// A position is evidence of ordering, never a substitute for group identity.
export function reconcile(before: Ledger, after: Ledger) {
  const index = (ledger: Ledger) => {
    const map = new Map<string, number[]>();
    ledger.rows.forEach((row, i) => {
      const id = JSON.stringify(row.key);
      const positions = map.get(id) ?? [];
      positions.push(i);
      map.set(id, positions);
    });
    return map;
  };
  const left = index(before),
    right = index(after);
  // Insertions and removals shift physical offsets without reordering surviving groups.
  const rank = (keys: Map<string, number[]>) =>
    new Map(
      [...keys.keys()]
        .filter((k) => left.get(k)?.length === 1 && right.get(k)?.length === 1)
        .map((k, i) => [k, i]),
    );
  const oldRank = rank(left),
    newRank = rank(right);
  const rows = [];
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const l = left.get(id) ?? [],
      r = right.get(id) ?? [];
    const duplicate = l.length > 1 || r.length > 1;
    const pairs = duplicate
      ? [...l.map((i) => [i, undefined]), ...r.map((i) => [undefined, i])]
      : [[l[0], r[0]]];
    for (const [i, j] of pairs) {
      const a = i === undefined ? undefined : before.rows[i],
        b = j === undefined ? undefined : after.rows[j];
      const fields = [
        ...new Set([...Object.keys(a?.values ?? {}), ...Object.keys(b?.values ?? {})]),
      ].filter((k) => a?.values[k] !== b?.values[k]);
      const reason = duplicate
        ? 'duplicate'
        : !a
          ? 'added'
          : !b
            ? 'removed'
            : fields.length
              ? 'value'
              : oldRank.get(id) !== newRank.get(id)
                ? 'order'
                : 'match';
      rows.push({ i, j, a, b, fields, reason });
    }
  }
  return rows;
}

type Review = { before: Ledger; after: Ledger; token: string; verdict: string; pid?: string };
const api = '/api/report-analysis/';
function send<T>(path: string, data: unknown) {
  return request<T>(api + path, { method: 'POST', body: JSON.stringify(data) });
}
export function propose(p: Plan, mode: Mode): Proposal {
  const v = plan(p);
  return {
    source: block(v, true),
    mode,
    sort: v.sort,
    rank: rankMeasure(v),
    view: v.view,
    top: v.top,
    rows: v.rows,
    columns: v.columns,
    levels: v.levels,
  };
}
export function reopen({ source, mode: _mode, levels, ...display }: Proposal) {
  return plan({
    ...display,
    levels: levels ?? undefined,
    title: source.title,
    ds: source.datasets[0],
    buckets: source.analysisBuckets,
    remainder: source.analysisOrder?.remainder,
    measures: source.measures,
  });
}
export function samePreview(p: Plan, result: Result, before: Ledger) {
  const rows = ranked(p, result.groups);
  const equal = (a: Result['totals'], b: Values) =>
    p.measures.every(
      ({ id }) => id in a && id in b && (b[id] === null ? a[id] === null : a[id] === Number(b[id])),
    );
  return (
    rows.length === before.rows.length &&
    equal(result.totals, before.totals) &&
    rows.every(
      (r, i) =>
        JSON.stringify(r.key) === JSON.stringify(before.rows[i].key) &&
        equal(r.values, before.rows[i].values),
    )
  );
}
export function Reconcile({
  p,
  mode,
  item,
  result,
  cancel,
  saved,
}: {
  p: Plan;
  mode: Mode;
  item?: Item;
  result?: Result;
  cancel: () => void;
  saved: (pid: string) => void;
}) {
  const t = useLabel();
  const [payload] = useState(() => ({
    attempt: crypto.randomUUID(),
    source: block(p, true),
    target: mode === 'grid' ? grid(p) : block(p, true),
    draftId: item?.id,
    revision: item?.revision ?? 0,
  }));
  const [review, set] = useState<Review>(),
    [busy, wait] = useState(true),
    [error, fail] = useState(false);
  useEffect(() => {
    let active = true;
    async function compare() {
      try {
        const r = await send<Review>('convert', payload);
        if (active) set(r);
      } catch {
        if (active) fail(true);
      } finally {
        if (active) wait(false);
      }
    }
    void compare();
    return () => {
      active = false;
    };
  }, [payload]);
  async function apply() {
    if (!review || busy) return;
    wait(true);
    try {
      await request('/api/report-definitions/paper', {
        method: 'POST',
        body: JSON.stringify({
          trial: { code: 'Explore', dsl: payload.target, parameters: {} },
          options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: null },
        }),
      });
      const r = await send<Review>('convert', { ...payload, token: review.token });
      if (!r.pid) throw Error();
      saved(r.pid);
    } catch {
      fail(true);
      set(undefined);
    } finally {
      wait(false);
    }
  }
  const field = (id: string) => p.ds.fields.find((f) => f.id === id)?.label ?? '—';
  const stale = review && result && !samePreview(p, result, review.before);
  const match = review?.verdict === 'MATCH';
  const aligned = review ? reconcile(review.before, review.after) : [];
  const changes = aligned.filter((row) => row.reason !== 'match');
  const reasons: Record<string, string> = {
    duplicate: t('分组键重复，无法唯一匹配', 'Duplicate key, ambiguous identity'),
    added: t('新增', 'Added'),
    removed: t('缺失', 'Missing'),
    value: t('数值变化', 'Value changed'),
    order: t('位置变化', 'Moved'),
    match: t('一致', 'Match'),
  };
  const allowed =
    !changes.some((x) => x.reason !== 'order') && !stale && (match || review?.verdict === 'ORDER');
  const difference = (k: string, a: Values, b: Values) => {
    const delta = amountDelta(a[k], b[k]);
    return (
      (p.measures.find((m) => m.id === k)?.label ?? k) +
      ' · ' +
      (delta === undefined ? t('缺值，无法计算差额', 'Missing value, no delta') : 'Δ ' + delta)
    );
  };
  const totalChanges = review
    ? [
        ...new Set([...Object.keys(review.before.totals), ...Object.keys(review.after.totals)]),
      ].filter((k) => review.before.totals[k] !== review.after.totals[k])
    : [];
  const describe = (key: unknown[], v: Values) =>
    [...key.map((x) => x ?? '∅'), ...p.measures.map((m) => v[m.id] ?? '∅')].join(' · ');
  return (
    <section
      data-testid="conversion-review"
      className="w-full space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm"
    >
      <h3 className="font-semibold">
        {t('转换核对', 'Conversion review')} · {p.title} → {mode === 'grid' ? 'CellGrid' : 'Block'}
      </h3>
      {item && (
        <p>
          {item.intent && (
            <strong data-testid="review-audience">
              {t('期望读者角色', 'Requested reader role')} · {item.intent.name} ({item.intent.role})
              ·{' '}
            </strong>
          )}
          {t('申请人', 'Requested by')} · {item.requester || '—'} · v{item.revision}
        </p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded bg-white p-2">
        <span>
          {t('分组', 'Groups')} · {[...p.rows, ...p.columns].map(field).join(' / ')}
        </span>
        {p.measures.map((m) => (
          <span key={m.id}>
            {m.label} ·{' '}
            {m.kind === 'aggregate'
              ? m.op.toUpperCase()
              : m.kind === 'countRows'
                ? t('行数', 'Row count')
                : t('计算指标', 'Calculated')}
          </span>
        ))}
        {p.top > 0 && <span>Top {p.top}</span>}
        {p.ds.filters.map((f, i) => (
          <span key={i} className="mr-3">
            {field(f.field)}{' '}
            {({ eq: '=', gt: '>', ge: '≥', lt: '<', le: '≤', ne: '≠' } as Record<string, string>)[
              f.operator
            ] ?? f.operator}{' '}
            {'value' in f.value ? String(f.value.value) : '—'}
          </span>
        ))}
      </div>
      {item && (
        <p>
          {t(
            '按审核人当前权限重新计算。通过后仍需选择读者并发布。',
            'Recomputed with your current access. Choose readers before publishing.',
          )}
        </p>
      )}
      {busy && <p role="status">{t('正在核对…', 'Checking…')}</p>}
      {error && (
        <p role="alert">
          {t(
            '数据、权限或版本可能已变化，或排版无效。请取消并重新运行。',
            'Check access, version and layout. Cancel and run again.',
          )}
        </p>
      )}
      {review && (
        <>
          <p>
            {p.measures.map((m) => m.label).join(' · ')} · {review.before.rows.length} →{' '}
            {review.after.rows.length} {t('组', 'groups')}
          </p>
          <p role={allowed ? 'status' : 'alert'}>
            {stale
              ? t('来源数据已变化，请取消并重新运行分析。', 'Source changed. Cancel and rerun.')
              : match
                ? t('分组、顺序、金额与总计一致', 'Groups, order, amounts and totals match')
                : allowed
                  ? t('行顺序变化，请确认新顺序', 'Row order changed. Confirm the new order.')
                  : t('明细或总计不一致，已阻止保存', 'Details or totals differ. Save blocked.')}
          </p>
          {changes.length > 0 && (
            <p role="status">
              {t('首处差异', 'First difference')} · {reasons[changes[0].reason]} ·{' '}
              {(changes[0].a ?? changes[0].b)?.key.map((k) => k ?? '∅').join(' / ')} ·{' '}
              {changes.length} {t('行受影响', 'affected rows')}
            </p>
          )}
          {!totalChanges.length &&
            changes.some(
              (c) => c.reason === 'value' || c.reason === 'added' || c.reason === 'removed',
            ) && (
              <p role="alert">
                {t(
                  '总计相同，但分组或组内金额变化。请核查分组字段与筛选范围。',
                  'Totals match but groups or values changed. Check grouping and filters.',
                )}
              </p>
            )}
          {totalChanges.length > 0 && (
            <p role="alert">
              {t('总计变化，请核查统计口径', 'Totals changed. Check aggregation.')}
            </p>
          )}
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-left tabular-nums">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t('分析结果', 'Analysis')}</th>
                  <th>{t('转换结果', 'Converted')}</th>
                </tr>
              </thead>
              <tbody>
                {aligned.map(({ a, b, i, j, reason, fields }, n) => (
                  <tr key={n} className={reason !== 'match' ? 'bg-amber-100' : 'border-t'}>
                    <td>
                      {i === undefined ? '—' : i + 1} → {j === undefined ? '—' : j + 1} ·{' '}
                      {reasons[reason]}{' '}
                      {a && b && fields.map((k) => difference(k, a.values, b.values)).join(', ')}
                    </td>
                    <td>{a ? describe(a.key, a.values) : '—'}</td>
                    <td>{b ? describe(b.key, b.values) : '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-medium">
                  <td>
                    Σ{' '}
                    {totalChanges
                      .map((k) => difference(k, review.before.totals, review.after.totals))
                      .join(', ')}
                  </td>
                  <td>{describe([], review.before.totals)}</td>
                  <td>{describe([], review.after.totals)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <button
            className={btn}
            disabled={busy || !allowed}
            data-testid="confirm-conversion"
            onClick={() => void apply()}
          >
            {item
              ? t('通过并生成待发布草稿', 'Approve and prepare draft')
              : t('确认并保存草稿', 'Confirm and save draft')}
          </button>
        </>
      )}
      <button className={btn} disabled={busy && !!review} onClick={cancel}>
        {t('取消核对', 'Cancel review')}
      </button>
    </section>
  );
}

export function PersonalDraft({
  p,
  initial,
  ready,
  compact,
}: {
  compact?: boolean;
  ready: boolean;
  p: Plan;
  initial?: Item;
}) {
  const t = useLabel();
  const [mode, choose] = useState<Mode>(initial?.mode ?? 'block'),
    [current, set] = useState(initial),
    [busy, wait] = useState(false),
    [failed, fail] = useState(false);

  const [picker, showPicker] = useState(false);
  const [readerLabel, nameReader] = useState(initial?.intent?.name ?? '');
  const [reader, target] = useState(initial?.intent?.role ?? '');
  const [last, mark] = useState(initial ? JSON.stringify(p) : '');
  async function act(action: string) {
    wait(true);
    fail(false);
    try {
      const row = await send<Item>('drafts', {
        action,
        id: current?.id,
        revision: current?.revision ?? 0,
        reader: action === 'SUBMIT' ? reader.trim() || undefined : undefined,
        proposal: action === 'SAVE' ? propose(p, mode) : undefined,
      });
      set(row);
      mark(JSON.stringify(p));
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  if (!ready && !current) return null;
  const saved = last === JSON.stringify(p) && mode === current?.mode;
  return (
    <fieldset
      className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-3"
      disabled={busy || !ready}
      hidden={compact && !current}
      data-testid="personal-draft"
    >
      {current?.status === 'PENDING' ? (
        <span role="status">
          {t('申请已提交，请等待审核。', 'Submitted for review.')} {current.intent?.name}
        </span>
      ) : (
        <>
          {!compact && (
            <>
              <label>
                {t('个人草稿', 'Private draft')}{' '}
                <select
                  className={input}
                  value={mode}
                  onChange={(e) => choose(e.target.value as Mode)}
                >
                  <option value="block">{t('区块报表 · Block', 'Block report')}</option>
                  <option value="grid">{t('自由表格 · CellGrid', 'CellGrid report')}</option>
                </select>
              </label>
              <button className={btn} onClick={() => void act('SAVE')}>
                {t('保存个人草稿', 'Save private draft')}
              </button>
            </>
          )}
          {current && (
            <>
              <span role="status" className="break-all">
                {current.title} · v{current.revision} ·{' '}
                {saved ? t('已保存', 'Saved') : t('有未保存的更改', 'Unsaved changes')}
                {!ready &&
                  t(' · 请先运行分析以核对结果', ' · Run the analysis to check the results first')}
              </span>
              <details
                className="w-full"
                data-testid="reader-choices"
                onToggle={(e) => showPicker(e.currentTarget.open)}
              >
                <summary className="cursor-pointer text-blue-700">
                  {t('选择读者角色', 'Choose reader role')} ·{' '}
                  {readerLabel ||
                    reader ||
                    t('未指定，由审核人选择', 'Not specified, reviewer decides')}
                </summary>
                <p className="my-2 text-xs">
                  {t(
                    '仅列出有报表查看授权的业务角色。发布前仍需审核，实际数据按读者权限过滤。',
                    'Business roles with report access. Review and reader permissions still apply.',
                  )}
                </p>
                {picker && (
                  <GrantPicker
                    kind="reader"
                    single
                    subject={reader}
                    onChange={(code, label) => {
                      target(code);
                      nameReader(label ?? '');
                    }}
                  />
                )}
              </details>
              <label>
                {t('期望读者角色', 'Requested reader role')}
                <input
                  className={input}
                  maxLength={128}
                  value={reader}
                  placeholder={t(
                    '角色全名或编码，留空由审核人选择',
                    'Exact role name or code, or leave to reviewer',
                  )}
                  onChange={(e) => {
                    target(e.target.value);
                    nameReader('');
                  }}
                />
              </label>
              <button
                className={btn}
                disabled={!saved || current.status !== 'PRIVATE'}
                onClick={() => {
                  if (
                    window.confirm(
                      (readerLabel
                        ? readerLabel + ' (' + reader + ')'
                        : reader.trim() || t('由审核人选择读者', 'Reviewer chooses readers')) +
                        ' · ' +
                        t(
                          '将报表配置和筛选条件提交给报表管理员审核？',
                          'Submit the definition and filters for review?',
                        ),
                    )
                  )
                    void act('SUBMIT');
                }}
              >
                {t('申请发布', 'Request publication')}
              </button>
            </>
          )}
        </>
      )}
      {failed && (
        <span role="alert">
          {t(
            '操作未完成，请核对读者角色的全名或编码、权限和草稿版本。',
            'Check the requested role, permissions and draft revision.',
          )}
        </span>
      )}
    </fieldset>
  );
}

export function DraftShelf({
  reviewing,
  open,
}: {
  reviewing: boolean;
  open: (p: Plan, item: Item) => void;
}) {
  const t = useLabel();
  const path = reviewing ? 'reviews' : 'drafts';
  const [items, set] = useState<Item[]>([]),
    [offset, page] = useState(0),
    [busy, wait] = useState(false),
    [failed, fail] = useState(false),
    [review, inspect] = useState<{ item: Item; p: Plan }>(),
    [pid, link] = useState('');
  const labels = {
    PRIVATE: t('仅自己可见', 'Private'),
    PENDING: t('待审核', 'Pending'),
    RETURNED: t('已退回', 'Returned'),
    ACCEPTED: t('已通过 · 已生成正式草稿', 'Approved · Draft created'),
  };
  async function act(fn: () => Promise<void>) {
    wait(true);
    fail(false);
    try {
      await fn();
    } catch {
      fail(true);
      inspect(undefined);
    } finally {
      wait(false);
    }
  }
  async function load(start: number) {
    inspect(undefined);
    set(await request<Item[]>(api + path + '?offset=' + start));
    page(start);
  }
  return (
    <details
      className="rounded border p-3"
      data-testid={'analysis-' + path}
      onToggle={(e) => {
        if (e.currentTarget.open) void act(() => load(0));
        else inspect(undefined);
      }}
    >
      <summary className="cursor-pointer font-medium">
        {reviewing
          ? t('审核发布申请', 'Review publication requests')
          : t('我的报表草稿', 'My report drafts')}
      </summary>
      <fieldset disabled={busy} className="mt-3 space-y-3">
        {failed && (
          <p role="alert">
            {t('无法继续，请检查权限并刷新列表。', 'Check access and refresh the list.')}
          </p>
        )}
        {pid && (
          <Link className="text-blue-700 underline" to={'/report-designer/' + pid + '#publish'}>
            {t('选择读者并发布', 'Choose readers and publish')}
          </Link>
        )}
        {review ? (
          <Reconcile
            p={review.p}
            item={review.item}
            mode={review.item.mode}
            cancel={() => inspect(undefined)}
            saved={(id) => {
              link(id);
              void act(() => load(offset));
            }}
          />
        ) : (
          <>
            {!items.length && !busy && <p>{t('暂无记录', 'No reports here')}</p>}
            {items.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center gap-3 border-b pb-2 text-sm"
              >
                <span className="font-medium">
                  {item.title}
                  {item.intent && ' · ' + item.intent.name}
                  {reviewing && item.requester && ' · ' + item.requester}
                </span>
                <span>
                  {item.mode === 'grid' ? 'CellGrid' : 'Block'} · v{item.revision} ·{' '}
                  {labels[item.status]}
                </span>
                {(reviewing || ['PRIVATE', 'RETURNED'].includes(item.status)) && (
                  <button
                    className={btn}
                    onClick={() =>
                      void act(async () => {
                        const { proposal } = await request<{ proposal: Proposal }>(
                          api + path + '/' + item.id + '?revision=' + item.revision,
                        );
                        const p = reopen(proposal);
                        if (reviewing) inspect({ item, p });
                        else open(p, item);
                      })
                    }
                  >
                    {reviewing ? t('核对申请', 'Review request') : t('打开草稿', 'Open draft')}
                  </button>
                )}
                {item.status === 'PENDING' && (
                  <button
                    className={btn}
                    onClick={() => {
                      if (
                        window.confirm(
                          reviewing
                            ? t('退回申请？', 'Return this request?')
                            : t('撤回申请？', 'Withdraw this request?'),
                        )
                      )
                        void act(async () => {
                          await send(path, {
                            id: item.id,
                            revision: item.revision,
                            action: reviewing ? 'RETURN' : 'WITHDRAW',
                          });
                          await load(offset);
                        });
                    }}
                  >
                    {reviewing
                      ? t('退回修改', 'Return for changes')
                      : t('撤回申请', 'Withdraw request')}
                  </button>
                )}
              </div>
            ))}
            <button
              className={btn}
              disabled={!offset}
              onClick={() => void act(() => load(offset - 20))}
            >
              ←
            </button>
            <button className={btn} onClick={() => void act(() => load(offset))}>
              {t('刷新列表', 'Reload list')}
            </button>
            <button
              className={btn}
              disabled={items.length < 20}
              onClick={() => void act(() => load(offset + 20))}
            >
              →
            </button>
          </>
        )}
      </fieldset>
    </details>
  );
}
