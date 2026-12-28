import { useEffect, useState } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, useLabel } from './grid/GridSetup';
import { PublicationAudience, complete, scopeOf, useScopes } from './PublicationAudience';
import { ReviewPanel } from './ReviewPanel';
type Entry = {
  generation: number;
  revision: number;
  role: string;
  title: string;
  action: 'PUBLISH' | 'ROLLBACK' | 'WITHDRAW';
  created: string;
  restoredFrom?: number;
};
export function PublicationPanel({
  pid,
  revision,
  blocked,
  status,
}: {
  pid: string;
  revision: number;
  blocked: boolean;
  status: string;
}) {
  const api = '/api/report-publications/' + encodeURIComponent(pid);
  const [managed, lock] = useState(false);
  const [intent, setIntent] = useState<{ name: string; role: string }>();
  const [entries, set] = useState<Entry[]>();
  const [busy, wait] = useState(false),
    [error, fail] = useState(false),
    [role, grant] = useState('');
  const t = useLabel(),
    scopes = useScopes();
  const direct = typeof window !== 'undefined' && window.location.hash === '#publish';
  const loaded = !!entries;
  useEffect(() => {
    if (direct && loaded) document.getElementById('publish')?.scrollIntoView({ block: 'start' });
  }, [direct, loaded]);
  useEffect(() => {
    let live = true;
    set(undefined);
    setIntent(undefined);
    Promise.all([
      request<Entry[]>(api),
      request<{ reader?: { name: string; role: string } }>(
        '/api/report-analysis/intent/' + encodeURIComponent(pid),
      ),
    ])
      .then(([list, target]) => {
        if (live) {
          set(list);
          setIntent(target.reader);
          grant(target.reader?.role ?? list[0]?.role ?? '');
        }
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [api, pid]);
  const head = entries?.[0],
    active = head && head.action !== 'WITHDRAW';
  const names = {
    PUBLISH: t('发布', 'Publish'),
    ROLLBACK: t('回滚', 'Rollback'),
    WITHDRAW: t('撤回', 'Withdraw'),
  };
  async function change(action: Entry['action'], restore?: number) {
    if (!entries || busy || (blocked && action === 'PUBLISH')) return;
    wait(true);
    fail(false);
    try {
      const item = await request<Entry>(api, {
        method: 'POST',
        body: JSON.stringify({
          action,
          expected: head?.generation ?? 0,
          revision,
          restore,
          role: role.trim(),
        }),
      });
      set([item, ...entries]);
      grant(item.role);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <details
      id="publish"
      open={direct || undefined}
      data-testid="publication"
      className="rounded-lg border bg-white p-4"
    >
      <summary className="cursor-pointer font-semibold">
        {t('发布与授权', 'Publication and access')} ·{' '}
        {active ? 'v' + head.revision : t('未发布', 'Offline')}
      </summary>
      <p className="mt-3 text-sm" data-testid="release-quality">
        {t('发布前质量检查', 'Pre-publication checks')} · {status}
      </p>
      <fieldset disabled={busy || !entries} className="mt-4 space-y-3">
        {intent && (
          <p data-testid="publication-intent" className="rounded bg-blue-50 p-2">
            {t('申请指定读者，仅可按此角色发布', 'Requested role required for publication')} ·{' '}
            {intent.name} ({intent.role})
          </p>
        )}
        <PublicationAudience
          locked={!!intent}
          key={head?.generation ?? 0}
          role={role}
          grant={grant}
          api={api}
          revision={revision}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            className={buttonClass}
            disabled={blocked || managed || !complete(role) || (!!intent && role !== intent.role)}
            onClick={() => change('PUBLISH')}
          >
            {t('发布当前版本', 'Publish revision')} v{revision}
          </button>
          {active && (
            <>
              <a className="text-blue-700 underline" href={'/reports/view/' + pid}>
                {t('打开阅读器', 'Open reader')}
              </a>
              <button className={buttonClass} onClick={() => change('WITHDRAW')}>
                {t('撤回发布', 'Withdraw release')}
              </button>
            </>
          )}
        </div>
        <p className="text-slate-600">
          {t(
            '仅具备查看权限且符合目录授权的对象可读。回滚仅恢复内容，保留当前授权。',
            'Readers also need view and directory access. Rollback keeps current access.',
          )}
        </p>
        {entries?.map((e) => (
          <div key={e.generation} className="flex flex-wrap items-center gap-4 border-t py-2">
            <strong>
              #{e.generation} · {names[e.action]} v{e.revision}
            </strong>
            <span>{e.title}</span>
            <span>
              {e.role.startsWith('@')
                ? scopes[scopeOf(e.role)] + ' · ' + e.role.split(',').length
                : e.role === '*'
                  ? scopes.all
                  : e.role}
            </span>
            <time>{new Date(e.created).toLocaleString()}</time>
            {!managed && active && e !== head && e.action !== 'WITHDRAW' && (
              <button className={buttonClass} onClick={() => change('ROLLBACK', e.generation)}>
                {t('恢复发布', 'Restore release')} #{e.generation}
              </button>
            )}
          </div>
        ))}
        {entries && (
          <ReviewPanel
            blocked={blocked || !complete(role)}
            pid={pid}
            role={role}
            revision={revision}
            entries={entries}
            lock={lock}
            refresh={async () => {
              const list = await request<Entry[]>(api);
              set(list);
              grant(list[0]?.role ?? role);
            }}
          />
        )}
      </fieldset>
      {error && (
        <p role="alert">
          {t(
            '请核对分享对象、依赖和版本，刷新后重试。',
            'Check role, dependencies and revision, then reload.',
          )}
        </p>
      )}
    </details>
  );
}
