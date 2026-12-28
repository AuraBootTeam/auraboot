import { useState } from 'react';
import { request } from '../services/reportDesignerService';
import { buttonClass, inputClass, useLabel } from './grid/GridSetup';
import { GrantPicker } from './GrantPicker';

type Decision = Record<'audience' | 'folder' | 'view' | 'export', boolean>;
export function scopeOf(role: string) {
  if (role === '*') return 'all';
  return /^@(user|department|department_tree):/.exec(role)?.[1] ?? 'role';
}
export function complete(role: string) {
  return (
    !!role.trim() &&
    (!role.startsWith('@') ||
      /^@(user|department|department_tree):[^,\s:]+(,[^,\s:]+)*$/.test(role))
  );
}
export function useScopes() {
  const t = useLabel();
  return {
    role: t('角色', 'Role'),
    user: t('指定成员', 'Members'),
    department: t('指定部门', 'Departments'),
    department_tree: t('部门及下级', 'Department and descendants'),
    all: t('租户内所有读者', 'All tenant readers'),
  } as Record<string, string>;
}
export function PublicationAudience({
  locked = false,
  role,
  grant,
  api,
  revision,
}: {
  locked?: boolean;
  role: string;
  grant: (role: string) => void;
  api: string;
  revision: number;
}) {
  const t = useLabel(),
    scopes = useScopes(),
    kind = scopeOf(role);
  const [simulate, toggle] = useState(false);
  return (
    <div className="space-y-3">
      <fieldset disabled={locked} className="space-y-3">
        <label>
          {t('分享对象', 'Share with')}{' '}
          <select
            className={inputClass}
            value={kind}
            onChange={(e) => {
              const k = e.target.value;
              grant(k === 'role' ? '' : k === 'all' ? '*' : '@' + k + ':');
            }}
          >
            {Object.entries(scopes).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {kind === 'role' && (
          <label className="ml-3">
            {t('可读角色编码', 'Reader role code')}{' '}
            <input className={inputClass} value={role} onChange={(e) => grant(e.target.value)} />
          </label>
        )}
        {kind !== 'all' && (
          <div data-testid="share-target">
            <GrantPicker
              key={kind}
              kind={kind}
              single={kind === 'role'}
              subject={kind === 'role' ? role : role.slice(kind.length + 2)}
              onChange={(v) => grant(kind === 'role' ? v : '@' + kind + ':' + v)}
            />
          </div>
        )}
      </fieldset>
      <button
        type="button"
        className={buttonClass}
        aria-expanded={simulate}
        onClick={() => toggle(!simulate)}
      >
        {t('模拟读者', 'Simulate reader')}
      </button>
      {simulate && (
        <Simulation
          key={JSON.stringify([api, revision, role])}
          api={api}
          revision={revision}
          role={role}
        />
      )}
    </div>
  );
}
function Simulation({ role, api, revision }: { role: string; api: string; revision: number }) {
  const t = useLabel();
  const [user, pick] = useState(''),
    [busy, wait] = useState(false),
    [result, set] = useState<Decision | null>();
  const labels = {
    audience: t('发布范围', 'Audience'),
    folder: t('目录可见', 'Directory'),
    view: t('阅读', 'View'),
    export: t('导出', 'Export'),
  };
  async function check() {
    wait(true);
    set(undefined);
    try {
      set(
        await request<Decision>(api + '/simulate', {
          method: 'POST',
          body: JSON.stringify({ role: role.trim(), revision, user }),
        }),
      );
    } catch {
      set(null);
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset
      data-testid="simulate-reader"
      disabled={busy}
      className="space-y-2 rounded border p-3"
    >
      <legend>{t('选择一名成员核对权限', 'Check access for one member')}</legend>
      <GrantPicker
        kind="user"
        single
        subject={user}
        onChange={(v) => {
          pick(v);
          set(undefined);
        }}
      />
      <button
        type="button"
        className={buttonClass}
        disabled={!user || !complete(role)}
        onClick={check}
      >
        {t('检查权限', 'Check access')}
      </button>
      <p className="text-sm text-slate-600">
        {t(
          '模拟当前发布范围、目录和功能权限。实际数据按读者查询权限过滤。',
          'Checks audience, directory and feature access. Reader data permissions still apply.',
        )}
      </p>
      {result === null && (
        <p role="alert">
          {t('请核对成员、范围和版本后重试', 'Verify member, audience and revision')}
        </p>
      )}
      {result && (
        <div role="status" className="flex flex-wrap gap-3">
          {(Object.keys(labels) as (keyof Decision)[]).map((k) => (
            <span key={k} className={result[k] ? 'text-green-800' : 'text-red-800'}>
              {labels[k]} · {result[k] ? t('允许', 'Allowed') : t('拒绝', 'Denied')}
            </span>
          ))}
        </div>
      )}
    </fieldset>
  );
}
