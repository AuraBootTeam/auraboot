import { useEffect, useRef, useState } from 'react';
import { request } from '../../services/reportDesignerService';
import { buttonClass as button, inputClass as input, useLabel } from '../grid/GridSetup';
import type { usePanel } from './Panel';
import { capture, checkSelections, type Plans, type Entry } from './queryPlans';
import { restoreQuery } from './engine';

export function PersonalQueries({
  scope,
  ctx,
}: {
  scope: string;
  ctx: ReturnType<typeof usePanel>;
}) {
  const t = useLabel();
  const [saved, set] = useState<Plans>(),
    [name, rename] = useState(''),
    [busy, wait] = useState(false),
    [failure, fail] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const url = '/api/user-preferences/report.plans.' + scope;
  const label = name.trim(),
    unique = label && !saved?.items.some((e) => e.name === label);
  async function run(fn: (signal: AbortSignal) => Promise<void>) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    wait(true);
    fail('');
    try {
      await fn(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : 'ERROR');
    } finally {
      current.current = null;
      if (!controller.signal.aborted) wait(false);
    }
  }
  async function load(signal: AbortSignal) {
    const { value } = await request<{ value: Plans | null }>(url, { signal });
    set(value ?? { version: 0, items: [] });
  }
  async function persist(items: Entry[], signal: AbortSignal) {
    const value = { version: saved!.version + 1, items };
    try {
      await request(url, { method: 'PUT', signal, body: JSON.stringify({ value }) });
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof Error && error.name === 'REPORT_QUERY_CONFLICT')
        throw Error('REPORT_QUERY_CONFLICT');
      // A localized preference response may omit the original business code.
      const remote = await request<{ value: Plans | null }>(url, { signal });
      if ((remote.value?.version ?? 0) !== saved!.version) throw Error('REPORT_QUERY_CONFLICT');
      throw error;
    }
    set(value);
    rename('');
  }
  async function apply(entry: Entry, signal: AbortSignal) {
    const draft = restoreQuery(ctx.panel, ctx.parameters, ctx.state, entry.values);
    await checkSelections(ctx.publication!, ctx.panel, ctx.parameters, draft, signal);
    if (!signal.aborted) ctx.restore(entry.values);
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
          <div role="alert" className="text-amber-800">
            {failure.includes('REPORT_QUERY_CONFLICT')
              ? t('方案已在其他窗口更新，请重新读取', 'Queries changed elsewhere. Reload first.')
              : failure === 'STALE'
                ? t('方案存在失效条件，请重新选择', 'Some filters are no longer available')
                : failure === 'BUDGET'
                  ? t('候选核验超限，请缩小范围', 'Too many choices to verify')
                  : t('方案读写失败，请重试', 'Could not access saved queries')}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} onClick={() => void run(load)}>
            {t('重新读取', 'Reload queries')}
          </button>
          {saved && (
            <>
              <input
                className={input}
                maxLength={32}
                value={name}
                aria-label={t('方案名称', 'Query name')}
                placeholder={t('输入新方案名或重命名', 'New name')}
                onChange={(e) => rename(e.target.value)}
              />
              <button
                type="button"
                className={button}
                disabled={!unique || ctx.invalid || saved.items.length >= 20}
                onClick={() =>
                  void run((signal) =>
                    persist(
                      [
                        ...saved.items,
                        { name: label, values: capture(ctx.parameters, ctx.state), pinned: false },
                      ],
                      signal,
                    ),
                  )
                }
              >
                {t('保存当前条件', 'Save filters')}
              </button>
              <span className="text-xs">{saved.items.length} / 20</span>
            </>
          )}
        </div>
        {saved &&
          [...saved.items]
            .sort((a, b) => Number(b.pinned) - Number(a.pinned))
            .map((entry) => {
              const replace = (patch: Partial<Entry>) =>
                void run((signal) =>
                  persist(
                    saved.items.map((x) => (x === entry ? { ...entry, ...patch } : x)),
                    signal,
                  ),
                );
              return (
                <div key={entry.name} className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={button + ' font-medium text-blue-800'}
                    onClick={() => void run((signal) => apply(entry, signal))}
                  >
                    {entry.name}
                  </button>
                  <button
                    type="button"
                    className={button}
                    aria-pressed={entry.pinned}
                    onClick={() => replace({ pinned: !entry.pinned })}
                  >
                    {entry.pinned ? t('取消置顶', 'Unpin') : t('置顶', 'Pin')}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={!unique}
                    onClick={() => replace({ name: label })}
                  >
                    {t('重命名', 'Rename')}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={ctx.invalid}
                    onClick={() => replace({ values: capture(ctx.parameters, ctx.state) })}
                  >
                    {t('更新条件', 'Update filters')}
                  </button>
                  <button
                    type="button"
                    className={button}
                    onClick={() =>
                      void run((signal) =>
                        persist(
                          saved.items.filter((x) => x !== entry),
                          signal,
                        ),
                      )
                    }
                  >
                    {t('删除方案', 'Delete query')}
                  </button>
                </div>
              );
            })}
      </fieldset>
    </details>
  );
}
