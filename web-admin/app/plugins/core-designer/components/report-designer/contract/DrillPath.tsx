import './drill.css';
import { ArrowUp, ChevronRight, CornerLeftUp, ExternalLink, ListTree, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePermission } from '~/contexts/AuthContext';
import { request } from '../services/reportDesignerService';
import { useLabel } from './grid/GridSetup';

export function DrillPath({
  steps,
  amounts,
  root,
  current,
  onGo,
  allowReset = false,
  disabled = false,
}: {
  steps: string[];
  amounts?: string[];
  root: string;
  current: string;
  onGo: (depth: number) => void;
  allowReset?: boolean;
  disabled?: boolean;
}) {
  const t = useLabel();
  return (
    <nav data-testid="drill-path" className="report-drill" aria-label={t('钻取路径', 'Drill path')}>
      <button
        type="button"
        disabled={disabled || (!steps.length && !allowReset)}
        onClick={() => onGo(0)}
      >
        <CornerLeftUp size={14} />
        {root} {amounts?.[0] && <b>{amounts[0]}</b>}
      </button>
      {steps.map((name, i) => (
        <span key={i}>
          <ChevronRight size={13} />
          <button
            type="button"
            disabled={disabled || i === steps.length - 1}
            title={name}
            onClick={() => onGo(i + 1)}
          >
            {name} {amounts?.[i + 1] && <b>{amounts[i + 1]}</b>}
          </button>
        </span>
      ))}
      <strong aria-current="step" aria-live="polite">
        {current}
      </strong>
      {!!steps.length && (
        <button
          className="drill-up"
          type="button"
          disabled={disabled}
          onClick={() => onGo(steps.length - 1)}
        >
          <ArrowUp size={14} />
          {t('上钻', 'Drill up')}
        </button>
      )}
    </nav>
  );
}

export function documentHref(model: unknown, pid: unknown) {
  if (
    typeof model !== 'string' ||
    !/^[a-zA-Z][\w-]*$/.test(model) ||
    typeof pid !== 'string' ||
    !/^[-\w]+$/.test(pid)
  )
    return;
  return '/p/' + encodeURIComponent(model) + '/view/' + encodeURIComponent(pid);
}
export function DocumentLink({ model, pid }: { model: unknown; pid: unknown }) {
  const t = useLabel(),
    href = documentHref(model, pid);
  return href ? (
    <a
      className="original-document"
      href={href}
      target="_blank"
      rel="noopener"
      title={t('新窗口打开业务单据', 'Open document in a new tab')}
    >
      {t('打开原单', 'Open document')}
      <ExternalLink size={14} />
    </a>
  ) : null;
}
export type DrillRef = { run: string; path: (string | null)[] } & (
  | { chart: string }
  | { sheet: number; minimum: string; maximum: string }
);
type Row = { pid: string; _model: string; cells: [string, string | null][] };
export function Documents({ scope, title }: { scope: DrillRef; title: string }) {
  const t = useLabel(),
    manage = usePermission('report.definition.manage'),
    explore = usePermission('report.analysis.explore');
  const [open, set] = useState(false);
  if (!manage && !explore) return null;
  return (
    <>
      <button
        type="button"
        className="drill-documents"
        aria-haspopup="dialog"
        onClick={() => set(true)}
      >
        <ListTree size={15} />
        {t('查原单', 'Source documents')}
      </button>
      {open && (
        <DocumentDrawer
          key={JSON.stringify([manage, scope])}
          title={title}
          scope={scope}
          manage={manage}
          close={() => set(false)}
        />
      )}
    </>
  );
}
function DocumentDrawer({
  scope,
  title,
  manage,
  close,
}: {
  scope: DrillRef;
  title: string;
  manage: boolean;
  close: () => void;
}) {
  const t = useLabel(),
    ref = useRef<HTMLDialogElement>(null);
  const [page, move] = useState(1),
    [version, reload] = useState(0);
  const [rows, show] = useState<Row[] | null>(),
    key = JSON.stringify(scope);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let controller: AbortController | undefined;
    function read() {
      controller?.abort();
      show(undefined);
      if (document.hidden || !navigator.onLine) {
        show(null);
        return;
      }
      controller = new AbortController();
      const { signal } = controller;
      void request<Row[]>('/api/report-portal/' + (manage ? '' : 'explore/') + 'follow-up', {
        method: 'POST',
        signal,
        body: JSON.stringify({ action: 'LIST', page, dataset: { _drill: JSON.parse(key) } }),
      })
        .then((data) => {
          if (!signal.aborted) show(data);
        })
        .catch(() => {
          if (!signal.aborted) show(null);
        });
    }
    read();
    const timer = window.setInterval(read, 30000);
    document.addEventListener('visibilitychange', read);
    window.addEventListener('offline', read);
    window.addEventListener('focus', read);
    return () => {
      window.clearInterval(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('offline', read);
      window.removeEventListener('focus', read);
    };
  }, [key, manage, page, version]);
  return (
    <dialog
      ref={ref}
      data-testid="source-documents"
      className="report-source-drawer"
      onCancel={close}
      aria-label={t('原始业务单据', 'Source documents')}
    >
      <header>
        <h3>{t('原始业务单据', 'Source documents')}</h3>
        <button type="button" onClick={close} aria-label={t('关闭原单列表', 'Close documents')}>
          <X size={19} />
        </button>
      </header>
      <strong>{[title, ...scope.path.map((k) => k ?? t('空值', 'Null'))].join(' › ')}</strong>
      <p>
        {t(
          '按当前权限和报表条件实时查询。原单在新标签页打开。',
          'Live records under your current access and report filters. Documents open in a new tab.',
        )}
      </p>
      {rows === undefined ? (
        <p role="status">{t('核对中…', 'Checking…')}</p>
      ) : rows === null ? (
        <div role="alert">
          {t(
            '仅支持可读取的直连业务模型。请核对数据来源、权限或缩小报表范围。',
            'Requires a readable direct model. Check access and source or narrow the report.',
          )}{' '}
          <button type="button" onClick={() => reload((v) => v + 1)}>
            {t('重试', 'Retry')}
          </button>
        </div>
      ) : !rows.length ? (
        <p role="status">{t('当前页没有可见原单', 'No visible documents on this page')}</p>
      ) : (
        rows.map((r, i) => (
          <article key={r.pid}>
            <header>
              <b>
                {t('记录', 'Record')} {(page - 1) * 20 + i + 1}
              </b>
              <DocumentLink model={r._model} pid={r.pid} />
            </header>
            <dl>
              {r.cells.map(([label, value], idx) => (
                <div key={idx}>
                  <dt>{label}</dt>
                  <dd>{value ?? '—'}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))
      )}
      <footer>
        <button
          type="button"
          disabled={page === 1 || rows === undefined}
          onClick={() => move(page - 1)}
        >
          {t('上一页', 'Previous')}
        </button>
        {page}
        <button
          type="button"
          disabled={rows?.length !== 20 || page >= 250}
          onClick={() => move(page + 1)}
        >
          {t('下一页', 'Next')}
        </button>
      </footer>
    </dialog>
  );
}
