import { LayoutProof } from './LayoutProof';
import { useState, useMemo } from 'react';
import { request } from '../../services/reportDesignerService';
import type { CellGridReport } from '../report';
import { compareWorkbook } from './workbookProof';
import { buttonClass, useLabel } from './GridSetup';
import type { Trial } from './TrialPanel';

export function WorkbookComparison({
  doc,
  code,
  params,
  verify,
}: {
  doc: CellGridReport;
  code: string;
  params?: string;
  verify: (doc?: CellGridReport) => void;
}) {
  const t = useLabel();
  const [run, set] = useState<{
    doc: CellGridReport;
    params?: string;
    trial?: Trial;
    failed?: boolean;
  }>();
  const current = run?.doc === doc && run.params === params ? run : undefined;
  const differences = useMemo(
    () => compareWorkbook(doc, current?.trial?.preview.instances),
    [doc, current],
  );
  const blocked = differences.filter((d) => d.critical).length;
  const proof = doc.workbookProof!;
  const locked = useMemo(() => {
    if (!proof.inputs?.length) return undefined;
    try {
      return Object.fromEntries(proof.inputs.map((p) => [p.id, JSON.parse(p.value)]));
    } catch {
      return null;
    }
  }, [proof.inputs]);
  const labels = {
    width: t('列宽变化 (mm)', 'Column width (mm)'),
    height: t('行高变化 (mm)', 'Row height (mm)'),
    style: t('字体、边框或样式变化', 'Font, border or style changed'),
    format: t('显示格式变化', 'Display format changed'),
    sheet: t('工作表或位置变化', 'Sheet or address changed'),
    page: t('纸张或分页设置变化', 'Page or paper settings changed'),
    headers: t('重复表头行数变化', 'Repeated header rows changed'),
    merges: t('合并区域变化', 'Merged ranges changed'),
    breaks: t('手动分页行变化', 'Page break rows changed'),
    chart: t('图表缺失或配置变化', 'Chart missing or changed'),
    field: t('字段、类型或汇总方式变化', 'Field, type or aggregation changed'),
    formula: t('原公式变化', 'Original formula changed'),
    text: t('标题或文字变化', 'Caption changed'),
    value: t('数值差异', 'Value changed'),
    pending: t('等待验算', 'Pending calculation'),
    omission: t('原对象未还原', 'Object omitted'),
  };
  async function calculate() {
    verify(undefined);
    if (locked === null) {
      set({ doc, params, failed: true });
      return;
    }
    set({ doc, params });
    try {
      const trial = await request<Trial>('/api/report-definitions/calculate', {
        method: 'POST',
        body: JSON.stringify({
          code,
          dsl: doc,
          parameters: locked ?? (params ? JSON.parse(params) : {}),
        }),
      });
      set({ doc, params, trial });
      if (!compareWorkbook(doc, trial.preview.instances).some((d) => d.critical)) verify(doc);
    } catch {
      set({ doc, params, failed: true });
    }
  }
  return (
    <section
      data-testid="workbook-proof"
      className="space-y-2 rounded-lg border bg-white p-4 text-sm"
    >
      <div className="flex flex-wrap items-center gap-3">
        <strong>{t('原始 Excel 与当前报表核对', 'Compare original Excel and report')}</strong>
        <button
          className={buttonClass}
          type="button"
          disabled={!!current && !current.failed && !current.trial}
          onClick={calculate}
        >
          {t('重新验算', 'Recalculate and compare')}
        </button>
        {current?.trial && <span>{t('已验算', 'Calculated')}</span>}
        {current?.failed && (
          <span role="alert">
            {t('验算失败，请检查字段与试算参数', 'Check fields and trial parameters')}
          </span>
        )}
      </div>
      <LayoutProof doc={doc} />
      {proof.digest && (
        <p className="text-xs break-all text-slate-500">
          {t('已封存原件', 'Archived original')} · SHA-256 {proof.digest}
        </p>
      )}
      {locked && (
        <p data-testid="proof-inputs">
          {t('锁定验算参数', 'Frozen comparison inputs')} ·{' '}
          {Object.entries(locked)
            .map(
              ([id, v]) =>
                (doc.parameters.find((p) => p.id === id)?.label ?? id) +
                ' ' +
                (v?.start ? String(v.start) + ' – ' + String(v.end) : String(v)),
            )
            .join(' · ')}
        </p>
      )}
      {blocked > 0 && (
        <div role="alert" className="text-red-700">
          {t(
            '关键差异阻止发布，请撤销修改或修正模板后重新导入',
            'Critical differences block publishing. Undo changes or reimport a corrected template.',
          )}{' '}
          · {blocked}
        </div>
      )}
      {!differences.length ? (
        <p>{t('已核对项无差异', 'No differences in checked items')}</p>
      ) : (
        <div className="max-h-56 overflow-auto">
          <table className="w-full text-left">
            <thead>
              <tr>
                {[
                  t('位置', 'Location'),
                  t('核对项', 'Check'),
                  t('原模板', 'Original'),
                  t('当前报表', 'Report'),
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {differences.map((d, i) => (
                <tr key={i} className={d.critical ? 'text-red-700' : 'text-slate-700'}>
                  <td>{d.at}</td>
                  <td>
                    {d.critical && t('阻断 · ', 'Blocked · ')}
                    {labels[d.kind]}
                  </td>
                  <td className="max-w-xs break-words">{d.before ?? '—'}</td>
                  <td>{d.after ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
