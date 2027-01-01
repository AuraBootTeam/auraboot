import React, { useState } from 'react';
import { usePermission } from '~/contexts/AuthContext';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import type { SavedView, ViewConfig } from '~/framework/smart/types/savedView';
import { savedViewService } from '~/shared/services/savedViewService';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import { confirmDialog } from '~/utils/confirmDialog';
import { writeRuntimeState } from './workbenchBlockUtils';

type Config = { table: string; fields: string[]; hint?: Record<string, string> };
type Props = {
  runtime: SchemaRuntime;
  config: Config;
  fields: NonNullable<BlockConfig['fields']>;
  search: () => Promise<void>;
};

export function filterSnapshot(
  form: Record<string, unknown>,
  allowed: string[],
  optional: string[],
  hidden: string[],
): ViewConfig {
  return {
    filters: allowed.flatMap((fieldCode) => {
      const value = form[fieldCode];
      return typeof value === 'string' && value.trim() && value.length <= 128
        ? [{ fieldCode, operator: 'eq' as const, value }]
        : [];
    }),
    columns: optional.map((fieldCode) => ({ fieldCode, visible: !hidden.includes(fieldCode) })),
  };
}

// A saved configuration is data, never executable DSL or a replacement for the page definition.
export function restoreFilterSnapshot(view: ViewConfig, allowed: string[], optional: string[]) {
  const values = new Map<string, string>();
  for (const item of view.filters ?? []) {
    if (
      !allowed.includes(item.fieldCode) ||
      item.operator !== 'eq' ||
      typeof item.value !== 'string' ||
      !item.value.trim() ||
      item.value.length > 128 ||
      values.has(item.fieldCode)
    )
      throw new Error('Invalid filter');
    values.set(item.fieldCode, item.value);
  }
  const hidden = optional.filter((key) =>
    view.columns?.some((c) => c.fieldCode === key && c.visible === false),
  );
  return { values, hidden };
}

