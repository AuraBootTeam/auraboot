import { useEffect, useState } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import type { ReportDocument } from './report';
import { useLabel, buttonClass } from './grid/GridSetup';
import { Coordinates } from './grid/coordinates';

type Draft = { code: string; version?: number; doc: ReportDocument; updated: number };
export function useRecovery({
  pid,
  version,
  code,
  doc,
  dirty,
  manage,
}: {
  pid?: string;
  version?: number;
  code: string;
  doc?: ReportDocument;
  dirty: boolean;
  manage: boolean;
}) {
  const { user, impersonation } = useAuth();
  const owner = user?.pid ?? user?.id;
  const key =
    manage && !impersonation && owner && user?.tenantId
      ? 'report.draft.' + JSON.stringify([user.tenantId, owner, pid ?? null])
      : '';
  const [entry, offer] = useState<Draft>();
  const [state, notify] = useState<'ready' | 'paused' | 'saved' | 'unavailable'>('ready');
  const [online, connection] = useState(true);
  useEffect(() => {
    const sync = () => connection(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);
  useEffect(() => {
    offer(undefined);
    notify('ready');
    if (!key) return;
    try {
      const json = sessionStorage.getItem(key);
      if (!json) return;
      const candidate = JSON.parse(json) as Draft;
      if (
        candidate.doc?.version !== '2.1.0' ||
        typeof candidate.code !== 'string' ||
        !['cellGrid', 'block'].includes(candidate.doc.layout.kind)
      )
        throw Error('INVALID_DRAFT');
      offer(candidate);
      notify('paused');
    } catch {
      notify('unavailable');
    }
  }, [key]);
  useEffect(() => {
    if (!key || !dirty || entry || !doc) return;
    let written = false;
    const write = () => {
      if (written) return;
      try {
        sessionStorage.setItem(key, JSON.stringify({ version, code, doc, updated: Date.now() }));
        written = true;
        notify('saved');
      } catch {
        notify('unavailable');
      }
    };
    notify('ready');
    const timer = setTimeout(write, 350);
    const onHide = () => {
      if (document.visibilityState === 'hidden') write();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', write);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      clearTimeout(timer);
      window.removeEventListener('pagehide', write);
    };
  }, [key, dirty, entry, doc, code, version]);
  function clear() {
    if (!key) return;
    try {
      sessionStorage.removeItem(key);
      offer(undefined);
      notify('ready');
    } catch {
      notify('unavailable');
    }
  }
  return { entry, state, online, clear, accept: () => offer(undefined) };
}
type Props = {
  doc?: ReportDocument;
  revision?: number;
  dirty: boolean;
  recover: ReturnType<typeof useRecovery>;
  restore: (draft: Draft) => void;
  wide: boolean;
  toggle: () => void;
  disabled: boolean;
  select: (id: string) => void;
};
export function Workbench({
  doc,
  revision,
  dirty,
  recover,
  restore,
  wide,
  toggle,
  disabled,
  select,
}: Props) {
  const t = useLabel(),
    [search, find] = useState('');
  const draft = recover.entry;
  function jump(target: string) {
    const node = document.querySelector<HTMLElement>('[data-testid="' + target + '"]');
    if (!node) return;
    if (node instanceof HTMLDetailsElement) node.open = true;
    node.tabIndex = -1;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'center' });
  }
  useEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault();
      if (disabled && e.key !== 'Escape') return;
      if (e.key === 'Escape' && wide) {
        toggle();
        return;
      }
      if (!doc || (!e.ctrlKey && !e.metaKey)) return;
      const key = e.key.toLowerCase();
      const command =
        key === 's'
          ? 'save'
          : key === 'enter'
            ? 'compile'
            : key === 'z'
              ? e.shiftKey
                ? 'redo'
                : 'undo'
              : key === 'y'
                ? 'redo'
                : '';
      if (!command) return;
      if (
        (command === 'undo' || command === 'redo') &&
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,[contenteditable=true]')
      )
        return;
      e.preventDefault();
      document.querySelector<HTMLButtonElement>('[data-report-command="' + command + '"]')?.click();
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [wide, toggle, disabled, doc]);
  const [expanded, expand] = useState(false);
  function tool(action: string) {
    const el = document.querySelector<HTMLButtonElement>('[data-report-tool="' + action + '"]');
    if (el?.getAttribute('aria-expanded') !== 'true') el?.click();
    el?.scrollIntoView({ block: 'center' });
  }

  const grid = doc?.layout.kind === 'cellGrid';
  const outline = () => {
    if (!doc) return [];
    const layout = doc.layout;
    if (layout.kind === 'block')
      return layout.blocks.map((b, i) => ({
        id: b.id,
        label: i + 1 + ' · ' + ('title' in b && b.title ? b.title : t('区块', 'Block')),
      }));
    const idx = new Coordinates(layout);
    return layout.cells.map((c) => ({
      id: c.id,
      label:
        idx.label(c.id) +
        ' · ' +
        (c.chart?.title ??
          (c.content.kind === 'text'
            ? c.content.text
            : c.content.kind === 'number'
              ? c.content.value
              : c.content.kind === 'formula'
                ? t('公式', 'Formula')
                : t('数据', 'Data'))),
    }));
  };
  return (
    <>
      {draft && (
        <div
          data-testid="draft-offer"
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3"
        >
          <strong>
            {t('发现本标签页未提交的草稿', 'Unsaved draft in this tab')} · {draft.doc.title}
          </strong>
          {draft.version !== revision && (
            <span>
              {t(
                '服务器版本已变化，恢复后只可导出副本',
                'Server revision changed. Restore for export only.',
              )}
            </span>
          )}
          <button
            type="button"
            className={buttonClass}
            disabled={disabled}
            onClick={() => restore(draft)}
          >
            {t('恢复草稿', 'Restore draft')}
          </button>
          <button type="button" className={buttonClass} onClick={recover.clear}>
            {t('放弃本地草稿', 'Discard local draft')}
          </button>
        </div>
      )}
      {doc && (
        <nav
          data-testid="report-workbench"
          className="flex flex-wrap items-center gap-2 rounded-xl border bg-white p-2 text-xs shadow-sm"
        >
          <button
            className={buttonClass}
            type="button"
            onClick={() => jump(grid ? 'grid-editor' : 'block-editor')}
          >
            {t('设计画布', 'Design canvas')}
          </button>
          <details
            className="relative"
            onToggle={(e) => {
              expand(e.currentTarget.open);
              if (!e.currentTarget.open) find('');
            }}
          >
            <summary className="cursor-pointer px-2 font-semibold">
              {t('报表结构', 'Report structure')}
            </summary>
            <div className="absolute top-7 left-0 z-50 max-h-72 w-60 overflow-auto rounded-lg border bg-white p-2 shadow-lg">
              <input
                type="search"
                className="w-full rounded border p-2"
                aria-label={t('查找组件', 'Find component')}
                value={search}
                onChange={(e) => find(e.target.value)}
              />
              {expanded &&
                outline()
                  .filter((x) => x.label.toLowerCase().includes(search.toLowerCase()))
                  .slice(0, 100)
                  .map((x) => (
                    <button
                      type="button"
                      key={x.id}
                      className="block w-full truncate p-2 text-left hover:bg-blue-50"
                      onClick={(e) => {
                        select(x.id);
                        e.currentTarget.closest('details')!.open = false;
                      }}
                    >
                      {x.label}
                    </button>
                  ))}
            </div>
          </details>
          <button type="button" className={buttonClass} onClick={() => jump('data-model')}>
            {t('数据资源', 'Data resources')} · {doc.datasets.length}
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => (grid ? tool('templates') : jump('block-library'))}
          >
            {grid ? t('模板库', 'Template library') : t('组件库', 'Component library')}
          </button>
          <button type="button" className={buttonClass} onClick={() => jump('report-properties')}>
            {grid ? t('单元格属性', 'Cell properties') : t('区块属性', 'Block properties')}
          </button>
          {grid && (
            <button type="button" className={buttonClass} onClick={() => tool('formula')}>
              {t('公式工具', 'Formula tools')}
            </button>
          )}
          <button type="button" className={buttonClass} onClick={() => jump('panel-designer')}>
            {t('参数与事件', 'Inputs and events')}
          </button>
          <button type="button" className={buttonClass} onClick={() => jump('chart-designer')}>
            {t('图表配置', 'Chart settings')}
          </button>
          {grid && (
            <>
              <button type="button" className={buttonClass} onClick={() => jump('trial-panel')}>
                {t('计算与试算', 'Calculations')}
              </button>
              <button type="button" className={buttonClass} onClick={() => jump('paper-panel')}>
                {t('纸面与输出', 'Paper and output')}
              </button>
            </>
          )}
          <button
            type="button"
            className={buttonClass}
            disabled={dirty}
            onClick={() => jump('report-runtime')}
          >
            {t('运行中心', 'Run center')}
          </button>
          <details className="relative">
            <summary className="cursor-pointer text-slate-600">{t('快捷键', 'Keys')}</summary>
            <div className="absolute top-6 right-0 z-50 w-60 rounded border bg-white p-3 shadow-lg">
              <p>Ctrl / ⌘ + Enter · {t('编译', 'Compile')}</p>
              <p>Ctrl / ⌘ + S · {t('保存已编译的报表', 'Save compiled report')}</p>
              <p>Ctrl / ⌘ + Z · {t('撤销当前操作', 'Undo action')}</p>
              <p>Ctrl / ⌘ + Y · {t('重做当前操作', 'Redo action')}</p>
              <p>Esc · {t('退出专注', 'Exit focus')}</p>
            </div>
          </details>
          <span className="ml-auto" data-testid="draft-status">
            {!recover.online && t('离线 · ', 'Offline · ')}
            {recover.state === 'unavailable'
              ? t('无法备份，请导出模板', 'Backup unavailable, export template')
              : !dirty
                ? t('已提交', 'Saved')
                : recover.state === 'saved'
                  ? t('已在本标签页备份', 'Backed up in this tab')
                  : t('未提交', 'Unsaved')}
          </span>
          <button className={buttonClass} type="button" onClick={toggle}>
            {wide ? t('退出专注', 'Exit focus') : t('专注模式', 'Focus mode')}
          </button>
        </nav>
      )}
    </>
  );
}
