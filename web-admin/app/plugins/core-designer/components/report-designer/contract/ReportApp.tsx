import { approvalAccess, useApprovalAccess } from '~/shared/services/approvalAccess';
import { useState } from 'react';
import { usePermission } from '~/contexts/AuthContext';
import { userPreferenceService } from '~/shared/services/userPreferenceService';
import { request, reportDesignerService } from '../services/reportDesignerService';
import { useLabel, buttonClass as btn, inputClass as input } from './grid/GridSetup';
import { blueprint } from './blueprint';

type Receipt = {
  code: string;
  title: string;
  label: string;
  metric: string;
  model?: string;
  process?: string;
  published?: boolean;
  deployed?: boolean;
  report?: string;
  instance?: string;
  confirmed?: boolean;
  retiring?: boolean;
};
const models = '/api/meta/models',
  key = 'report.app.current';
const post = <T,>(url: string, data?: unknown) =>
  request<T>(url, { method: 'POST', body: JSON.stringify(data) });
const id = (value: string) => encodeURIComponent(value);
export function ReportApp() {
  const t = useLabel();
  const modelAccess = usePermission('meta.model.update');
  const access = useApprovalAccess();
  const template = approvalAccess.template;
  const [title, name] = useState(''),
    [label, dimension] = useState(''),
    [metric, measure] = useState(''),
    [current, show] = useState<Receipt>(),
    [busy, wait] = useState(false),
    [error, warn] = useState(''),
    [open, toggle] = useState(false);
  if (!modelAccess || !access?.manage || !access.execute) return null;
  const plan = current
    ? blueprint(current.code, current.title, current.label, current.metric)
    : undefined;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    warn('');
    wait(true);
    try {
      await action();
    } catch {
      warn(
        t(
          '操作未完成，请检查模型、审批服务、报表权限和当前版本。已完成步骤会保留。',
          'Check model, approval service, report permissions and versions. Completed steps are retained.',
        ),
      );
    } finally {
      wait(false);
    }
  }
  async function checkpoint(next: Receipt) {
    show(next);
    await userPreferenceService.set(key, next);
  }
  async function load() {
    toggle(true);
    if (!(await approvalAccess.discover()).manage) throw Error();
    const stored = await userPreferenceService.get<Receipt | null>(key);
    if (stored?.code) {
      blueprint(stored.code, stored.title, stored.label, stored.metric);
      show(stored);
    }
  }
  async function advance() {
    if (!current || !plan) return;
    const app = current;
    if (!app.model) {
      const row = await post<{ pid: string }>(models, plan.model);
      await checkpoint({ ...app, model: row.pid });
    } else if (!app.process) {
      const row = await template<{ pid: string }>('create', plan.process);
      await checkpoint({ ...app, process: row.pid });
    } else if (!app.published) {
      if (
        !window.confirm(
          t('发布模型并创建物理表？', 'Publish this model and create its database table?'),
        )
      )
        return;
      const row = await post<{ status: string }>(models + '/' + id(app.model) + '/publish', {
        impactAcknowledged: true,
      });
      if (row.status !== 'published') throw Error();
      await checkpoint({ ...app, published: true });
    } else if (!app.deployed) {
      if (!window.confirm(t('确认部署发起人自审流程？', 'Deploy this self-review process?')))
        return;
      const row = await template('deploy', {
        pid: app.process,
        processKey: plan.process.processKey,
      });
      if (row.status !== 'deployed') throw Error();
      await checkpoint({ ...app, deployed: true });
    } else if (!app.report) {
      const compiled = await post<{ diagnostic?: unknown }>(
        '/api/report-definitions/compile?code=' + plan.report,
        plan.doc,
      );
      if (compiled.diagnostic) throw Error();
      const saved = await reportDesignerService.save(plan.doc, { code: plan.report });
      if (!saved.pid) throw Error();
      await checkpoint({ ...app, report: saved.pid });
    } else {
      const binding = {
        pid: app.process,
        processKey: plan.process.processKey,
        reportPid: app.report,
        modelCode: app.code,
      };
      if (!app.instance) {
        const instance = await template<{ instanceId: string }>('start', binding);
        await checkpoint({ ...app, instance: instance.instanceId });
      } else if (!app.confirmed) {
        const status = await template('approve', {
          ...binding,
          instance: app.instance,
          comment: t('已复核应用草稿', 'Reviewed application draft'),
        });
        if (status.status !== 'completed') throw Error();
        await checkpoint({ ...app, confirmed: true });
      }
    }
  }
  async function retire() {
    if (
      !current ||
      !plan ||
      !window.confirm(
        t(
          '卸载本次生成的报表草稿和流程，并归档已发布模型？保留物理表和业务数据。',
          'Remove the generated draft and workflow, archive the published model and retain business data?',
        ),
      )
    )
      return;
    let app = { ...current, retiring: true };
    if (app.report) {
      const path = '/api/report-definitions/' + id(app.report);
      const rec = await request<{ code: string; version: number }>(path);
      const history = await request<unknown[]>('/api/report-publications/' + id(app.report));
      if (rec.code !== plan.report || rec.version !== 1 || history.length) throw Error();
    }
    if (app.model) {
      const model = await request<{ code: string }>(models + '/' + id(app.model));
      if (model.code !== plan.code) throw Error();
    }
    if (app.process) {
      await template('inspect', { pid: app.process, processKey: plan.process.processKey });
    }
    await checkpoint(app);
    if (app.deployed && app.process) {
      await template('undeploy', { pid: app.process, processKey: plan.process.processKey });
      app = { ...app, deployed: false };
      await checkpoint(app);
    }
    if (app.process) {
      await template('remove', { pid: app.process, processKey: plan.process.processKey });
      app = { ...app, process: undefined };
      await checkpoint(app);
    }
    if (app.report) {
      await request('/api/report-definitions/' + id(app.report), { method: 'DELETE' });
      app = { ...app, report: undefined };
      await checkpoint(app);
    }
    if (app.model && app.published) {
      const result = await post<{ status: string }>(models + '/' + id(app.model) + '/unpublish');
      if (result.status !== 'archived') throw Error();
    }
    await userPreferenceService.set(key, {});
    show(undefined);
    name('');
    dimension('');
    measure('');
  }
  const step = !current?.model
    ? t('创建模型草稿', 'Create model draft')
    : !current.process
      ? t('创建流程草稿', 'Create process draft')
      : !current.published
        ? t('发布业务模型', 'Publish business model')
        : !current.deployed
          ? t('部署审批流程', 'Deploy review process')
          : !current.report
            ? t('生成报表草稿', 'Generate report draft')
            : !current.instance
              ? t('发起草稿复核', 'Start review')
              : t('确认自审', 'Confirm self-review');
  return (
    <fieldset className="min-w-0 space-y-3 text-sm" data-testid="report-app" disabled={busy}>
      <button type="button" className={btn} onClick={() => (open ? toggle(false) : void run(load))}>
        {t('报表应用向导', 'Report application wizard')}
      </button>
      {open && (
        <div className="space-y-3 rounded-lg border bg-white p-4">
          <p>
            {t(
              '生成单一维度的金额台账。每个分组键对应一条记录。流程用于发起人自审，报表仅保存草稿。',
              'Create a ledger with one record per grouping key. The starter reviews the draft. Reports stay unpublished.',
            )}
          </p>
          {error && <p role="alert">{error}</p>}
          {!current ? (
            <div className="flex flex-wrap gap-2">
              <input
                className={input}
                aria-label={t('应用名称', 'App name')}
                placeholder={t('应用名称', 'App name')}
                value={title}
                maxLength={50}
                onChange={(e) => name(e.target.value)}
              />
              <input
                className={input}
                aria-label={t('分组名称', 'Group label')}
                placeholder={t('分组名称', 'Group label')}
                value={label}
                maxLength={50}
                onChange={(e) => dimension(e.target.value)}
              />
              <input
                className={input}
                aria-label={t('指标名称', 'Metric label')}
                placeholder={t('指标名称', 'Metric label')}
                value={metric}
                maxLength={50}
                onChange={(e) => measure(e.target.value)}
              />
              <button
                className={btn}
                disabled={
                  !!error ||
                  !title.trim() ||
                  !label.trim() ||
                  !metric.trim() ||
                  label.trim() === metric.trim()
                }
                onClick={() =>
                  show({
                    code: 'rpa_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12),
                    title,
                    label,
                    metric,
                  })
                }
              >
                {t('预览依赖', 'Preview dependencies')}
              </button>
            </div>
          ) : (
            <>
              <h3 className="font-semibold">
                {current.title} · {t('按', 'By')} {current.label} {t('汇总', 'sum')}{' '}
                {current.metric}
              </h3>
              <ol className="grid gap-2 sm:grid-cols-3">
                {[
                  [
                    t('业务模型', 'Business model'),
                    current.model,
                    current.published ? t('已发布', 'Published') : t('草稿', 'Draft'),
                  ],
                  [
                    t('自审流程', 'Self-review'),
                    current.process,
                    current.deployed ? t('已部署', 'Deployed') : t('草稿', 'Draft'),
                  ],
                  [
                    t('报表', 'Report'),
                    current.report,
                    current.confirmed ? t('已复核', 'Reviewed') : t('草稿', 'Draft'),
                  ],
                ].map(([name, created, state]) => (
                  <li key={name} className="rounded-lg border bg-slate-50 p-3">
                    {name}
                    <span className="ml-2 text-slate-600">
                      {created ? state : t('待创建', 'Pending')}
                    </span>
                  </li>
                ))}
              </ol>
              <details>
                <summary className="cursor-pointer text-slate-600">
                  {t('资源编码', 'Resource codes')}
                </summary>
                <span data-testid="application-code">{current.code}</span> →{' '}
                {plan?.process.processKey} → {plan?.report}
              </details>
              {current.report && (
                <a
                  className="mr-2 text-blue-700"
                  target="_blank"
                  rel="noreferrer"
                  href={'/report-designer/' + id(current.report)}
                >
                  {t('打开报表草稿', 'Open draft')}
                </a>
              )}
              {current.confirmed && (
                <p role="status">
                  {t('复核完成，报表未发布', 'Review completed. Report is unpublished.')}
                </p>
              )}
              {!current.confirmed && !current.retiring && (
                <button data-testid="app-step" className={btn} onClick={() => void run(advance)}>
                  {step}
                </button>
              )}
              {(!current.instance || current.confirmed) && (
                <button className={btn} onClick={() => void run(retire)}>
                  {t('卸载应用', 'Uninstall app')}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}
