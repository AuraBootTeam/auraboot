import { useEffect, useState, useRef } from 'react';
import { History, ArrowRight } from 'lucide-react';
import type { ReportDocument } from './report';
import type { Action, Timeline } from './history';
import type { useRecovery } from './Workbench';
import { copies, removeCopy, type LocalCopy } from './draftShelf';
import { compareReports } from './reportDiff';
import type { Draft } from './draftBackup';
import { request } from '../services/reportDesignerService';
import { buttonClass as btn, useLabel } from './grid/GridSetup';

type Version = {
  pid: string;
  version: string;
  operationAt: string;
  operationByDisplayName?: string;
};
type Picked = {
  label: string;
  doc: ReportDocument;
  delta?: number;
  copy?: LocalCopy;
  version?: boolean;
};
type Props = {
  doc?: ReportDocument;
  pid?: string;
  revision?: number;
  log: Timeline;
  recover: ReturnType<typeof useRecovery>;
  disabled: boolean;
  move: (delta: number) => void;
  restore: (draft: Draft) => void;
  apply: (doc: ReportDocument) => void;
};
const date = (at?: number | string) => (at ? new Date(at).toLocaleString() : '');
export function RevisionDesk(props: Props) {
  const t = useLabel();
  const { recover: r, doc, pid, disabled } = props;
  const [open, set] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          className={btn + ' inline-flex items-center gap-1'}
          data-testid="open-revisions"
          disabled={disabled}
          onClick={() => {
            r.flush();
            set(true);
          }}
        >
          <History size={16} />
          {t('历史与草稿', 'History and drafts')}
        </button>
        {!!r.savedAt && (
          <span data-testid="autosave-time" role="status">
            {r.local
              ? t('本机自动保存', 'Saved on device')
              : r.tab
                ? t('仅当前标签页', 'This tab only')
                : ''}{' '}
            · {date(r.savedAt)}
          </span>
        )}
        {!!r.newer ? (
          <span role="alert" className="text-amber-900" data-testid="new-revision">
            {t(
              '服务器已有新修订，请先比较版本',
              'Newer revision available. Compare versions first.',
            )}{' '}
            · {r.newer}
          </span>
        ) : r.peer && pid ? (
          <span data-testid="parallel-edit">
            {t('其他标签页有新草稿，各自独立保存', 'Another tab has a separate draft')}
          </span>
        ) : null}
        {doc && r.dirty && r.key && !r.entry && (
          <button type="button" className={btn} disabled={r.state !== 'ready'} onClick={r.flush}>
            {t('立即备份', 'Back up now')}
          </button>
        )}
      </div>
      {open && <Desk {...props} close={() => set(false)} />}
    </>
  );
}
function Desk({
  doc,
  pid,
  revision,
  log,
  recover: r,
  move,
  restore,
  apply,
  close,
}: Props & { close: () => void }) {
  const t = useLabel();
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, show] = useState<'steps' | 'device' | 'server'>(
    r.newer ? 'server' : !doc || r.entry ? 'device' : 'steps',
  );
  const [local, list] = useState<LocalCopy[]>([]);
  const [versions, fill] = useState<Version[]>([]);
  const [base, pin] = useState<Picked>();
  const [picked, pick] = useState<Picked>();
  const [error, fail] = useState(false),
    [busy, wait] = useState(false);
  const [confirm, ask] = useState('');
  const [epoch, refresh] = useState(0);
  const { latest: checkLatest } = r;
  const api = '/api/report-definitions/' + encodeURIComponent(pid ?? '') + '/versions';
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    try {
      list(copies(localStorage, r.key).filter((x) => x.draft.writer !== r.writer));
    } catch {
      fail(true);
    }
  }, [r.key, r.writer, epoch]);
  useEffect(() => {
    if (!pid || tab !== 'server' || !r.online) return;
    const controller = new AbortController();
    void checkLatest();
    fail(false);
    wait(true);
    request<Version[]>(api, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) fill(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false);
      });
    return () => controller.abort();
  }, [tab, pid, api, r.online, checkLatest, epoch]);
  const labels: Record<Action, string> = {
    grid: t('单元格与工作表', 'Cells and sheets'),
    block: t('区块', 'Blocks'),
    model: t('数据与指标', 'Data and measures'),
    inputs: t('参数与事件', 'Inputs and events'),
    charts: t('图表', 'Charts'),
    page: t('纸张设置', 'Page setup'),
    import: t('导入模板', 'Import template'),
    repair: t('诊断修复', 'Issue repair'),
    dialogue: t('对话编辑', 'Conversation edit'),
    restore: t('恢复版本', 'Restore revision'),
  };
  const steps = [
    ...log.past.map((x, i) => ({ ...x, delta: i - log.past.length })),
    ...log.future.map((x, i) => ({ ...x, delta: log.future.length - i })).reverse(),
  ];
  const current = r.entry?.doc ?? doc;
  const latest = r.current;
  const selected =
    picked ??
    ((tab === 'server' && latest
      ? { label: t('当前服务器修订', 'Latest revision') + ' ' + latest.version, doc: latest.doc }
      : undefined) as Picked | undefined);
  const before = selected?.doc,
    after = base?.doc ?? current;
  const diff = before && after ? compareReports(before, after, t) : undefined;
  const versionRequest = useRef<AbortController | null>(null);
  useEffect(() => () => versionRequest.current?.abort(), [tab]);
  async function inspect(v: Version) {
    versionRequest.current?.abort();
    const controller = new AbortController();
    versionRequest.current = controller;
    wait(true);
    fail(false);
    pick(undefined);
    try {
      const result = await request<{ schemaSnapshot?: { dsl?: ReportDocument } }>(
        api + '/' + encodeURIComponent(v.pid),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const snapshot = result.schemaSnapshot?.dsl;
      if (snapshot?.version !== '2.1.0') throw Error();
      pick({ label: t('历史版本', 'Version') + ' ' + v.version, doc: snapshot, version: true });
    } catch {
      if (!controller.signal.aborted) fail(true);
    } finally {
      if (!controller.signal.aborted) wait(false);
    }
  }
  function select(x: Picked) {
    pick(x);
    ask('');
  }
  const item =
    'block w-full rounded-lg border bg-white p-2 text-left text-sm hover:border-blue-500 aria-pressed:border-blue-600 aria-pressed:bg-blue-50';
  return (
    <dialog
      ref={dialog}
      data-testid="revision-desk"
      aria-label={t('历史与草稿', 'History and drafts')}
      onCancel={close}
      className="fixed inset-0 m-auto max-h-[88vh] w-[960px] max-w-[96vw] overflow-auto rounded-2xl border bg-slate-50 p-4 text-sm text-slate-800 shadow-xl backdrop:bg-slate-900/40"
    >
      <header className="flex flex-wrap items-center gap-2 border-b pb-3">
        <h2 className="mr-auto text-lg font-semibold">{t('历史与草稿', 'History and drafts')}</h2>
        {(
          [
            ['steps', t('操作时间线', 'Timeline')],
            ['device', t('本机草稿', 'Local drafts')],
            ['server', t('版本对比', 'Versions')],
          ] as const
        ).map(([id, title]) => (
          <button
            key={id}
            disabled={busy || (id === 'server' && !pid)}
            aria-pressed={tab === id}
            className={btn + ' aria-pressed:bg-blue-100'}
            onClick={() => {
              show(id);
              pin(undefined);
              pick(undefined);
              fail(false);
              ask('');
              wait(false);
            }}
          >
            {title}
          </button>
        ))}
        <button className={btn} onClick={close}>
          {t('关闭', 'Close')}
        </button>
      </header>
      <div className="mt-3 grid gap-4 md:grid-cols-[17rem_1fr]">
        <aside className="max-h-[60vh] space-y-2 overflow-auto pr-1">
          {tab === 'steps' && (
            <>
              <p>
                {t('可撤销', 'Undo')} {log.past.length} · {t('可重做', 'Redo')} {log.future.length}
              </p>
              {steps.length === 0 && <p>{t('暂无编辑记录', 'No edits yet')}</p>}
              {steps.map((x) => (
                <button
                  key={x.delta}
                  data-step={x.delta}
                  className={item}
                  aria-pressed={selected?.delta === x.delta}
                  onClick={() => select({ label: labels[x.action], doc: x.doc, delta: x.delta })}
                >
                  <b className="mr-2 text-blue-700">
                    {x.delta > 0 ? '+' : ''}
                    {x.delta}
                  </b>
                  {labels[x.action]}
                  <small className="block text-slate-600">{date(x.at)}</small>
                </button>
              ))}
            </>
          )}
          {tab === 'device' && (
            <>
              <p>
                {t(
                  '本机保留七天。只列出其他会话的副本。',
                  'Kept for seven days. Copies from other sessions only.',
                )}
              </p>
              <button className={btn} onClick={() => refresh(epoch + 1)}>
                {t('重新读取', 'Reload')}
              </button>
              {local.length === 0 && <p>{t('没有其他草稿', 'No other drafts')}</p>}
              {local.map((copy) => (
                <button
                  className={item}
                  key={copy.key}
                  aria-pressed={selected?.copy === copy}
                  onClick={() => select({ doc: copy.draft.doc, label: copy.draft.doc.title, copy })}
                >
                  {copy.draft.doc.title} ·{' '}
                  {copy.draft.doc.layout.kind === 'block' ? 'Block' : 'CellGrid'}
                  <small className="block">
                    {date(copy.draft.updated)} · {copy.draft.log.past.length} {t('步', 'steps')}
                  </small>
                </button>
              ))}
            </>
          )}
          {tab === 'server' && (
            <>
              <button
                className={btn}
                disabled={!r.online || busy}
                onClick={() => {
                  pick(undefined);
                  refresh(epoch + 1);
                }}
              >
                {t('刷新版本', 'Refresh versions')}
              </button>
              {!r.online && <p>{t('离线，联网后可查看', 'Reconnect to view versions')}</p>}
              {latest && (
                <button className={item} aria-pressed={!picked} onClick={() => pick(undefined)}>
                  {t('当前服务器修订', 'Latest revision')} {latest.version}
                </button>
              )}
              {versions.map((v) => (
                <button
                  key={v.pid}
                  data-version-item=""
                  className={item}
                  disabled={busy || !r.online}
                  onClick={() => void inspect(v)}
                >
                  {t('历史版本', 'Version')} {v.version}
                  <small className="block">
                    {date(v.operationAt)} {v.operationByDisplayName}
                  </small>
                </button>
              ))}
            </>
          )}
        </aside>
        <section className="min-w-0 rounded-xl border bg-white p-3">
          {(error || (tab === 'server' && r.failed)) && (
            <p role="alert">
              {t(
                '读取失败，请检查权限或存储空间后重试',
                'Check permissions and storage, then retry',
              )}
            </p>
          )}
          {busy || (tab === 'server' && r.checking) ? (
            <p role="status">{t('正在读取版本…', 'Loading versions…')}</p>
          ) : selected ? (
            <>
              <div className="flex flex-wrap items-center gap-2 font-semibold">
                <span>{selected.label}</span>
                <ArrowRight size={16} />
                {base?.label ?? t('当前稿', 'Current draft') + (revision ? ' · ' + revision : '')}
                {base ? (
                  <button className={btn} onClick={() => pin(undefined)}>
                    {t('与当前稿对比', 'Compare with draft')}
                  </button>
                ) : selected.version ? (
                  <button
                    className={btn}
                    onClick={() => {
                      pin(selected);
                      pick(undefined);
                    }}
                  >
                    {t('设为对比基准', 'Pin for comparison')}
                  </button>
                ) : null}
              </div>
              {diff ? (
                <>
                  <p className="my-2 text-slate-600">
                    {diff.count} {t('处差异', 'differences')}
                    {diff.count > 200 && t('，显示前 200 项', ', first 200 shown')}
                  </p>
                  <div data-testid="revision-diff" className="max-h-[40vh] overflow-auto">
                    {diff.rows.map((line, i) => (
                      <div className="grid grid-cols-2 gap-2 border-t py-2 break-all" key={i}>
                        <strong className="col-span-2">{line.label}</strong>
                        <span className="rounded bg-amber-50 p-2">{line.before}</span>
                        <span className="rounded bg-teal-50 p-2">{line.after}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="py-3">{selected.doc.title}</p>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                {selected.delta !== undefined && (
                  <button
                    className={btn}
                    onClick={() => {
                      move(selected.delta!);
                      close();
                    }}
                  >
                    {t('跳到此状态', 'Jump to state')}
                  </button>
                )}
                {selected.version && !r.entry && (
                  <button
                    className={btn}
                    onClick={() => {
                      apply(selected.doc);
                      close();
                    }}
                  >
                    {t('作为草稿载入，可撤销', 'Load as draft and allow undo')}
                  </button>
                )}
                {selected.copy && (
                  <>
                    <button
                      disabled={!!r.entry}
                      className={btn}
                      onClick={() => {
                        if (!doc || confirm === 'restore') {
                          r.fork();
                          restore(selected.copy!.draft);
                          close();
                        } else ask('restore');
                      }}
                    >
                      {confirm === 'restore'
                        ? t('确认替换当前工作区', 'Confirm replacement')
                        : t('恢复此副本', 'Recover copy')}
                    </button>
                    {confirm === 'restore' && (
                      <p>
                        {t(
                          '当前稿及历史将被替换，请先备份。',
                          'Current edits and history will be replaced. Back up first.',
                        )}
                      </p>
                    )}
                    <button
                      className={btn}
                      onClick={() => {
                        if (confirm !== 'delete') {
                          ask('delete');
                          return;
                        }
                        try {
                          if (!removeCopy(localStorage, r.key, selected.copy!)) fail(true);
                          pick(undefined);
                          refresh(epoch + 1);
                        } catch {
                          fail(true);
                        }
                      }}
                    >
                      {confirm === 'delete'
                        ? t('确认删除', 'Confirm delete')
                        : t('删除此副本', 'Delete copy')}
                    </button>
                  </>
                )}
              </div>
            </>
          ) : (
            <p>
              {t(
                '选择左侧记录查看差异，预览不会改变当前稿。',
                'Select a record to compare without changing your draft.',
              )}
            </p>
          )}
        </section>
      </div>
    </dialog>
  );
}