export function PersonalFilterViews({ runtime, config, fields, search }: Props) {
  const read = usePermission('dashboard.saved_view.read');
  const manage = usePermission('dashboard.saved_view.update');
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const { modelCode, pageKey, blocks } = runtime.getSchema();
  const table = blocks?.find((b) => b.id === config.table && b.blockType === 'table');
  const pref = table?.props?.columnPreferences;
  if (
    !read ||
    !modelCode ||
    !pageKey ||
    !pref?.bind ||
    !Array.isArray(pref.fields) ||
    !Array.isArray(config.fields)
  )
    return null;
  const identity = { modelCode, pageKey };
  const context = runtime.getContext();
  const locale = context.locale || 'zh-CN';
  const t = context.t || ((key: string) => key);
  const label = (zh: string, en: string) => (locale.startsWith('zh') ? zh : en);
  const columns = (
    Array.isArray(table?.columns) ? table.columns : (table?.table?.columns ?? [])
  ).filter((c) => pref.fields.includes(c.field));
  const optional = columns.map((c) => c.field);
  const allowed = fields.filter((f) => config.fields.includes(f.field)).map((f) => f.field);
  const state = (context.state ?? {}) as Record<string, unknown>;
  const hidden = Array.isArray(state[pref.bind]) ? (state[pref.bind] as string[]) : [];
  const belongs = (v: SavedView) =>
    v.scope === 'personal' &&
    v.pageKey === pageKey &&
    v.modelCode === modelCode &&
    v.viewType === 'table';
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch {
      setError(
        label(
          '操作未完成，请重新打开视图并检查权限或网络。',
          'Unable to complete. Reopen views and check access or connection.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  function toggle() {
    setOpen(!open);
    if (open) return;
    setViews([]);
    void run(async () =>
      setViews((await savedViewService.getPersonalViews(identity)).filter(belongs)),
    );
  }
  function save() {
    const title = name.trim();
    if (!title || views.some((v) => v.name === title)) {
      setError(label('请输入尚未使用的名称。', 'Choose an unused name.'));
      return;
    }
    void run(async () => {
      const viewConfig = filterSnapshot(runtime.getContext().form ?? {}, allowed, optional, hidden);
      const view = await savedViewService.createView({
        name: title,
        ...identity,
        scope: 'personal',
        viewType: 'table',
        viewConfig,
      });
      if (!belongs(view)) throw new Error('Unexpected view');
      setViews((prev) => [view, ...prev]);
      setName('');
      setNotice(label('个人视图已保存', 'Personal view saved'));
    });
  }
  function apply(pid: string) {
    void run(async () => {
      const current = await savedViewService.getView(pid);
      if (!belongs(current) || current.pid !== pid || !current.viewConfig)
        throw new Error('Unexpected view');
      const snapshot = restoreFilterSnapshot(current.viewConfig, allowed, optional);
      for (const field of fields) {
        const value = snapshot.values.get(field.field) ?? null;
        runtime.getStateManager().updateField(runtime.getScopeId(), field.field, value);
        const bind = (field as { bindState?: string }).bindState;
        if (bind) writeRuntimeState(runtime, bind, value);
      }
      writeRuntimeState(runtime, pref.bind, snapshot.hidden);
      await search();
      setOpen(false);
    });
  }
  function remove(view: SavedView) {
    void run(async () => {
      if (
        !(await confirmDialog({
          content: label('删除个人视图「' + view.name + '」？', 'Delete view “' + view.name + '”?'),
          variant: 'danger',
        }))
      )
        return;
      await savedViewService.deleteView(view.pid);
      setViews((prev) => prev.filter((v) => v.pid !== view.pid));
      setNotice(label('视图已删除', 'View deleted'));
    });
  }
  return (
    <div className="border-border border-b py-1 text-sm">
      <button
        type="button"
        className="text-accent min-h-10 font-medium"
        disabled={busy}
        aria-expanded={open}
        onClick={toggle}
      >
        {label('我的视图', 'My views')} <span aria-hidden>{open ? '−' : '+'}</span>
      </button>
      {open && (
        <fieldset disabled={busy} className="min-w-0 space-y-2 pb-3">
          {views.map((v) => (
            <div key={v.pid} className="flex items-center gap-2">
              <button
                type="button"
                className="rounded-control bg-subtle text-text-1 hover:bg-hover min-h-11 min-w-0 flex-1 px-3 text-left break-all"
                onClick={() => apply(v.pid)}
              >
                {v.name}
              </button>
              {manage && (
                <button
                  type="button"
                  className="text-text-3 hover:text-status-red min-h-11 px-2"
                  aria-label={label('删除视图 ', 'Delete view ') + v.name}
                  onClick={() => remove(v)}
                >
                  {label('删除', 'Delete')}
                </button>
              )}
            </div>
          ))}
          {config.hint && (
            <p className="text-text-3 text-xs">{getLocalizedText(config.hint, locale, t)}</p>
          )}
          <div className="flex flex-wrap gap-x-4">
            {columns.map((c) => (
              <label key={c.field} className="flex min-h-10 items-center gap-2">
                <input
                  type="checkbox"
                  checked={!hidden.includes(c.field)}
                  onChange={(e) =>
                    writeRuntimeState(
                      runtime,
                      pref.bind,
                      e.target.checked
                        ? hidden.filter((key) => key !== c.field)
                        : [...hidden, c.field],
                    )
                  }
                />
                {getLocalizedText(c.label || c.field, locale, t)}
              </label>
            ))}
          </div>
          {manage && (
            <div className="flex gap-2">
              <input
                className="border-border rounded-control bg-panel min-w-0 flex-1 border px-3"
                aria-label={label('视图名称', 'View name')}
                placeholder={label('输入视图名称', 'Enter view name')}
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                type="button"
                className="bg-accent rounded-control min-h-11 px-3 text-white disabled:opacity-50"
                disabled={!name.trim()}
                onClick={save}
              >
                {label('保存视图', 'Save view')}
              </button>
            </div>
          )}
          {error && (
            <p role="alert" className="text-status-red">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="text-status-green">
              {notice}
            </p>
          )}
        </fieldset>
      )}
    </div>
  );
}
