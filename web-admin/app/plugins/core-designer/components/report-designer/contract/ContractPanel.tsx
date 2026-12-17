import { SharedPicker } from './SharedPicker';
import { reportFrom } from './catalog';
import { BlockEditor } from './BlockEditor';
import { PublicationPanel } from './PublicationPanel';
import { GridEditor } from './grid/GridEditor';
import { GridSetup } from './grid/GridSetup';
import React, { useEffect, useState } from 'react';
import { DatasetPreview } from './DatasetPreview';
import { usePermission } from '~/contexts/AuthContext';
import { useSmartText } from '~/utils/i18n';
import { request, reportDesignerService } from '../services/reportDesignerService';
import type { BlockReport, CellGridReport, ReportDocument, ReportTemplate } from './report';

export type Definition = { version?: number; pid?: string; code?: string; dsl?: ReportDocument };
type Preview = {
  steps: number;
  edges: number;
  stages: number;
  digest: string;
  sourceId?: string;
  diagnostic?: { code: string; pointer: string };
};
const api = '/api/report-definitions';
const primary = 'rounded-md bg-blue-700 px-4 py-2 text-white disabled:opacity-40';
const secondary = 'rounded-md border bg-white px-4 py-2 disabled:opacity-50';

export function ContractPanel({
  initial,
  manage,
  onSave,
  onExit,
}: {
  initial: Definition;
  manage: boolean;
  onSave?: (pid: string) => void;
  onExit: () => void;
}) {
  const text = useSmartText();
  const templates = usePermission('meta.template.read');
  const [published, setPublished] = useState<string[]>();
  const [engines, setEngines] = useState<Record<string, string[]>>({});
  useEffect(() => {
    if (!manage || !templates) return;
    let live = true;
    request<Record<string, string[]>>(api + '/capabilities')
      .then((value) => {
        if (live) setEngines(value);
      })
      .catch(() => setEngines({}));
    return () => {
      live = false;
    };
  }, [manage, templates]);
  const [code, setCode] = useState(initial.code || '');
  const [doc, setDoc] = useState(initial.dsl);
  const [plan, setPlan] = useState<Preview>();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState(initial.version);
  const [saved, setSaved] = useState(Boolean(initial.pid));
  const [generation, remount] = useState(0);
  function edit(next: ReportDocument) {
    setDoc(next);
    setSaved(false);
    setPlan(undefined);
    setError('');
    setSelected('');
  }
  const layout = doc?.layout;
  const items = layout?.kind === 'cellGrid' ? layout.cells : layout?.blocks || [];
  const source = items.find((i) => i.id === selected);

  async function compile(file?: File) {
    setBusy(true);
    setError('');
    setPlan(undefined);
    setSelected('');
    try {
      const input: ReportDocument | ReportTemplate = file ? JSON.parse(await file.text()) : doc;
      const result = await request<Preview>(api + '/compile?code=' + encodeURIComponent(code), {
        method: 'POST',
        body: JSON.stringify(input),
      });
      const candidate = 'dsl' in input ? input.dsl : input;
      if (file && !result.diagnostic) {
        setDoc(candidate);
        remount((g) => g + 1);
        setSaved(false);
      }
      setPlan(result);
      if (result.sourceId) setSelected(result.sourceId);
    } catch {
      setError(
        text({
          zh: '无法读取或编译模板，请检查文件和访问权限。',
          en: 'Cannot read or compile the template. Check the file and permissions.',
        }),
      );
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!doc || !plan || plan.diagnostic || !code.trim()) return;
    setBusy(true);
    setError('');
    try {
      if (initial.pid && !revision) throw Error('STALE_DRAFT');
      const result = await reportDesignerService.save(
        doc,
        initial.pid ? { pid: initial.pid, revision: revision! } : { code },
      );
      setRevision(result.version);
      setSaved(true);
      onSave?.(result.pid);
    } catch (e) {
      if (e instanceof Error && e.message === 'STALE_DRAFT') {
        setError(
          text({
            zh: '其他人已保存新版本。请先保留当前编辑内容，再刷新核对。',
            en: 'A newer draft exists. Keep your edits before refreshing to compare.',
          }),
        );
        return;
      }
      setError(
        text({
          zh: '未能保存，请核对报表编码、引用版本和权限。',
          en: 'Save failed. Check the report code, revisions and permissions.',
        }),
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (selected)
      document.getElementById('report-source-' + selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected, plan]);

  return (
    <main className="flex-1 overflow-auto bg-slate-50 p-6 text-sm text-slate-800">
      <div className={'mx-auto space-y-5 ' + (layout ? 'max-w-screen-2xl' : 'max-w-5xl')}>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium text-blue-700">Report DSL · 2.1.0</p>
            <h1 className="mt-1 text-2xl font-semibold">
              {doc?.title || text({ zh: '导入报表模板', en: 'Import report template' })}
            </h1>
          </div>
          {manage && templates && engines.jasper?.length > 0 && (
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  const list = await request<{ name: string; outputFormat: string }[]>(
                    '/api/report-templates/published',
                  );
                  setPublished(
                    list
                      .filter((item) => engines.jasper.includes(item.outputFormat.toLowerCase()))
                      .map((item) => item.name),
                  );
                } catch {
                  setError(
                    text({
                      zh: '无法读取已发布的专业模板。',
                      en: 'Cannot load published templates.',
                    }),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {text({ zh: '专业模板', en: 'Professional templates' })} ·{' '}
              {engines.jasper.join(' / ').toUpperCase()}
            </button>
          )}
          {!initial.pid && (
            <button className={secondary} disabled={busy} onClick={onExit}>
              {text({ zh: '返回报表目录', en: 'Back to library' })}
            </button>
          )}
        </header>
        {manage && saved && initial.pid && revision && doc && (
          <PublicationPanel key={initial.pid + revision} pid={initial.pid} revision={revision} />
        )}
        {published && templates && manage && (
          <section data-testid="professional-templates" className="rounded-lg border bg-white p-4">
            {text({ zh: '已发布的专业模板', en: 'Published templates' })} · {published.length}
            <ul>
              {published.map((name, i) => (
                <li key={i}>{name}</li>
              ))}
            </ul>
          </section>
        )}
        {manage && (
          <section className="flex flex-wrap items-end gap-4 rounded-xl border bg-white p-5">
            <label className="grid gap-2">
              {text({ zh: '报表编码', en: 'Report code' })}
              <input
                className="rounded-md border p-2"
                required
                disabled={busy || !!initial.pid}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.trim());
                  setPlan(undefined);
                }}
              />
            </label>
            <label className="grid flex-1 gap-2">
              {text({ zh: '模板文件', en: 'Template file' })}
              <span className="w-fit cursor-pointer rounded-md border px-4 py-2 text-blue-700">
                {text({ zh: '选择 JSON 文件', en: 'Select JSON file' })}
              </span>
              <input
                type="file"
                aria-label={text({ zh: '模板文件', en: 'Template file' })}
                accept=".json"
                disabled={busy || editing || !code}
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void compile(file);
                }}
              />
            </label>
            <button
              className={secondary}
              disabled={
                busy ||
                editing ||
                !doc ||
                !code ||
                (layout?.kind === 'cellGrid' && !layout.cells.length)
              }
              onClick={() => void compile()}
            >
              {text({ zh: '重新编译', en: 'Recompile' })}
            </button>
            <button
              className={primary}
              disabled={busy || editing || !plan || !!plan.diagnostic || saved}
              onClick={() => void save()}
            >
              {text({ zh: '保存报表', en: 'Save report' })}
            </button>
          </section>
        )}
        {busy && <p role="status">{text({ zh: '处理中…', en: 'Working…' })}</p>}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        {plan?.diagnostic && (
          <div role="alert" className="rounded-lg bg-red-50 p-4 text-red-800">
            {text(
              (
                {
                  LEFT_PARENT: {
                    zh: '左父格必须位于同一行的左侧，并向下扩展。',
                    en: 'Select a downward expanding cell to the left on this row.',
                  },
                  TOP_PARENT: {
                    zh: '上父格必须位于同列上方，并支持横向扩展。',
                    en: 'Select a horizontal parent above this cell.',
                  },
                  CHILD_REVISION: {
                    zh: '找不到指定版本的子报表，请核对引用版本。',
                    en: 'Check the referenced child report revision.',
                  },
                  CHILD_CYCLE: {
                    zh: '子报表循环引用，请移除指向上级报表的引用。',
                    en: 'Remove the recursive child reference.',
                  },
                  SCHEMA: {
                    zh: '模板结构不符合 2.1 契约，请核对版本及字段。',
                    en: 'Check template version and fields.',
                  },
                } as Record<string, { zh: string; en: string }>
              )[plan.diagnostic.code] || {
                zh: '编译失败，请检查模板中的引用。',
                en: 'Check template references.',
              },
            )}
            <span> {plan.sourceId}</span>
            <details>
              <summary>{text({ zh: '诊断详情', en: 'Diagnostic details' })}</summary>
              {plan.diagnostic.code} · {plan.diagnostic.pointer}
            </details>
          </div>
        )}
        {plan && !plan.diagnostic && (
          <section
            data-testid="report-plan"
            className="rounded-lg border border-teal-200 bg-teal-50 p-4 text-teal-900"
          >
            {text({ zh: '编译成功', en: 'Compiled' })} · {plan.steps}{' '}
            {text({ zh: '步骤', en: 'steps' })} · {plan.edges} {text({ zh: '依赖', en: 'edges' })} ·{' '}
            {plan.stages} {text({ zh: '阶段', en: 'stages' })}
            <p className="mt-2 font-mono text-xs break-all">{plan.digest}</p>
          </section>
        )}
        {manage && !doc && !busy && (
          <>
            <GridSetup create={edit} />
            <SharedPicker choose={(v, r, g) => edit(reportFrom(v, r, g))} />
          </>
        )}
        {manage && doc?.layout.kind === 'block' && (
          <BlockEditor
            key={generation}
            doc={doc as BlockReport}
            onEdit={edit}
            stored={initial.pid && revision && saved ? { pid: initial.pid, revision } : undefined}
          />
        )}
        {manage && doc?.layout.kind === 'cellGrid' && (
          <GridEditor
            stored={initial.pid && revision && saved ? { pid: initial.pid, revision } : undefined}
            key={generation}
            doc={doc as CellGridReport}
            busy={busy}
            onDraft={setEditing}
            onEdit={edit}
            focusId={selected}
            code={code}
          />
        )}
        {manage && saved && initial.pid && doc && !busy && (
          <DatasetPreview pid={initial.pid} doc={doc} />
        )}
        {layout ? (
          <section className="rounded-xl border bg-white p-5">
            <h2 className="mb-4 font-semibold">
              {layout.kind === 'cellGrid' ? 'CellGrid' : 'Block'} · {items.length}{' '}
              {saved && text({ zh: ' · 已保存', en: ' · Saved' })}
            </h2>
            {source && 'row' in source && (
              <p className="mb-3">
                {source.row} / {source.column} · {source.content.kind}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {items.map((i) => (
                <button
                  key={i.id}
                  id={'report-source-' + i.id}
                  aria-pressed={selected === i.id}
                  className="truncate rounded-md border p-3 text-left aria-pressed:border-blue-600 aria-pressed:bg-blue-50"
                  onClick={() => setSelected(i.id)}
                >
                  {i.id}
                </button>
              ))}
            </div>
          </section>
        ) : (
          <p>
            {text({
              zh: '填写报表编码，选择 Block 或 CellGrid 的 JSON 文件，系统将自动校验并编译。',
              en: 'Enter a code and select a Block or CellGrid JSON file to validate and compile.',
            })}
          </p>
        )}
      </div>
    </main>
  );
}
