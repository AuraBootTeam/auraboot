import './designer-workspace.css';
import { TeamSections } from './TeamSections';
import { OutputCheck } from './OutputCheck';
import { inspectOutput } from './outputPolicy';
import { Dialogue } from './Dialogue';
import { BatchBindings } from './BatchBindings';
import { QualityPanel, useQuality } from './QualityPanel';
import { RepairDesk } from './RepairDesk';
import { compileRepair, importBinding } from './repairReview';
import { RevisionDesk } from './RevisionDesk';
import type { Draft, PendingInput } from './draftBackup';
import { Studio } from './Studio';
import { PlanInspector } from './PlanInspector';
import { ModelFocus, ruleTarget, type Target, type Inspection } from './inspection';
import { focusDiagnostic, focusRegion } from './workbenchKeys';
import { useReportHistory, record, type Timeline } from './history';
import { parentRepair } from './repair';
import { Workbench, useRecovery } from './Workbench';
import { Coordinates } from './grid/coordinates';
import { SharedPicker } from './SharedPicker';
import { reportFrom } from './catalog';
import { BlockEditor } from './BlockEditor';
import { WorkbookComparison } from './grid/WorkbookComparison';
import { compareWorkbook } from './grid/workbookProof';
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
export type Preview = {
  digest?: string;
  steps: number;
  edges: number;
  stages: number;
  location?: string;
  sourceLocation?: string;
  ruleNumber?: number;
  inspection?: Inspection;
  target?: Target;
  sourceId?: string;
  diagnostic?: { code: string; pointer: string };
};
const api = '/api/report-definitions';
const primary = 'report-action';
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
  const [fix, offer] = useState<ReturnType<typeof parentRepair>>();
  const [fileIssue, inspectFile] = useState<ReturnType<typeof importBinding>>();
  const [loadedRepair, markLoaded] = useState<ReportDocument>();
  const [parentCheck, checked] = useState<{ fix: typeof fix; code: string; result?: Preview }>();
  useEffect(() => {
    if (!fix) return;
    const ctl = new AbortController();
    void compileRepair(fix.updated, code, ctl.signal)
      .then((result) => {
        if (!ctl.signal.aborted)
          checked({ fix, code, result: result.digest && !result.diagnostic ? result : undefined });
      })
      .catch(() => {
        if (!ctl.signal.aborted) checked({ fix, code });
      });
    return () => ctl.abort();
  }, [fix, code]);
  const comparison =
    parentCheck?.fix === fix && parentCheck?.code === code ? parentCheck : undefined;
  const [undoFix, remember] = useState<{
    doc?: ReportDocument;
    plan: Preview;
    fix: NonNullable<typeof fix>;
    saved: boolean;
    log: Timeline;
  }>();
  async function applyRepair() {
    if (!fix || !plan || busy || !comparison?.result) return;
    setBusy(true);
    setError('');
    try {
      const verified = await request<Preview>(api + '/compile?code=' + encodeURIComponent(code), {
        method: 'POST',
        body: JSON.stringify(fix.updated),
      });
      if (verified.diagnostic || !verified.digest || verified.digest !== comparison.result.digest)
        throw Error();
      remember({ doc, plan, fix, saved, log: journal.log });
      if (doc) journal.replace(record(journal.log, doc, fix.updated, 'repair'));
      setDoc(fix.updated);
      remount((g) => g + 1);
      setSaved(false);
      setPlan(verified);
      setSelected(fix.id);
      offer(undefined);
    } catch {
      setError(
        text({
          zh: '修复候选未通过编译，已保留原稿。',
          en: 'Candidate failed compilation. Original kept.',
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  const [buffer, setBuffer] = useState<PendingInput>();
  const editing = buffer !== undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selection, choose] = useState<{ id: string; focus: boolean; rule?: number }>({
    id: '',
    focus: false,
  });
  const [modelFocus, focusModel] = useState<Extract<Target, { kind: 'model' }>>();
  const root = React.useRef<HTMLElement>(null);
  const selected = selection.id;
  function setSelected(id: string) {
    focusModel(undefined);
    choose({ id, focus: false });
  }
  const [revision, setRevision] = useState(initial.version);
  const [saved, setSaved] = useState(Boolean(initial.pid));
  const [generation, remount] = useState(0);
  const [wide, full] = useState(false);
  const [copyCode, renameCopy] = useState('');
  const [conflict, lock] = useState(false);
  const journal = useReportHistory(edit);
  const recover = useRecovery({
    log: journal.log,
    pid: initial.pid,
    version: revision,
    code,
    doc,
    dirty: !saved || editing,
    buffer,
    manage,
  });
  const quality = useQuality(
    manage && !recover.entry ? doc : undefined,
    code,
    buffer,
    recover.online,
  );
  const [elapsed, duration] = useState(0);

  function edit(next: ReportDocument) {
    inspectFile(undefined);
    markLoaded(undefined);
    remember(undefined);
    offer(undefined);
    if (!doc && next.layout.kind === 'cellGrid') {
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('[data-testid="grid-editor"] [data-binding]')
          ?.scrollIntoView?.({ block: 'center' }),
      );
    }
    setDoc(next);
    setSaved(false);
    setPlan(undefined);
    setError('');
    setSelected('');
  }
  const output = doc && inspectOutput(doc);
  const layout = doc?.layout;
  const items = layout?.kind === 'cellGrid' ? layout.cells : layout?.blocks || [];
  const cellLabels = React.useMemo(
    () => (layout?.kind === 'cellGrid' ? new Coordinates(layout) : undefined),
    [layout],
  );
  function location(candidate: ReportDocument, id?: string) {
    if (!id) return;
    const layout = candidate.layout;
    if (layout?.kind === 'cellGrid') {
      try {
        const index = new Coordinates(layout);
        if (index.owners.has(id)) return index.label(id);
      } catch {
        // An invalid imported grid can have duplicate or missing axes.
        return;
      }
    } else if (layout?.kind === 'block' && Array.isArray(layout.blocks)) {
      const at = layout.blocks.findIndex((b) => b?.id === id);
      if (at >= 0) return text({ zh: '区块', en: 'Block' }) + ' ' + (at + 1);
    }
  }
  function inspectTarget(target: Target, diagnostic?: string) {
    if (target.kind === 'canvas') return locate(target.id, target.rule);
    if (target.kind === 'model') return focusModel(target);
    const element = root.current?.querySelectorAll<HTMLElement>(
      '[data-testid="' + target.kind + '"]',
    )[target.index];
    if (!element) return;
    const nested =
      target.kind === 'panel-rule' && target.field
        ? element.querySelector<HTMLElement>('[data-rule-field="' + target.field + '"]')
        : null;
    focusDiagnostic(nested ?? element, diagnostic);
  }
  function locate(id: string, rule?: number) {
    choose({ id, focus: true, rule });
    if (layout?.kind === 'block') {
      const target = document.getElementById('block-source-' + id);
      target?.click();
      target?.focus();
    }
  }
  const canLocate =
    plan?.sourceId &&
    plan.location &&
    doc &&
    (cellLabels?.owners.has(plan.sourceId) || items.some((i) => i.id === plan.sourceId)) &&
    location(doc, plan.sourceId) === plan.sourceLocation;
  const repairLabel = (id: string) =>
    (fix && location(fix.updated, id)) ?? text({ zh: '无效引用', en: 'Invalid reference' });

  async function compile(file?: File) {
    inspectFile(undefined);
    remember(undefined);
    offer(undefined);
    setBusy(true);
    setError('');
    setPlan(undefined);
    setSelected('');
    try {
      const input: ReportDocument | ReportTemplate = file ? JSON.parse(await file.text()) : doc;
      const started = performance.now();
      const result = await request<Preview>(api + '/compile?code=' + encodeURIComponent(code), {
        method: 'POST',
        body: JSON.stringify(input),
      });
      const candidate = 'dsl' in input ? input.dsl : input;
      const parent =
        result.diagnostic && file
          ? parentRepair(candidate, result.sourceId, result.diagnostic.code)
          : undefined;
      if (file) offer(parent);
      if (file && !result.diagnostic) {
        if (doc) journal.replace(record(journal.log, doc, candidate, 'import'));
        setDoc(candidate);
        remount((g) => g + 1);
        setSaved(false);
      }
      duration(Math.round(performance.now() - started));
      const label = result.diagnostic ? location(candidate, result.sourceId) : undefined;
      const pointer = result.diagnostic?.pointer ?? '';
      const tr = (zh: string, en: string) => text({ zh, en });
      if (file && !doc && result.diagnostic && !parent) inspectFile(importBinding(candidate, tr));
      const rule = /\/cells\/\d+\/rules\/(\d+)/.exec(pointer);
      const indexed = ruleTarget(pointer, candidate, tr);
      const live = doc && ruleTarget(pointer, doc, tr);
      const ruleNumber = rule ? Number(rule[1]) : undefined;
      const target =
        indexed &&
        live &&
        (!file ||
          (!!result.sourceId &&
            result.sourceId ===
              (live.target.kind === 'report-chart'
                ? doc?.charts?.[live.target.index]?.id
                : undefined)))
          ? live.target
          : undefined;
      setPlan({
        ...result,
        target,
        location:
          indexed?.label ??
          (label && ruleNumber !== undefined
            ? label + ' · ' + tr('条件规则', 'Condition') + ' ' + (ruleNumber + 1)
            : label),
        sourceLocation: label,
        ruleNumber,
      });
      if (result.sourceId && label && doc && location(doc, result.sourceId) === label)
        setSelected(result.sourceId);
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

  async function save(copy = false) {
    if ((conflict && !copy) || !doc || !plan || plan.diagnostic || !code.trim()) return;
    setBusy(true);
    setError('');
    try {
      if (initial.pid && !revision) throw Error('STALE_DRAFT');
      const result = await reportDesignerService.save(
        doc,
        copy
          ? { code: copyCode }
          : initial.pid
            ? { pid: initial.pid, revision: revision! }
            : { code },
      );
      remember(undefined);
      setRevision(result.version);
      if (!recover.entry) {
        if (copy) recover.clear();
        else recover.submitted(result.version ?? 0);
      }
      setSaved(true);
      onSave?.(result.pid);
    } catch (e) {
      if (e instanceof Error && (e.message === 'STALE_DRAFT' || e.name === 'STALE_DRAFT')) {
        lock(true);
        void recover.latest();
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
    if (selected && !selection.focus && !plan?.diagnostic)
      document.getElementById('report-source-' + selected)?.scrollIntoView({ block: 'nearest' });
  }, [selected, selection.focus, plan]);

  const [repairInputs, keepInputs] = useState<{ schema: string; params: string }>();
  const inputSchema = JSON.stringify([code, doc?.parameters, doc?.panel]);
  const [trialParams, setTrialParams] = useState<string>();
  const imported =
    doc?.layout.kind === 'cellGrid' && (doc as CellGridReport).workbookProof
      ? (doc as CellGridReport)
      : undefined;
  const [verified, verify] = React.useState<{
    doc?: CellGridReport;
    code: string;
    params?: string;
  }>();
  const structuralMismatch = React.useMemo(
    () => imported && compareWorkbook(imported).some((d) => d.critical),
    [imported],
  );
  const mismatch =
    imported &&
    (structuralMismatch ||
      ((verified?.doc !== imported || verified.params !== trialParams || verified.code !== code) &&
        imported.workbookProof!.sheets.some((s) => s.checks.some((c) => c.locked))));
  const [audit, setAudit] = useState<HTMLDivElement | null>(null);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<HTMLDivElement | null>(null);
  const [reading, read] = useState(false);
  function switchMode(open: boolean) {
    read(open);
    if (!open)
      requestAnimationFrame(() => {
        if (root.current)
          focusRegion(root.current, layout?.kind === 'block' ? 'block-editor' : 'grid-editor');
      });
  }
  function loadDraft(draft: Draft) {
    if (!initial.pid) setCode(draft.code);
    lock(draft.version !== (recover.current?.version ?? initial.version));
    setRevision(draft.version);
    journal.replace(draft.log);
    edit(draft.doc);
    setBuffer(draft.buffer);
    recover.accept();
    remount((g) => g + 1);
  }
  const content = (
    <main
      ref={root}
      data-design={manage && !recover.entry && !reading ? doc?.layout.kind : undefined}
      data-focus={wide || undefined}
      className={
        (wide ? 'fixed inset-0 z-50 ' : 'flex-1 ') +
        'overflow-auto bg-slate-50 p-3 text-sm text-slate-800 sm:p-6'
      }
    >
      {reading && <div ref={setPreview} className="mx-auto max-w-screen-2xl" />}
      <div
        hidden={reading}
        data-design-flow
        className={'mx-auto space-y-2 ' + (layout ? 'max-w-screen-2xl' : 'max-w-5xl')}
      >
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <p className="order-last text-xs text-slate-500">
              {doc ? (doc.layout.kind === 'block' ? 'Block' : 'CellGrid') : 'Report DSL · 2.1.0'}
            </p>
            <h1 className="text-xl font-semibold">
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
          {manage && doc && !recover.entry && <div ref={setDock} className="design-dock" />}
        </header>
        {manage && !recover.entry && doc && (
          <Dialogue
            doc={doc}
            code={code}
            disabled={busy || editing || conflict || !!recover.newer || reading}
            apply={(next, result, run, ms) => {
              journal.replace(record(journal.log, doc, next, 'dialogue'));
              edit(next);
              setPlan(result);
              duration(ms);
              remount((g) => g + 1);
              if (run) switchMode(true);
            }}
          />
        )}
        {manage && (
          <Workbench
            doc={recover.entry ? undefined : doc}
            dirty={!saved || editing}
            revision={revision}
            recover={recover}
            disabled={busy || editing}
            wide={wide}
            toggle={() => full((v) => !v)}
            select={locate}
            restore={loadDraft}
          />
        )}
        <div
          data-testid="design-review"
          className="flex flex-wrap items-center gap-2 empty:hidden [&>details[open]]:basis-full [&>div:has(details[open])]:basis-full"
        >
          {manage && !recover.entry && doc && (
            <>
              <TeamSections
                key={'team' + JSON.stringify([doc, code, trialParams])}
                doc={doc}
                disabled={
                  editing || busy || conflict || !!recover.newer || reading || !recover.online
                }
                apply={(next) => {
                  journal.replace(record(journal.log, doc, next, 'repair'));
                  edit(next);
                  remount((g) => g + 1);
                }}
              />
              <BatchBindings
                locate={locate}
                key={JSON.stringify([doc, code, trialParams])}
                doc={doc}
                code={code}
                params={trialParams}
                disabled={
                  editing || busy || conflict || !!recover.newer || reading || !recover.online
                }
                apply={(next) => {
                  journal.replace(record(journal.log, doc, next, 'repair'));
                  edit(next);
                  remount((g) => g + 1);
                }}
              />
            </>
          )}
          {manage && !recover.entry && doc && (
            <QualityPanel
              context={{ pid: initial.pid, revision, params: trialParams }}
              quality={quality}
              doc={doc}
              code={code}
              rollback={
                !saved && journal.log.past.at(-1)?.action === 'repair'
                  ? () => {
                      if (journal.move(doc, -1)) remount((g) => g + 1);
                    }
                  : undefined
              }
              disabled={busy || conflict || !!recover.newer || reading || !recover.online}
              editing={editing}
              locate={inspectTarget}
              focusInput={() =>
                root.current?.querySelector<HTMLInputElement>('[data-formula-input]')?.focus()
              }
              apply={({ next, after, decision }) => {
                if (busy || editing || decision !== 'ok' || after.diagnostic || !after.digest)
                  return;
                if (trialParams) keepInputs({ schema: inputSchema, params: trialParams });
                journal.replace(record(journal.log, doc, next, 'repair'));
                edit(next);
                setPlan(after);
                remount((g) => g + 1);
              }}
            />
          )}
          {manage && !recover.entry && doc && <div ref={setAudit} />}
          {manage && (
            <RevisionDesk
              doc={doc}
              revision={revision}
              pid={initial.pid}
              log={journal.log}
              recover={recover}
              disabled={busy || editing}
              restore={loadDraft}
              move={(delta) => {
                if (doc && journal.move(doc, delta)) remount((g) => g + 1);
              }}
              apply={(snapshot) => {
                if (doc) {
                  journal.replace(record(journal.log, doc, snapshot, 'restore'));
                  edit(snapshot);
                  remount((g) => g + 1);
                }
              }}
            />
          )}
        </div>
        {(conflict || !!recover.newer) && !recover.entry && doc && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
            <label>
              {text({ zh: '副本编码', en: 'Copy code' })}{' '}
              <input
                className="rounded border bg-white p-2"
                maxLength={64}
                value={copyCode}
                onChange={(e) => renameCopy(e.target.value.trim())}
              />
            </label>
            <button
              className={secondary}
              disabled={
                !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(copyCode) ||
                copyCode === code ||
                busy ||
                editing ||
                !plan ||
                !!plan.diagnostic ||
                !recover.online
              }
              onClick={() => void save(true)}
            >
              {text({ zh: '另存为新报表', en: 'Save as new report' })}
            </button>
            <span>
              {text({
                zh: '校验通过后可另存，不覆盖原版本。',
                en: 'Compile first to save a separate report.',
              })}
            </span>
          </div>
        )}
        {conflict && (
          <div
            className="rounded border border-amber-400 bg-amber-50 p-3"
            data-testid="draft-conflict"
          >
            {text({
              zh: '版本冲突。当前副本不能覆盖服务器，请先导出模板再核对最新版本。',
              en: 'Revision changed. Export this copy before reviewing the latest version.',
            })}
          </div>
        )}
        {!recover.entry && manage && doc && output && (
          <div className="rounded border bg-white p-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!doc.page.requireCharts}
                disabled={busy}
                onChange={(e) =>
                  journal.commit(doc, {
                    ...doc,
                    page: { ...doc.page, requireCharts: e.target.checked },
                  })
                }
              />
              {text({
                zh: '发布时要求所有图表随报表输出',
                en: 'Require all charts in published output',
              })}
            </label>
            <OutputCheck {...output} />
          </div>
        )}
        {!recover.entry && manage && imported && (
          <WorkbookComparison
            doc={imported}
            code={code}
            params={trialParams}
            verify={(candidate) => verify({ doc: candidate, code, params: trialParams })}
          />
        )}
        {!recover.entry && manage && saved && initial.pid && revision && doc && (
          <PublicationPanel
            blocked={
              !!mismatch ||
              !!output?.blocked ||
              !quality.ready ||
              !!recover.newer ||
              conflict ||
              busy
            }
            status={
              recover.newer || conflict
                ? text({ zh: '版本已变化，请先对比', en: 'Compare the newer revision first' })
                : mismatch
                  ? text({
                      zh: '请先核对原始工作簿并解决关键差异',
                      en: 'Resolve critical workbook differences first',
                    })
                  : output?.blocked
                    ? text({ zh: '请处理输出预检问题', en: 'Resolve output issues first' })
                    : quality.status
            }
            key={initial.pid + revision}
            pid={initial.pid}
            revision={revision}
          />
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
        {!recover.entry && manage && (
          <section
            data-testid="design-settings"
            className="flex flex-wrap items-end gap-4 rounded-xl border bg-white p-5"
          >
            <label className="grid gap-2">
              {text({ zh: '报表编码', en: 'Report code' })}
              <input
                className="rounded-md border p-2"
                required
                disabled={busy || !!initial.pid}
                value={code}
                onChange={(e) => {
                  remember(undefined);
                  offer(undefined);
                  setCode(e.target.value.trim());
                  inspectFile(undefined);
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
              data-report-command="compile"
              title="Ctrl / ⌘ + Enter"
              onClick={() => void compile()}
            >
              {text({ zh: '重新编译', en: 'Recompile' })}
            </button>
            <button
              className={primary}
              data-report-command="save"
              title="Ctrl / ⌘ + S"
              disabled={conflict || busy || editing || !plan || !!plan.diagnostic || saved}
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
        {fileIssue && !doc && manage && !recover.entry && (
          <div className="space-y-2">
            <p>
              {text({
                zh: '模板存在失效绑定。确认后会将修复的模板载入草稿。',
                en: 'Broken template bindings. Confirm to load the repaired template as a draft.',
              })}
            </p>
            <RepairDesk
              doc={fileIssue.doc}
              code={code}
              items={fileIssue.items}
              disabled={busy || editing || conflict || !!recover.newer || !recover.online}
              close={() => inspectFile(undefined)}
              apply={(result) => {
                if (
                  result.decision !== 'ok' ||
                  busy ||
                  editing ||
                  conflict ||
                  recover.newer ||
                  !recover.online
                )
                  return;
                edit(result.next);
                markLoaded(result.next);
                setPlan(result.after);
                remount((g) => g + 1);
              }}
            />
          </div>
        )}
        {loadedRepair && loadedRepair === doc && !saved && manage && (
          <button
            type="button"
            className={secondary}
            disabled={busy || editing}
            onClick={() => {
              setDoc(undefined);
              markLoaded(undefined);
              setPlan(undefined);
              remount((g) => g + 1);
            }}
          >
            {text({ zh: '撤销修复导入', en: 'Undo repaired import' })}
          </button>
        )}
        {fix && manage && (
          <section
            data-testid="repair-diff"
            className="space-y-2 rounded-lg border bg-amber-50 p-4"
          >
            <h3>
              {text({
                zh: '找到唯一满足方向和位置约束的父格',
                en: 'One parent matches direction and placement',
              })}
            </h3>
            <p>
              {repairLabel(fix.id)} ·{' '}
              {fix.side === 'left'
                ? text({ zh: '左父格', en: 'Left parent' })
                : text({ zh: '上父格', en: 'Top parent' })}{' '}
              · <del>{repairLabel(fix.from)}</del> → <ins>{repairLabel(fix.to)}</ins>
            </p>
            <p data-testid="parent-comparison">
              {text({ zh: '原模板编译未通过', en: 'Original failed compilation' })} →{' '}
              {!comparison
                ? text({ zh: '核对中…', en: 'Checking…' })
                : comparison.result
                  ? text({ zh: '候选编译通过', en: 'Candidate compiled' }) +
                    ' · ' +
                    comparison.result.steps +
                    text({ zh: ' 步', en: ' steps' })
                  : text({
                      zh: '候选未通过，原稿不变',
                      en: 'Candidate rejected. Original retained.',
                    })}
            </p>
            <button
              className="rounded border bg-white p-2"
              disabled={busy || editing || !comparison?.result || conflict || !!recover.newer}
              onClick={() => void applyRepair()}
            >
              {text({ zh: '应用修复并编译', en: 'Apply fix and compile' })}
            </button>
            <button className="ml-3 p-2" disabled={busy} onClick={() => offer(undefined)}>
              {text({ zh: '忽略建议', en: 'Ignore suggestion' })}
            </button>
          </section>
        )}
        {undoFix && manage && (
          <button
            className="rounded border p-2"
            disabled={busy || editing}
            onClick={() => {
              journal.replace(undoFix.log);
              setDoc(undoFix.doc);
              setPlan(undoFix.plan);
              offer(undoFix.fix);
              setSaved(undoFix.saved);
              remount((g) => g + 1);
              remember(undefined);
            }}
          >
            {text({ zh: '撤销本次修复', en: 'Undo this repair' })}
          </button>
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
                  RULE_DOMAIN: {
                    zh: '条件格式的上限必须大于下限。',
                    en: 'Set the upper bound above the lower bound.',
                  },
                  RULE_EFFECT: {
                    zh: '请为条件规则设置样式、显隐或可视效果。',
                    en: 'Choose a style, visibility setting or visual effect.',
                  },
                  RULE_REFERENCE: {
                    zh: '条件规则引用的单元格不存在。',
                    en: 'The rule references a missing cell.',
                  },
                  PANEL_NUMBER: {
                    zh: '请输入有效数字，整数最多 38 位，小数最多 18 位。',
                    en: 'Enter a number with up to 38 integer digits and 18 decimal places.',
                  },
                  PANEL_PARAMETER: {
                    zh: '引用参数已失效，请重新选择。',
                    en: 'Select a valid parameter reference.',
                  },
                  PANEL_ASSIGNMENT: {
                    zh: '动作和赋值内容不匹配，请重新选择动作。',
                    en: 'Select an action matching the assigned value.',
                  },
                  PANEL_TARGET: {
                    zh: '动作目标已失效，请重新选择参数。',
                    en: 'Select an available action target.',
                  },
                  PANEL_SOURCE: {
                    zh: '事件来源已失效，请重新绑定。',
                    en: 'Select an available event source.',
                  },
                  PANEL_LABEL: { zh: '请输入操作按钮的标题。', en: 'Enter a button label.' },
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
            {canLocate || plan.target ? (
              <button
                className={secondary + ' ml-2'}
                type="button"
                disabled={busy || editing}
                onClick={() =>
                  plan.target
                    ? inspectTarget(plan.target, plan.diagnostic?.code)
                    : locate(plan.sourceId!, plan.ruleNumber)
                }
              >
                {text({ zh: '定位到', en: 'Go to' })} {plan.location}
              </button>
            ) : (
              plan.location && <span> · {plan.location}</span>
            )}
          </div>
        )}
        {plan && !plan.diagnostic && (
          <section
            data-testid="report-plan"
            className="rounded-lg border border-teal-200 bg-teal-50 p-4 text-teal-900"
          >
            {text({ zh: '编译成功', en: 'Compiled' })} · {plan.steps}{' '}
            {text({ zh: '步骤', en: 'steps' })} · {plan.edges} {text({ zh: '依赖', en: 'edges' })} ·{' '}
            {plan.stages} {text({ zh: '阶段', en: 'stages' })} ·{' '}
            {text({ zh: '请求往返', en: 'Round trip' })} {elapsed} ms
            {doc && plan.inspection && (
              <PlanInspector
                doc={doc}
                info={plan.inspection}
                locate={inspectTarget}
                disabled={busy || editing}
              />
            )}
          </section>
        )}
        {!recover.entry && manage && !doc && !busy && (
          <>
            <GridSetup create={edit} />
            <SharedPicker create={edit} choose={(v, r, g) => edit(reportFrom(v, r, g))} />
          </>
        )}
        {!recover.entry && manage && doc?.layout.kind === 'block' && (
          <fieldset disabled={busy} className="design-block-host min-w-0">
            <ModelFocus.Provider value={modelFocus}>
              <BlockEditor
                key={generation}
                doc={doc as BlockReport}
                journal={journal}
                stored={
                  initial.pid && revision && saved ? { pid: initial.pid, revision } : undefined
                }
              />
            </ModelFocus.Provider>
          </fieldset>
        )}
        {!recover.entry && manage && doc?.layout.kind === 'cellGrid' && (
          <ModelFocus.Provider value={modelFocus}>
            <GridEditor
              stored={initial.pid && revision && saved ? { pid: initial.pid, revision } : undefined}
              key={generation}
              doc={doc as CellGridReport}
              busy={busy}
              formulaHint={quality.items.find((x) => x.code === 'INPUT')?.message}
              onDraft={setBuffer}
              initialInput={buffer}
              journal={journal}
              focusRequest={selection}
              code={code}
            />
          </ModelFocus.Provider>
        )}
        {!recover.entry && manage && saved && initial.pid && doc && !busy && (
          <DatasetPreview pid={initial.pid} doc={doc} />
        )}
        {recover.entry ? null : layout ? (
          <section className="rounded-xl border bg-white p-5">
            <h2 className="mb-4 font-semibold">
              {layout.kind === 'cellGrid' ? 'CellGrid' : 'Block'} · {items.length}{' '}
              {saved && text({ zh: ' · 已保存', en: ' · Saved' })}
            </h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {items.map((i, n) => (
                <button
                  key={i.id}
                  id={'report-source-' + i.id}
                  aria-pressed={selected === i.id}
                  className="truncate rounded-md border p-3 text-left aria-pressed:border-blue-600 aria-pressed:bg-blue-50"
                  onClick={() => locate(i.id)}
                >
                  {layout.kind === 'cellGrid'
                    ? cellLabels?.label(i.id)
                    : text({ zh: '区块', en: 'Block' }) + ' ' + (n + 1)}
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
  return (
    <Studio.Provider
      value={{
        dock,
        audit,
        trialParams: setTrialParams,
        resumeTrial:
          repairInputs?.schema === inputSchema && trialParams === repairInputs.params
            ? trialParams
            : undefined,
        inspect: inspectTarget,
        runtime:
          saved && initial.pid && revision
            ? () => {
                read(false);
                requestAnimationFrame(() => {
                  if (root.current) focusRegion(root.current, 'report-runtime');
                });
              }
            : undefined,
        preview,
        code,
        busy: busy || editing,
        show: switchMode,
        compile: () => void compile(),
        save: () => void save(),
        canSave: !!code && !conflict && !!plan && !plan.diagnostic && !saved,
      }}
    >
      {content}
    </Studio.Provider>
  );
}
