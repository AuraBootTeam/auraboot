import { ResultLineage } from './ResultLineage';
import { AuditPanel } from './AuditPanel';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Studio } from './Studio';
import { Sheet, type Plan } from './grid/PaperPanel';
import { buttonClass as btn, useLabel } from './grid/GridSetup';
import type { ReportDocument } from './report';
import { request } from '../services/reportDesignerService';
import { submitValues, type Values } from './panel/engine';

import { usePanel } from './panel/Panel';
import type { Params } from './grid/TrialPanel';
import type { Publication } from './panel/OptionPicker';

// The editor remounts on history moves. Replay only the reviewed inputs for this schema.
export function useTrialParameters(doc: ReportDocument, stored?: Publication) {
  const encoded = useContext(Studio)?.resumeTrial;
  const [initial] = useState<Values | undefined>(() =>
    encoded
      ? (Object.fromEntries(
          Object.entries(JSON.parse(encoded)).map(([k, v]) => [k, v ?? '']),
        ) as Values)
      : undefined,
  );
  const ctx = usePanel(doc.panel, doc.parameters, stored, initial);
  const [plain, setParams] = useState<Params>(() =>
    !doc.panel && initial ? (initial as Params) : {},
  );
  return { ctx, plain, setParams, params: doc.panel ? ctx.state.values : plain };
}

export function StudioPreview(props: {
  doc: ReportDocument;
  params: Values;
  invalid: boolean;
  children: ReactNode;
}) {
  const host = useContext(Studio);
  const publish = host?.trialParams;
  const key = props.invalid
    ? undefined
    : JSON.stringify({
        ...(!props.doc.panel &&
          Object.fromEntries(
            props.doc.parameters
              .filter(
                (p) =>
                  p.input === 'user' &&
                  p.default !== undefined &&
                  !('defaultFrom' in p && p.defaultFrom),
              )
              .map((p) => [p.id, p.default]),
          )),
        ...submitValues(props.params, props.doc.panel),
      });
  useEffect(() => {
    publish?.(key);
    return () => publish?.(undefined);
  }, [key, publish]);
  if (!host) return null;
  return (
    <>
      {host.audit &&
        createPortal(
          <AuditPanel
            doc={props.doc}
            code={host.code}
            params={props.params}
            disabled={host.busy || props.invalid}
          />,
          host.audit,
        )}
      {host.preview &&
        createPortal(
          <Paper {...props} code={host.code} close={() => host.show(false)} />,
          host.preview,
        )}
    </>
  );
}
function Paper({
  doc,
  params,
  invalid,
  children,
  code,
  close,
}: {
  doc: ReportDocument;
  params: Values;
  invalid: boolean;
  children: ReactNode;
  code: string;
  close: () => void;
}) {
  const t = useLabel();
  const host = useContext(Studio);
  const [plan, set] = useState<Plan>(),
    [error, fail] = useState(false),
    [version, refresh] = useState(0);
  const [index, page] = useState(0),
    [scale, zoom] = useState(85);
  const body = JSON.stringify({
    trial: { code: code || 'StudioDraft', dsl: doc, parameters: submitValues(params, doc.panel) },
    options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: null },
  });
  useEffect(() => {
    const controller = new AbortController();
    set(undefined);
    fail(false);
    page(0);
    if (invalid) return;
    const timer = setTimeout(() => {
      void request<Plan>('/api/report-definitions/paper', {
        method: 'POST',
        body,
        signal: controller.signal,
      })
        .then((result) => {
          if (!controller.signal.aborted) set(result);
        })
        .catch(() => {
          if (!controller.signal.aborted) fail(true);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [body, invalid, version]);
  return (
    <section className="space-y-3" data-testid="studio-preview">
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-lg border bg-white p-3 shadow-sm">
        <button autoFocus className="rounded bg-blue-700 px-3 py-2 text-white" onClick={close}>
          {t('返回设计', 'Back to design')}
        </button>
        {host?.runtime && (
          <button className={btn} onClick={host.runtime}>
            {t('转到已保存版本运行', 'Open saved runtime')}
          </button>
        )}
        <strong className="mr-auto max-w-64 truncate">
          {doc.title} · {t('草稿预览', 'Draft preview')}
        </strong>
        <button className={btn} disabled={!index} onClick={() => page(index - 1)}>
          {t('上一页', 'Previous')}
        </button>
        <span>
          {plan?.pages.length ? index + 1 : 0} / {plan?.pages.length ?? 0}
        </span>
        <button
          className={btn}
          disabled={index + 1 >= (plan?.pages.length ?? 0)}
          onClick={() => page(index + 1)}
        >
          {t('下一页', 'Next')}
        </button>
        <select
          className={btn}
          aria-label={t('预览比例', 'Preview scale')}
          value={scale}
          onChange={(e) => zoom(Number(e.target.value))}
        >
          {[50, 65, 85, 100, 125, 150].map((n) => (
            <option key={n} value={n}>
              {n}%
            </option>
          ))}
        </select>
        <button className={btn} disabled={invalid} onClick={() => refresh(version + 1)}>
          {t('刷新预览', 'Refresh preview')}
        </button>
      </div>
      {children}
      {!!doc.charts?.length && (
        <p>
          {t(
            '实时图表在保存后通过运行中心查看。',
            'For live charts, save and open the run center.',
          )}
        </p>
      )}
      {invalid || error ? (
        <p role="alert" className="rounded bg-amber-50 p-4">
          {invalid
            ? t('请检查参数和必填项', 'Check required inputs')
            : t(
                '预览失败，请返回设计检查编译结果和数据权限。',
                'Preview failed. Check compilation and data access.',
              )}
        </p>
      ) : !plan ? (
        <p role="status">{t('正在查询和排版…', 'Loading data and laying out pages…')}</p>
      ) : plan.pages[index] ? (
        <ResultLineage doc={doc} page={plan.pages[index]}>
          <div className="overflow-auto rounded-lg bg-slate-200 p-4">
            <div className="mx-auto w-fit bg-white shadow" style={{ zoom: scale / 100 }}>
              <Sheet plan={plan} page={plan.pages[index]} />
            </div>
          </div>
        </ResultLineage>
      ) : (
        <p>{t('当前条件没有可展示的页面', 'No pages for these filters')}</p>
      )}
    </section>
  );
}
