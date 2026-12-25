import { useState, useEffect, useCallback, useRef } from 'react';
import { request } from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';
import { GrantPicker } from '~/plugins/core-designer/components/report-designer/contract/GrantPicker';
import {
  useLabel,
  buttonClass as btn,
  inputClass as input,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import type { Plan } from './exploration';

type Row = Record<string, unknown> & { pid: string; _reference: string; _followUp: string };
export function RecordActions({ dataset, manage }: { dataset: Plan['ds']; manage: boolean }) {
  const t = useLabel();
  const [rows, set] = useState<Row[]>([]),
    [page, jump] = useState(1),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  const path = '/api/report-portal/' + (manage ? '' : 'explore/') + 'follow-up';
  const latest = useRef(0);
  const load = useCallback(
    async (next: number, action = 'LIST', pid?: string) => {
      const generation = ++latest.current;
      wait(true);
      fail(false);
      try {
        const data = await request<Row[]>(path, {
          method: 'POST',
          body: JSON.stringify({ dataset, page: next, action, pid }),
        });
        if (generation !== latest.current) return;
        set(data);
        jump(next);
      } catch {
        if (generation !== latest.current) return;
        set([]);
        fail(true);
      } finally {
        if (generation === latest.current) wait(false);
      }
    },
    [dataset, path],
  );
  useEffect(() => {
    void load(1);
  }, [load]);
  return (
    <section data-testid="record-actions" className="space-y-2 overflow-auto rounded border p-3">
      <h3 className="font-semibold">
        {t('原始记录与个人跟进', 'Source records and personal follow-up')}
      </h3>
      {error ? (
        <p role="alert">
          {t(
            '无法确认原始记录，请检查加工步骤、权限或刷新后重试。',
            'Check transformations and permissions or reload.',
          )}
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {dataset.fields.map((f) => (
                <th key={f.id}>{f.label}</th>
              ))}
              <th>{t('收件箱', 'Inbox')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const done = r._followUp.toLowerCase() === 'acted',
                create = r._followUp === 'none';
              return (
                <tr key={r.pid} className="border-t">
                  {dataset.fields.map((f) => (
                    <td key={f.id}>{String(r[f.id] ?? '—')}</td>
                  ))}
                  <td>
                    {r._reference}{' '}
                    {done ? (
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
  pid: string;
  title: string;
  version: number;
  steward?: string;
  decision: number;
  idle: boolean;
  impact?: string;
  seen?: string;
};
export function AssetStewards() {
  const t = useLabel();
  const [assets, set] = useState<Asset[]>([]),
    [term, search] = useState(''),
    [filter, select] = useState(''),
    [pid, pick] = useState(''),
    [user, assign] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  const visible = assets.filter(
    (a) =>
      a.title.toLowerCase().includes(term.trim().toLowerCase()) &&
      (!filter || (filter === 'idle' ? a.idle : a.impact)),
  );
  const current = visible.find((a) => a.pid === pid);
  async function load(transfer = false) {
    const url = '/api/report-portal/stewards';
    wait(true);
    fail(false);
    try {
      if (transfer && current)
        await request(url, {
          method: 'POST',
          body: JSON.stringify({ report: pid, user, expected: current.decision }),
        });
      set(await request<Asset[]>(url));
      assign('');
    } catch {
      set([]);
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <details
      data-testid="asset-stewards"
      className="space-y-3 rounded border bg-white p-4"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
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
          onChange={(e) => search(e.target.value)}
        />
        <select
          aria-label={t('治理范围', 'Asset scope')}
          className={input}
          value={filter}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">{t('全部', 'All')}</option>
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
              {a.title} · v{a.version} · {a.pid.slice(-6)}
            </option>
          ))}
        </select>
        <button className={btn} disabled={busy} onClick={() => void load()}>
          {t('刷新资产', 'Reload assets')}
        </button>
      </div>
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
          {current.impact && (
            <p className="text-amber-800">
              {t(
                '依赖已升级或撤回，请检查绑定并复核结果',
                'Dependency changed or withdrawn. Review bindings and results',
              )}{' '}
              · {current.impact}
            </p>
          )}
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
                    '仅转交责任，保留现有权限？',
                    'Transfer responsibility and keep permissions unchanged?',
                  ),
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
