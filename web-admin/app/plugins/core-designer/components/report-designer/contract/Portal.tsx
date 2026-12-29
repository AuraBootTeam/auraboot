import { RetentionBatch } from './DeliveryPolicy';
import { GrantPicker } from './GrantPicker';
import { useEffect, useRef, useState } from 'react';
import { request } from '../services/reportDesignerService';
import { useLabel, inputClass, buttonClass } from './grid/GridSetup';
import { Star, Link2 } from 'lucide-react';
export type Place = {
  folder: string;
  revision: number;
  export: boolean;
  entry: boolean;
  schedule: boolean;
  print: boolean;
  share: boolean;
};
type Item = { pid: string; place: Place; fill?: boolean };
type Visit = { pid: string; favorite: boolean; seen?: string };
const api = '/api/report-portal';
export function verifyShare(pid: string) {
  return send({ action: 'SHARE', pid });
}
function send(body: unknown, admin = false) {
  return request<boolean>(api + (admin ? '/admin' : ''), {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
export function useVisit(pid: string) {
  const previous = useRef('');
  useEffect(() => {
    if (previous.current !== pid) {
      previous.current = pid;
      void send({ action: 'OPEN', pid }).catch(() => {
        previous.current = '';
      });
    }
  }, [pid]);
}
export function usePortal<T extends Item>(items?: T[]) {
  const t = useLabel();
  const [mode, select] = useState('all'),
    [folder, choose] = useState(''),
    [visits, set] = useState<Visit[]>([]),
    [message, feedback] = useState('');
  const unavailable = t('个人记录暂不可用', 'History unavailable');
  useEffect(() => {
    if (!items) return;
    let live = true;
    request<Visit[]>(api)
      .then((rows) => {
        if (live) set(rows);
      })
      .catch(() => {
        if (live) feedback(unavailable);
      });
    return () => {
      live = false;
    };
  }, [items, unavailable]);
  const favorites = new Set(visits.filter((v) => v.favorite).map((v) => v.pid));
  const recent = new Map(visits.filter((v) => v.seen).map((v, i) => [v.pid, i]));
  const paths = new Set<string>();
  for (const item of items ?? []) {
    const parts = item.place.folder.split('/');
    if (item.place.folder) parts.forEach((_, i) => paths.add(parts.slice(0, i + 1).join('/')));
  }
  const rows = (items ?? []).filter(
    (r) =>
      (!folder || r.place.folder === folder || r.place.folder.startsWith(folder + '/')) &&
      (mode === 'recent'
        ? recent.has(r.pid)
        : mode === 'favorites'
          ? favorites.has(r.pid)
          : mode === 'entry'
            ? r.fill && r.place.entry
            : true),
  );
  if (mode === 'recent') rows.sort((a, b) => (recent.get(a.pid) ?? 0) - (recent.get(b.pid) ?? 0));
  async function toggle(pid: string) {
    const favorite = !favorites.has(pid);
    try {
      await send({ action: 'FAVORITE', pid, favorite });
      set((old) =>
        old.some((v) => v.pid === pid)
          ? old.map((v) => (v.pid === pid ? { ...v, favorite } : v))
          : [...old, { pid, favorite }],
      );
      feedback('');
    } catch {
      feedback(t('无法保存收藏，请刷新', 'Refresh to update favorites'));
    }
  }
  async function share(pid: string) {
    try {
      await verifyShare(pid);
      const url = new URL('/reports/view/' + encodeURIComponent(pid), location.origin).href;
      try {
        await navigator.clipboard.writeText(url);
        feedback(t('链接已复制，仅授权成员可读', 'Link copied for authorized readers'));
      } catch {
        feedback(url);
      }
    } catch {
      feedback(t('分享前请刷新并检查权限', 'Check access before sharing'));
    }
  }
  const navigation = (
    <nav className="flex flex-wrap items-center gap-2 rounded-xl border bg-white p-3 text-sm">
      {[
        ['all', t('全部报表', 'All reports')],
        ['favorites', t('我的收藏', 'Favorites')],
        ['recent', t('最近访问', 'Recent')],
        ['entry', t('填报中心', 'Data entry')],
        ['tasks', t('任务与订阅', 'Jobs and subscriptions')],
      ].map(([id, title]) => (
        <button
          key={id}
          aria-pressed={mode === id}
          className={mode === id ? 'report-action' : 'rounded px-3 py-2 hover:bg-slate-100'}
          onClick={() => select(id)}
        >
          {title}
        </button>
      ))}
      <select
        className={inputClass + ' ml-auto max-w-full'}
        aria-label={t('业务目录', 'Folder')}
        value={folder}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">{t('全部目录', 'All folders')}</option>
        {Array.from(paths)
          .sort()
          .map((p) => (
            <option key={p}>{p}</option>
          ))}
      </select>
      {message && (
        <p className="w-full break-all text-blue-800" role="status">
          {message}
        </p>
      )}
    </nav>
  );
  function actions(r: T) {
    const active = favorites.has(r.pid);
    return (
      <div className="flex items-center gap-1 text-slate-600">
        <button
          aria-pressed={active}
          aria-label={active ? t('取消收藏', 'Unfavorite') : t('收藏报表', 'Favorite report')}
          className="rounded p-2 hover:bg-slate-100"
          onClick={() => void toggle(r.pid)}
        >
          <Star size={16} className={active ? 'fill-amber-400 text-amber-600' : ''} />
        </button>
        {r.place.share && (
          <button
            aria-label={t('复制分享链接', 'Copy link')}
            className="rounded p-2 hover:bg-slate-100"
            onClick={() => void share(r.pid)}
          >
            <Link2 size={16} />
          </button>
        )}
      </div>
    );
  }
  return { rows, navigation, actions, mode, message };
}
type Policy = {
  folder: string;
  revision: number;
  kind: string;
  subject: string;
  allow_export: boolean;
  allow_entry: boolean;
  allow_schedule: boolean;
  allow_print: boolean;
  allow_share: boolean;
};
type Admin = {
  retention?: {
    hours: number;
    audit_days: number;
    dry_run: boolean;
    batch_size: number;
    publications: number;
    datasets: number;
    runs: number;
    seals: number;
    due: number;
    purge: number;
    jobs: number;
    receipts: number;
    files: number;
    file_bytes: number;
    due_bytes: number;
  };
  reports: {
    pid: string;
    title: string;
    folder: string;
    revision: number;
    readers: number;
    visits: number;
  }[];
  folders: Policy[];
  events: {
    action: string;
    actor: string;
    created_at: string;
    folder?: string;
    report_pid?: string;
  }[];
};
const initial = {
  folder: '',
  revision: 0,
  kind: 'all',
  subject: '',
  allow_export: true,
  allow_entry: true,
  allow_schedule: true,
  allow_print: false,
  allow_share: false,
};
export function PortalAdmin() {
  const t = useLabel();
  const [data, show] = useState<Admin>(),
    [pid, select] = useState(''),
    [path, set] = useState(''),
    [rule, edit] = useState<Policy>(initial),
    [message, feedback] = useState(''),
    [busy, wait] = useState(false);
  const retention = data?.retention;
  const report = data?.reports.find((r) => r.pid === pid);
  async function refresh(body?: unknown, preserveEdits = false) {
    wait(true);
    try {
      if (body) await send(body, true);
      const next = await request<Admin>(api + '/admin');
      show(next);
      if (preserveEdits) return;
      edit(
        (old) =>
          next.folders.find((f) => f.folder === old.folder) ?? { ...initial, folder: old.folder },
      );
      feedback(body ? t('已保存，读者权限已更新', 'Saved and applied') : '');
    } catch {
      feedback(
        t(
          '保存或读取失败，请刷新后核对版本、路径和授权对象',
          'Refresh and check revision, path and grant',
        ),
      );
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="rounded-xl border bg-white p-4 text-sm"
      onToggle={(e) => {
        if (e.currentTarget.open && !data) void refresh();
      }}
    >
      <summary className="cursor-pointer font-semibold">
        {t('目录管理与访问统计', 'Folders and readership')}
      </summary>
      {message && (
        <p role="status" className="mt-3">
          {message}
        </p>
      )}
      {data && (
        <fieldset disabled={busy} className="mt-4 min-w-0 space-y-4">
          {retention && (
            <section
              data-testid="retention"
              className="space-y-2 rounded-lg bg-slate-50 p-3 tabular-nums"
            >
              <h3 className="font-semibold">
                {t('当前环境 · 留存与清理', 'Current environment · Retention')} ·{' '}
                {retention.dry_run ? t('仅演练', 'Dry run') : t('自动清理', 'Automatic')}
              </h3>
              <p>
                {t('新运行保留小时', 'Hours for new runs')} {retention.hours} ·{' '}
                {t('到期后审计天数', 'Audit days after expiry')} {retention.audit_days} ·{' '}
                {t('每阶段批量上限', 'Batch per stage')} {retention.batch_size}
              </p>
              <p>
                {t('报表版本', 'Report revisions')} {retention.publications} ·{' '}
                {t('数据集版本', 'Dataset revisions')} {retention.datasets} · {t('运行', 'Runs')}{' '}
                {retention.runs} · {t('封存', 'Seals')} {retention.seals} · {t('任务', 'Jobs')}{' '}
                {retention.jobs} · {t('回执', 'Receipts')} {retention.receipts}
              </p>
              <p>
                {t('文件', 'Files')} {retention.files} ({retention.file_bytes} B) ·{' '}
                {t('待清除内容', 'Due for scrubbing')} {retention.due} ({retention.due_bytes} B) ·{' '}
                {t('待删除运行记录', 'Due for deletion')} {retention.purge}
              </p>
              <RetentionBatch dry={retention.dry_run} />
              <button
                className="text-blue-700 underline"
                type="button"
                onClick={() => void refresh(undefined, true)}
              >
                {t('重新演练（只读）', 'Refresh dry run')}
              </button>
            </section>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={inputClass + ' max-w-full'}
              aria-label={t('管理报表', 'Manage report')}
              value={pid}
              onChange={(e) => {
                select(e.target.value);
                set(data.reports.find((r) => r.pid === e.target.value)?.folder ?? '');
              }}
            >
              <option value="">{t('选择报表', 'Select report')}</option>
              {data.reports.map((r) => (
                <option value={r.pid} key={r.pid}>
                  {r.title}
                </option>
              ))}
            </select>
            <input
              className={inputClass}
              placeholder={t('留空移回根目录', 'Empty for root')}
              aria-label={t('移动到目录', 'Move to folder')}
              value={path}
              onChange={(e) => set(e.target.value)}
            />
            <button
              className={buttonClass}
              disabled={!report}
              onClick={() =>
                void refresh({ action: 'MOVE', pid, folder: path, revision: report?.revision })
              }
            >
              {t('移动报表', 'Move report')}
            </button>
            {report && (
              <span>
                {t('读者', 'Readers')} {report.readers} · {t('访问', 'Visits')} {report.visits}
              </span>
            )}
          </div>
          <p>
            {t(
              '目录最多五层，用 / 分隔。每层可选同类对象最多 20 个，满足其中任一即可。读者须同时满足发布范围和各层授权。',
              'Up to five levels separated by /. Select up to 20 roles, departments or members per level. Readers must match the publication and at least one selection at each restricted level.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              className={inputClass}
              list="report-folders"
              value={rule.folder}
              aria-label={t('授权目录', 'Policy folder')}
              placeholder={t('销售/华东', 'Sales/East')}
              onChange={(e) =>
                edit(
                  data.folders.find((f) => f.folder === e.target.value) ?? {
                    ...initial,
                    folder: e.target.value,
                  },
                )
              }
            />
            <datalist id="report-folders">
              {data.folders.map((f) => (
                <option key={f.folder} value={f.folder} />
              ))}
            </datalist>
            <select
              className={inputClass}
              value={rule.kind}
              aria-label={t('授权对象', 'Grant type')}
              onChange={(e) => edit({ ...rule, kind: e.target.value, subject: '' })}
            >
              <option value="all">{t('继承范围', 'Inherit audience')}</option>
              <option value="role">{t('角色', 'Role')}</option>
              <option value="department">{t('仅直属部门', 'Direct department only')}</option>
              <option value="department_tree">
                {t('部门及下级', 'Department and descendants')}
              </option>
              <option value="user">{t('个人', 'User')}</option>
            </select>
            {rule.kind === 'department_tree' && (
              <p>
                {t(
                  '包含所选部门及其全部在用下级部门。组织调整后，访问权限随之更新。',
                  'Includes the selected departments and active descendants. Access follows changes to the organization.',
                )}
              </p>
            )}
            {rule.kind !== 'all' && (
              <GrantPicker
                key={JSON.stringify([rule.folder, rule.kind, rule.revision])}
                kind={rule.kind}
                subject={rule.subject}
                onChange={(subject) => edit({ ...rule, subject })}
              />
            )}
            {(
              [
                'allow_export',
                'allow_entry',
                'allow_schedule',
                'allow_print',
                'allow_share',
              ] as const
            ).map((k, i) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={rule[k]}
                  onChange={(e) => edit({ ...rule, [k]: e.target.checked })}
                />{' '}
                {
                  [
                    t('导出', 'Export'),
                    t('填报', 'Entry'),
                    t('订阅', 'Subscribe'),
                    t('打印副本', 'Print copy'),
                    t('分享链接', 'Share link'),
                  ][i]
                }
              </label>
            ))}
            <button
              className={buttonClass}
              disabled={!rule.folder || (rule.kind !== 'all' && !rule.subject)}
              onClick={() =>
                void refresh({
                  action: 'POLICY',
                  folder: rule.folder,
                  revision: rule.revision,
                  kind: rule.kind,
                  subject: rule.subject,
                  export: rule.allow_export,
                  entry: rule.allow_entry,
                  schedule: rule.allow_schedule,
                  print: rule.allow_print,
                  share: rule.allow_share,
                })
              }
            >
              {t('保存目录授权', 'Apply policy')}
            </button>
          </div>
          <details>
            <summary>{t('最近 100 次操作', 'Last 100 events')}</summary>
            <ul className="max-h-56 overflow-auto">
              {data.events.map((e, i) => (
                <li className="border-b py-1 break-all" key={i}>
                  {new Date(e.created_at).toLocaleString()} · {e.actor} ·{' '}
                  {e.action === 'QUEUE_CANCEL'
                    ? t('取消队列任务', 'Queue cancellation')
                    : e.action === 'QUEUE_RETRY'
                      ? t('立即重试任务', 'Queue retry')
                      : e.action}{' '}
                  · {data.reports.find((r) => r.pid === e.report_pid)?.title} {e.folder}
                </li>
              ))}
            </ul>
          </details>
        </fieldset>
      )}
    </details>
  );
}
