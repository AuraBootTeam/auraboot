import { OutputCheck } from '~/plugins/core-designer/components/report-designer/contract/OutputCheck';
import { ResultLineage } from '~/plugins/core-designer/components/report-designer/contract/ResultLineage';
import type { ChartSpec } from '~/framework/smart/charts/chart-spec';
import type { Analysis } from '~/plugins/core-designer/components/report-designer/contract/analysisBinding';
import { useState } from 'react';
import {
  analysisReport,
  fitsAnalysisPaper,
} from '~/plugins/core-designer/components/report-designer/contract/analysis';
import {
  Sheet,
  type Plan,
} from '~/plugins/core-designer/components/report-designer/contract/grid/PaperPanel';
import { useLabel } from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';
import {
  reportDesignerService,
  request,
} from '~/plugins/core-designer/components/report-designer/services/reportDesignerService';

export default function AnalysisReport({
  binding,
  labels,
  chart,
  initialTitle,
  narrative,
  done,
}: {
  binding: Analysis;
  labels: Record<string, string>;
  chart: ChartSpec;
  initialTitle: string;
  narrative: string;
  done: (pid: string) => void;
}) {
  const t = useLabel();
  const [title, rename] = useState(initialTitle.slice(0, 100)),
    [includeNote, include] = useState(false),
    [note, edit] = useState(narrative.slice(0, 400)),
    [page, turn] = useState(0),
    [zoom, resize] = useState(55),
    [mode, choose] = useState<'block' | 'cellGrid'>('block');
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [trial, show] = useState<{ plan: Plan; doc: ReturnType<typeof analysisReport> }>(),
    [code] = useState(() => 'bi_' + crypto.randomUUID().replaceAll('-', ''));
  function reset() {
    turn(0);
    show(undefined);
    fail('');
  }
  async function submit() {
    if (busy || !title.trim()) return;
    wait(true);
    fail('');
    try {
      if (trial) {
        const saved = await reportDesignerService.save(trial.doc, { code });
        done(saved.pid);
        return;
      }
      const doc = analysisReport(
        binding,
        labels,
        title.trim(),
        mode,
        chart,
        t('序号', 'No.'),
        includeNote ? note : '',
      );
      const plan = await request<Plan>('/api/report-definitions/paper', {
        method: 'POST',
        body: JSON.stringify({
          trial: { code, dsl: doc, parameters: {} },
          options: { version: 1, sliceMm: 0, repeatColumns: 0, contribution: null },
        }),
      });
      if (!plan.pages.length) throw Error('EMPTY');
      show({ doc, plan });
    } catch {
      fail(
        trial
          ? t('保存失败，请检查权限后重试。', 'Save failed. Check permissions and retry.')
          : t(
              '试算失败，请检查字段、数据权限和查询条件。',
              'Preview failed. Check fields, access and filters.',
            ),
      );
    } finally {
      wait(false);
    }
  }
  return (
    <div className="space-y-3 text-sm">
      <fieldset disabled={busy} className="space-y-3">
        <label className="block">
          {t('报表名称', 'Report name')}
          <input
            className="mt-1 w-full rounded border bg-transparent p-2"
            maxLength={100}
            value={title}
            onChange={(e) => {
              reset();
              rename(e.target.value);
            }}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          {(['block', 'cellGrid'] as const).map((k) => (
            <button
              type="button"
              key={k}
              data-testid={'analysis-' + k}
              aria-pressed={mode === k}
              onClick={() => {
                reset();
                choose(k);
              }}
              className="rounded-lg border p-3 text-left aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-900"
            >
              <strong>{k === 'block' ? 'Block' : 'CellGrid'}</strong>
              <div className="mt-1 text-xs">
                {k === 'block'
                  ? t('分块展示 · 数据表与适用图表', 'Table and compatible chart')
                  : t('单元格排版 · 按行扩展', 'Expandable spreadsheet')}
              </div>
            </button>
          ))}
        </div>
        <div className="text-xs text-slate-500">
          {binding.columns.map((k) => labels[k]).join(' · ')} · {t('最多', 'Limit')}{' '}
          {binding.query.limit} {t('行', 'rows')}
        </div>
        {trial && <OutputCheck charts={trial.plan.outputCharts} />}
        {chart.type !== 'table' && (
          <p data-testid="analysis-output" className="text-xs text-slate-600">
            {mode === 'cellGrid'
              ? t(
                  '运行中心可交互，CellGrid 打印与导出保留明细表。',
                  'Interactive in the run center. CellGrid prints and exports the detail table.',
                )
              : !fitsAnalysisPaper(chart, binding.query.limit)
                ? t(
                    '查询行数上限超过静态图容量，运行中心保留交互图，打印保留明细表。',
                    'Query limit exceeds print capacity. The live chart remains available and details print as a table.',
                  )
                : t(
                    '运行中心可交互，Block 打印为静态图和明细表。',
                    'Interactive in the run center. Block prints a static chart and details.',
                  )}
            {chart.type === 'pie' &&
              t(
                ' 扇区配色由各端生成，打印饼图需要非负值且合计大于零。',
                ' Slice colors vary. Printed pies require nonnegative values and a positive total.',
              )}
          </p>
        )}
        {narrative && (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={includeNote}
              onChange={(e) => {
                reset();
                include(e.target.checked);
              }}
            />
            <span>
              {t(
                '将以下内容作为固定说明保存，数据刷新时不会更新',
                'Include as a static description that will not refresh',
              )}
            </span>
          </label>
        )}
        {includeNote ? (
          <textarea
            aria-label={t('采用的分析说明', 'Description')}
            maxLength={400}
            value={note}
            onChange={(e) => {
              reset();
              edit(e.target.value);
            }}
            className="w-full rounded border p-2"
          />
        ) : (
          <p className="max-h-20 overflow-auto text-xs break-words">{narrative}</p>
        )}
      </fieldset>
      {trial && (
        <div
          data-testid="analysis-paper"
          className="max-h-[34vh] overflow-auto rounded border bg-slate-100 p-2"
        >
          <ResultLineage doc={trial.doc} page={trial.plan.pages[page]}>
            <div style={{ zoom: zoom / 100 }}>
              <Sheet plan={trial.plan} page={trial.plan.pages[page]} />
            </div>
          </ResultLineage>
        </div>
      )}
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        {trial ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              className="rounded border px-2 py-1 disabled:opacity-40"
              disabled={page === 0}
              onClick={() => turn(page - 1)}
            >
              {t('上一页', 'Previous')}
            </button>
            <span>
              {page + 1} / {trial.plan.pages.length}
            </span>
            <button
              className="rounded border px-2 py-1 disabled:opacity-40"
              disabled={page + 1 === trial.plan.pages.length}
              onClick={() => turn(page + 1)}
            >
              {t('下一页', 'Next')}
            </button>
            <select
              aria-label={t('预览缩放', 'Zoom')}
              className="rounded border p-1"
              value={zoom}
              onChange={(e) => resize(Number(e.target.value))}
            >
              {[55, 75, 100, 125].map((z) => (
                <option key={z} value={z}>
                  {z}%
                </option>
              ))}
            </select>
            <button className="underline" disabled={busy} onClick={reset}>
              {t('返回配置', 'Back')}
            </button>
          </div>
        ) : (
          <span className="text-xs">
            {t('按当前权限重新查询，确认后保存草稿', 'Preview fresh data before saving a draft')}
          </span>
        )}
        <button
          className="rounded bg-indigo-600 px-4 py-2 text-white disabled:opacity-50"
          disabled={busy || !title.trim() || (includeNote && !note.trim())}
          onClick={() => void submit()}
          data-testid={trial ? 'analysis-report-confirm' : 'analysis-report-preview'}
        >
          {busy
            ? t('处理中…', 'Working…')
            : trial
              ? t('确认保存', 'Save draft')
              : t('试算预览', 'Preview')}
        </button>
      </div>
    </div>
  );
}
