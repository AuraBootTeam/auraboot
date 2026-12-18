import { useState } from 'react';
import { userPreferenceService } from '~/shared/services/userPreferenceService';
import { buttonClass as button, inputClass as input, useLabel } from '../grid/GridSetup';
import type { usePanel } from './Panel';
import type { Values } from './engine';
type Entry = { name: string; values: Values };
export function PersonalQueries({
  scope,
  ctx,
}: {
  scope: string;
  ctx: ReturnType<typeof usePanel>;
}) {
  const t = useLabel();
  const [saved, set] = useState<Entry[]>(),
    [name, rename] = useState(''),
    [busy, wait] = useState(false),
    [failure, fail] = useState(false);
  const key = 'report.query.' + scope;
  const label = name.trim();
  async function run(fn: () => Promise<void>) {
    wait(true);
    fail(false);
    try {
      await fn();
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  async function load() {
    const data = await userPreferenceService.get<Entry[]>(key);
    if (data && !Array.isArray(data)) throw Error('TYPE');
    set(
      (data ?? [])
        .filter((x) => x && typeof x.name === 'string' && x.values && typeof x.values === 'object')
        .slice(0, 20),
    );
  }
  async function persist(list: Entry[]) {
    await userPreferenceService.set(key, list);
    set(list);
    rename('');
  }
  function capture() {
    const values: Values = {};
    for (const p of ctx.parameters) {
      if (p.input !== 'user' || p.readOnly || ctx.state.disabled[p.id] || ctx.state.hidden[p.id])
        continue;
      values[p.id] = ctx.state.values[p.id] ?? '';
    }
    return persist([...(saved ?? []).filter((x) => x.name !== label), { name: label, values }]);
  }
  return (
    <details
      data-testid="personal-queries"
      onToggle={(e) => {
        if (e.currentTarget.open && !saved && !busy) void run(load);
      }}
    >
      <summary className="cursor-pointer text-blue-800">
        {t('个人查询方案', 'Personal queries')}
      </summary>
      <fieldset className="space-y-2 py-2" disabled={busy}>
        {failure && (
          <div role="alert">
            {t('方案读写失败，请重试', 'Could not access saved queries')}{' '}
            <button type="button" className={button} onClick={() => void run(load)}>
              {t('重新读取', 'Reload')}
            </button>
          </div>
        )}
        {saved && (
          <>
            <div className="flex items-center gap-2">
              <input
                className={input}
                maxLength={32}
                value={name}
                aria-label={t('方案名称', 'Query name')}
                onChange={(e) => rename(e.target.value)}
              />
              <button
                type="button"
                className={button}
                disabled={
                  !label || ctx.invalid || saved.length >= 20 || saved.some((x) => x.name === label)
                }
                onClick={() => void run(capture)}
              >
                {t('保存当前条件', 'Save filters')}
              </button>
            </div>
            {saved.map((entry, i) => (
              <div key={entry.name} className="flex items-center gap-2">
                <button type="button" className={button} onClick={() => ctx.restore(entry.values)}>
                  {entry.name}
                </button>
                <button
                  type="button"
                  className={button}
                  onClick={() =>
                    void run(
                      persist.bind(
                        null,
                        saved.filter((_, j) => j !== i),
                      ),
                    )
                  }
                >
                  {t('删除方案', 'Delete query')}
                </button>
              </div>
            ))}
          </>
        )}
      </fieldset>
    </details>
  );
}
