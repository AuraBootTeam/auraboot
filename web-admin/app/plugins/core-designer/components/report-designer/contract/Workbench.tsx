import { reportDesignerService } from '../services/reportDesignerService';
import { backup, shelfKey, removeCopy, type LocalCopy } from './draftShelf';
import { Studio } from './Studio';
import { readBackup, type Draft } from './draftBackup';
import type { Timeline } from './history';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import type { ReportDocument } from './report';
import { useLabel, buttonClass } from './grid/GridSetup';
import { cycleRegion, focusRegion, moveFocus, navigateBar } from './workbenchKeys';
import { Coordinates } from './grid/coordinates';

type DefinitionSnapshot = { version: number; doc: ReportDocument };
export function useRecovery({
  log,
  pid,
  version,
  code,
  doc,
  dirty,
  buffer,
  manage,
}: {
  log: Timeline;
  pid?: string;
  version?: number;
  code: string;
  doc?: ReportDocument;
  dirty: boolean;
  buffer?: Draft['buffer'];
  manage: boolean;
}) {
  const { user, impersonation } = useAuth();
  const owner = user?.pid ?? user?.id;
  const key =
    manage && !impersonation && owner && user?.tenantId
      ? 'report.draft.' + JSON.stringify([user.tenantId, owner, pid ?? null])
      : '';
  const [entry, offer] = useState<Draft>();
  const [state, notify] = useState<'ready' | 'paused' | 'saved' | 'limited' | 'unavailable'>(
    'ready',
  );
  const [writer, rotate] = useState(() => crypto.randomUUID());
  const [savedAt, stamp] = useState(0);
  const [local, durable] = useState(false);
  const [tab, inTab] = useState(false);
  const [newer, announce] = useState(0);
  const [peer, changed] = useState(0);
  const restored = useRef<LocalCopy | undefined>(undefined);
  const [current, setCurrent] = useState<DefinitionSnapshot>();
  const [checking, check] = useState(false);
  const [failed, fail] = useState(false);
  const serial = useRef(0);
  const invalidate = useCallback(() => {
    serial.current++;
  }, []);
  const latest = useCallback(async () => {
    if (!key || !pid || !navigator.onLine) return;
    const id = ++serial.current;
    check(true);
    fail(false);
    try {
      const result = await reportDesignerService.loadByPid(pid);
      if (id === serial.current && result.version) {
        setCurrent({ version: result.version, doc: result.dsl });
        announce(result.version);
      }
    } catch {
      if (id === serial.current) {
        setCurrent(undefined);
        fail(true);
      }
    } finally {
      if (id === serial.current) check(false);
    }
  }, [key, pid]);
  useEffect(() => {
    if (!key) return;
    const sync = (event: StorageEvent) => {
      if (event.key === key + '.revision' && Number(event.newValue) > (version ?? 0)) {
        announce(Number(event.newValue));
        void latest();
      }
      if (event.key?.startsWith(shelfKey(key)) && event.newValue && pid) changed(Date.now());
    };
    const visible = () => {
      if (document.visibilityState === 'visible') void latest();
    };
    window.addEventListener('storage', sync);
    window.addEventListener('online', latest);
    const interval = pid ? window.setInterval(visible, 60000) : undefined;
    document.addEventListener('visibilitychange', visible);
    return () => {
      invalidate();
      window.clearInterval(interval);
      window.removeEventListener('storage', sync);
      window.removeEventListener('online', latest);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [key, pid, version, latest, invalidate]);
  const pending = useRef<(() => void) | undefined>(undefined);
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
  useLayoutEffect(() => {
    offer(undefined);
    notify('ready');
    stamp(0);
    durable(false);
    inTab(false);
    restored.current = undefined;
    setCurrent(undefined);
    announce(0);
    changed(0);
    fail(false);
    check(false);
    if (!key) return;
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return;
      const candidate = readBackup(raw);
      if (candidate.writer)
        restored.current = { key: shelfKey(key) + candidate.writer, draft: candidate };
      offer(candidate);
      notify('paused');
    } catch {
      notify('unavailable');
    }
  }, [key]);
  useLayoutEffect(() => () => pending.current?.(), []);
  useLayoutEffect(() => {
    if (!key || !dirty || entry || !doc) return;
    const write = () => {
      if (pending.current !== write) return;
      const updated = Date.now();
      const result = backup(key, writer, { version, code, doc, log, buffer, updated });
      notify(result.limited ? 'limited' : result.state);
      durable(result.local);
      inTab(result.tab);
      if (result.local || result.tab) stamp(updated);
      if (result.local && restored.current) {
        try {
          removeCopy(localStorage, key, restored.current);
        } catch {
          /* Preserve prior backup. */
        }
        restored.current = undefined;
      }
      pending.current = undefined;
    };
    notify('ready');
    pending.current = write;
    const timer = setTimeout(write, 350);
    const hide = () => {
      if (document.visibilityState === 'hidden') write();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', write);
    return () => {
      if (pending.current === write) pending.current = undefined;
      document.removeEventListener('visibilitychange', hide);
      clearTimeout(timer);
      window.removeEventListener('pagehide', write);
    };
  }, [key, writer, dirty, entry, doc, code, version, log, buffer]);
  const clear = useCallback(() => {
    if (!key) return;
    pending.current = undefined;
    try {
      sessionStorage.removeItem(key);
    } catch {
      notify('unavailable');
    }
    try {
      localStorage.removeItem(shelfKey(key) + writer);
      if (restored.current) removeCopy(localStorage, key, restored.current);
    } catch {
      notify('unavailable');
    }
    restored.current = undefined;
    offer(undefined);
    stamp(0);
    notify('ready');
  }, [key, writer]);
  useLayoutEffect(() => {
    if (!dirty && savedAt && !entry) clear();
  }, [dirty, savedAt, entry, clear]);
  function submitted(next: number) {
    serial.current++;
    check(false);
    fail(false);
    setCurrent(undefined);
    announce(0);
    clear();
    if (key && pid)
      try {
        localStorage.setItem(key + '.revision', String(next));
      } catch {
        /* Server revision checks remain authoritative. */
      }
  }
  return {
    entry,
    state,
    online,
    clear,
    dirty,
    fork: () => {
      pending.current?.();
      rotate(crypto.randomUUID());
    },
    accept: () => offer(undefined),
    key,
    writer,
    savedAt,
    local,
    tab,
    peer,
    flush: () => pending.current?.(),
    submitted,
    current,
    checking,
    failed,
    latest,
    newer: newer > (version ?? 0) ? newer : 0,
  };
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
  const studio = useContext(Studio);
  const draft = recover.entry;
  const bar = useRef<HTMLElement>(null);
  const [page, go] = useState(0);
  function jump(target: string) {
    const root = bar.current?.closest('main');
    if (root) focusRegion(root, target);
  }
  useLayoutEffect(() => {
    const keyboard = (e: KeyboardEvent) => {
      const nav = bar.current;
      const root = nav?.closest('main');
      if (e.defaultPrevented || e.isComposing || !nav || !root || !doc) return;
      if (e.target instanceof Element && e.target.closest('dialog, [role="dialog"]')) return;
      const previewKey = e.shiftKey && e.key === 'F5' && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (studio?.preview) {
        if (e.key === 'Escape' || previewKey) {
          e.preventDefault();
          studio.show(false);
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault();
        return;
      }
      if (previewKey && studio && !disabled) {
        e.preventDefault();
        studio.show(true);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !disabled) {
        const tool = ({ F1: 'tree', F2: 'canvas', F3: 'properties' } as Record<string, string>)[
          e.key
        ];
        if (tool) {
          e.preventDefault();
          studio?.dock?.querySelector<HTMLButtonElement>('[data-studio="' + tool + '"]')?.click();
          return;
        }
      }
      if (e.altKey && e.key === 'F10' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        focusRegion(root, 'report-workbench');
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'F6' && !disabled) {
          e.preventDefault();
          cycleRegion(nav, e.target, e.shiftKey);
          return;
        }
        if (!e.shiftKey && navigateBar(nav, e)) {
          e.preventDefault();
          return;
        }
      }
      if (e.altKey) return;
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
      root.querySelector<HTMLButtonElement>('[data-report-command="' + command + '"]')?.click();
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [wide, toggle, disabled, doc, studio]);
  const [expanded, expand] = useState(false);
  function tool(action: string) {
    const el = bar.current
      ?.closest('main')
      ?.querySelector<HTMLButtonElement>('[data-report-tool="' + action + '"]');
    if (el?.getAttribute('aria-expanded') !== 'true') el?.click();
    moveFocus(el);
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
  const matches = expanded
    ? outline().filter((x) => x.label.toLowerCase().includes(search.trim().toLowerCase()))
    : [];
  const lastPage = Math.max(0, Math.ceil(matches.length / 100) - 1);
  const currentPage = Math.min(page, lastPage);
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
          {draft.buffer && (
            <span>{t('含未提交的公式栏输入', 'Includes unfinished cell input')}</span>
          )}
          {draft.version !== revision && (
            <span>
              {t(
                '服务器版本已变化，恢复后可另存副本',
                'Server revision changed. Restore to save a copy.',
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
          ref={bar}
          onBlur={(e) => {
            const menu = e.target.closest('details');
            if (menu?.open && e.relatedTarget instanceof Node && !menu.contains(e.relatedTarget))
              menu.open = false;
          }}
          aria-label={t('报表工作台', 'Report workbench')}
          aria-keyshortcuts="Alt+F10 F6 Shift+F6"
          data-testid="report-workbench"
          className="relative flex flex-wrap items-center gap-2 rounded-xl border bg-white p-2 text-xs shadow-sm"
        >
          <button
            className={buttonClass}
            type="button"
            onClick={() => jump(grid ? 'grid-editor' : 'block-editor')}
          >
            {t('设计画布', 'Design canvas')}
          </button>
          <details
            className="sm:relative"
            onToggle={(e) => {
              expand(e.currentTarget.open);
              if (e.currentTarget.open) moveFocus(e.currentTarget.querySelector('input'));
              else {
                find('');
                go(0);
              }
            }}
          >
            <summary className="cursor-pointer px-2 font-semibold">
              {t('报表结构', 'Report structure')}
            </summary>
            <div className="absolute top-10 left-0 z-50 max-h-72 w-60 max-w-full overflow-auto rounded-lg border bg-white p-2 shadow-lg sm:top-7">
              <input
                type="search"
                className="w-full rounded border p-2"
                aria-label={t('查找组件', 'Find component')}
                value={search}
                onChange={(e) => {
                  find(e.target.value);
                  go(0);
                }}
              />
              <div className="py-1 text-xs text-slate-600" role="status">
                {matches.length} {t('项', 'items')}
                {lastPage > 0 && (
                  <>
                    {' '}
                    · {currentPage + 1} / {lastPage + 1}
                  </>
                )}
              </div>
              {matches.slice(currentPage * 100, (currentPage + 1) * 100).map((x) => (
                <button
                  type="button"
                  key={x.id}
                  data-outline-item=""
                  className="block w-full truncate p-2 text-left hover:bg-blue-50"
                  onClick={(e) => {
                    select(x.id);
                    e.currentTarget.closest('details')!.open = false;
                  }}
                >
                  {x.label}
                </button>
              ))}
              {lastPage > 0 && (
                <div className="flex justify-between">
                  {[-1, 1].map((step) => (
                    <button
                      key={step}
                      type="button"
                      className={buttonClass}
                      disabled={step < 0 ? !currentPage : currentPage === lastPage}
                      onClick={(event) => {
                        go(currentPage + step);
                        const menu = event.currentTarget.closest('details');
                        requestAnimationFrame(() =>
                          moveFocus(menu?.querySelector<HTMLElement>('[data-outline-item]')),
                        );
                      }}
                    >
                      {step < 0 ? t('上一页', 'Previous') : t('下一页', 'Next')}
                    </button>
                  ))}
                </div>
              )}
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
          <button type="button" className={buttonClass} onClick={() => jump('design-review')}>
            {t('检查与历史', 'Review')}
          </button>
          <button type="button" className={buttonClass} onClick={() => jump('design-settings')}>
            {t('报表设置', 'Settings')}
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={dirty}
            onClick={() => jump('report-runtime')}
          >
            {t('运行中心', 'Run center')}
          </button>
          {revision && !dirty && (
            <button type="button" className={buttonClass} onClick={() => jump('publication')}>
              {t('发布与授权', 'Publication and access')}
            </button>
          )}
          <details className="sm:relative">
            <summary className="cursor-pointer text-slate-600">{t('快捷键', 'Keys')}</summary>
            <div className="absolute top-full right-0 z-50 w-60 max-w-full rounded border bg-white p-3 shadow-lg sm:top-6">
              <p>Alt + F1 / F2 / F3 · {t('资源树、画布、属性', 'Resources, canvas, properties')}</p>
              <p>Shift + F5 · {t('设计与预览切换', 'Switch design and preview')}</p>
              {!grid && (
                <p>↑ ↓ · {t('选择区块，按住 Alt 移动', 'Select block, hold Alt to reorder')}</p>
              )}
              <p>Alt + F10 · {t('返回工作台', 'Focus workbench')}</p>
              <p>F6 / Shift + F6 · {t('切换区域', 'Cycle regions')}</p>
              <p>← → / Home / End · {t('选择工具', 'Navigate commands')}</p>
              <p>↑ ↓ / Enter · {t('选择结构项', 'Select outline item')}</p>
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
                : recover.state === 'limited'
                  ? t('已备份当前稿，部分历史未保留', 'Draft backed up, some history omitted')
                  : recover.state === 'saved'
                    ? recover.tab
                      ? t('已在本标签页备份', 'Backed up in this tab')
                      : t('已在本机备份', 'Backed up on this device')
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
